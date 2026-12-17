import amqp, { ChannelModel, Channel } from 'amqplib';
import { EventEmitter } from 'events';

import { IRabbitMQConnection } from '../types/rabbitmq.interfaces';

import { RabbitMQLogger } from '../utils/rabbitmq.logger';
import { RabbitMQConfig } from '../rabbitmq.config';
import { Inject, Injectable, Optional } from '@nestjs/common';
import { RABBITMQ_CONFIG } from '../constants/tokens.constants';

/** Потолок паузы между попытками подключения, если в конфиге не задан другой. */
export const DEFAULT_MAX_RECONNECT_INTERVAL_MS = 30_000;
/** Каждая N-я неудачная попытка пишется в лог (первая пишется всегда). */
export const DEFAULT_RECONNECT_LOG_EVERY = 10;

/** Брокер сейчас недоступен: соединение не установлено (идут повторные попытки). */
export class RabbitMQUnavailableError extends Error {
  constructor(message = 'RabbitMQ недоступен: соединение не установлено') {
    super(message);
    this.name = 'RabbitMQUnavailableError';
  }
}

/**
 * Соединение с RabbitMQ и его восстановление.
 *
 * - `start()` запускает подключение в фоне (не блокирует старт приложения) и после
 *   каждого обрыва повторяет попытки с экспоненциальной паузой:
 *   `reconnectInterval`, ×2, ×4 ... не больше `maxReconnectInterval` (по умолчанию 30 с).
 * - События `connected` (после каждого успешного подключения, в том числе повторного)
 *   и `disconnected` (соединение или канал потеряны) нужны владельцу, чтобы заново
 *   объявить топологию и зарегистрировать консьюмеров.
 * - Закрытие соединения или канала (`close`, `error`) считается потерей соединения:
 *   канал после ошибки брокера (например, 404 на очередь) мёртв, и проще и надёжнее
 *   пересоздать соединение целиком.
 * - В логи попадает первая неудачная попытка и каждая N-я, а не все подряд.
 */
@Injectable()
export class RabbitMQConnection
  extends EventEmitter
  implements IRabbitMQConnection
{
  private connection: ChannelModel | null = null;
  private channel: Channel | null = null;
  private connected = false;
  private closing = false;
  private reconnectTimer: NodeJS.Timeout | null = null;
  private connectPromise: Promise<ChannelModel> | null = null;
  /** Подряд неудачных попыток; сбрасывается в `markReady()` (подключились и настроились). */
  private failedAttempts = 0;
  private readonly logger: RabbitMQLogger;

  constructor(
    @Inject(RABBITMQ_CONFIG) private readonly config: RabbitMQConfig,
    // Необязательный колбэк: без @Optional() Nest с метаданными декораторов
    // пытается внедрить `Function` и падает на старте
    @Optional() private readonly onDisconnect?: () => Promise<void>,
  ) {
    super();
    this.logger = new RabbitMQLogger('RabbitMQConnection');
  }

  isConnected(): boolean {
    return this.connected;
  }

  /**
   * Запускает подключение в фоне и включает автоматическое восстановление.
   * Не ждёт результата и не бросает: недоступный брокер не должен мешать старту.
   */
  start(): void {
    this.closing = false;

    if (
      this.connected ||
      this.connectPromise !== null ||
      this.reconnectTimer !== null
    )
      return;

    void this.attemptConnect();
  }

  /** Одна попытка подключения; при неудаче планирует следующую. */
  private async attemptConnect(): Promise<void> {
    if (this.closing) return;

    try {
      await this.connect();
    } catch (error) {
      this.onAttemptFailed(error);
    }
  }

  async connect(): Promise<ChannelModel> {
    if (this.connected && this.connection) {
      return this.connection;
    }

    // Одновременные вызовы делят одну попытку: иначе получим два соединения
    this.connectPromise ??= this.doConnect().finally(() => {
      this.connectPromise = null;
    });

    return this.connectPromise;
  }

  private async doConnect(): Promise<ChannelModel> {
    this.logger.debug('Подключение к RabbitMQ...');

    // heartbeat в amqplib задаётся параметром URL, а не socketOptions
    const url = new URL(this.config.url);
    if (!url.searchParams.has('heartbeat')) {
      url.searchParams.set('heartbeat', String(this.config.heartbeat || 30));
    }

    const connection = await amqp.connect(url.toString(), {
      timeout: this.config.connectionTimeout || 10000,
    });

    // Слушатели ставим сразу: без 'error'-слушателя amqplib роняет процесс
    this.attachConnectionListeners(connection);

    let channel: Channel;

    try {
      channel = await connection.createChannel();
      await channel.prefetch(this.config.prefetch);
    } catch (error) {
      await this.closeQuietly(connection);
      throw error;
    }

    if (this.closing) {
      await this.closeQuietly(connection);
      throw new RabbitMQUnavailableError('Connection closed during shutdown');
    }

    this.connection = connection;
    this.channel = channel;
    this.attachChannelListeners(connection, channel);
    this.connected = true;

    this.logger.info('✅ RabbitMQ подключен успешно');
    this.emit('connected', connection);

    return connection;
  }

  private attachConnectionListeners(connection: ChannelModel): void {
    connection.on('error', (error: unknown) => {
      if (this.connection !== connection) return;
      this.logger.warn('Ошибка соединения RabbitMQ:', {
        error: this.messageOf(error),
      });
      this.handleLost(connection, 'ошибка соединения');
    });

    connection.on('close', () => {
      this.handleLost(connection, 'соединение закрыто');
    });

    connection.on('blocked', (reason: unknown) => {
      this.logger.warn('Соединение заблокировано:', reason);
      this.emit('blocked', reason);
    });

    connection.on('unblocked', () => {
      this.logger.info('Соединение разблокировано');
      this.emit('unblocked');
    });
  }

  private attachChannelListeners(
    connection: ChannelModel,
    channel: Channel,
  ): void {
    channel.on('error', (error: unknown) => {
      if (this.channel !== channel) return;
      this.logger.warn('Ошибка канала RabbitMQ:', {
        error: this.messageOf(error),
      });
      this.handleLost(connection, 'ошибка канала');
    });

    channel.on('close', () => {
      this.handleLost(connection, 'канал закрыт');
    });
  }

  /**
   * Соединение или канал потеряны: сбрасываем состояние, сообщаем владельцу и
   * планируем повторное подключение. События уже заменённых соединений игнорируются.
   */
  private handleLost(source: ChannelModel, reason: string): void {
    if (this.connection !== source) return;

    this.connected = false;
    this.connection = null;
    this.channel = null;

    // Если умер только канал, соединение ещё открыто: закрываем, чтобы не копились сокеты
    void this.closeQuietly(source);

    if (this.closing) return;

    this.logger.warn(`Связь с RabbitMQ потеряна (${reason}), переподключение`);

    if (this.onDisconnect) {
      this.onDisconnect().catch((error: unknown) => {
        this.logger.warn('Ошибка обработчика onDisconnect:', {
          error: this.messageOf(error),
        });
      });
    }

    this.emit('disconnected', reason);
    this.scheduleReconnect();
  }

  /**
   * Принудительно пересоздаёт соединение (например, не удалось объявить топологию).
   * `countAsFailure` увеличивает счётчик попыток, чтобы пауза росла, а не стояла на минимуме.
   */
  triggerReconnect(reason: string, countAsFailure = false): void {
    if (countAsFailure) this.failedAttempts++;

    if (this.connection) {
      this.handleLost(this.connection, reason);
    } else if (!this.closing) {
      this.scheduleReconnect();
    }
  }

  private onAttemptFailed(error: unknown): void {
    if (this.closing) return;

    this.failedAttempts++;

    const attempt = this.failedAttempts;
    const delayMs = this.nextDelay();
    const logEvery =
      this.config.reconnectLogEvery ?? DEFAULT_RECONNECT_LOG_EVERY;

    if (attempt === 1 || attempt % logEvery === 0) {
      this.logger.warn(
        `❌ Не удалось подключиться к RabbitMQ (попытка ${attempt}), следующая через ${delayMs}мс`,
        { error: this.messageOf(error) },
      );
    }

    this.scheduleReconnect();
  }

  /** Пауза до следующей попытки: base, base×2, base×4 ... не больше потолка. */
  private nextDelay(): number {
    const base = Math.max(this.config.reconnectInterval || 5000, 1);
    const max = Math.max(
      this.config.maxReconnectInterval ?? DEFAULT_MAX_RECONNECT_INTERVAL_MS,
      base,
    );
    // Показатель ограничен, чтобы 2 ** n не ушло в Infinity при долгой недоступности
    const exponent = Math.min(Math.max(this.failedAttempts - 1, 0), 30);

    return Math.min(base * 2 ** exponent, max);
  }

  private scheduleReconnect(): void {
    if (this.closing || this.reconnectTimer) return;

    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = null;
      void this.attemptConnect();
    }, this.nextDelay());
  }

  /**
   * Вызывается владельцем, когда после подключения всё настроено (топология, консьюмеры):
   * сбрасывает счётчик неудач. Возвращает, сколько попыток было неудачными до этого.
   */
  markReady(): number {
    const failed = this.failedAttempts;
    this.failedAttempts = 0;

    return failed;
  }

  async reconnect(): Promise<void> {
    this.logger.info('Переподключение к RabbitMQ...');

    await this.teardown();
    this.closing = false;
    await this.connect();

    this.emit('reconnected');
    this.logger.info('✅ Переподключение успешно');
  }

  /** Канал для работы; без соединения сразу бросает понятную ошибку, а не пытается подключиться. */
  getChannel(): Promise<Channel> {
    if (!this.connected || !this.channel) {
      return Promise.reject(new RabbitMQUnavailableError());
    }

    return Promise.resolve(this.channel);
  }

  getConnected(): boolean {
    return this.connected;
  }

  /** Окончательная остановка: отменяет повторные попытки и закрывает соединение. */
  async close(): Promise<void> {
    this.closing = true;

    await this.teardown();

    this.logger.info('Соединение закрыто');
    this.emit('closed');
  }

  /** Закрывает канал и соединение (без остановки автоматического восстановления). */
  private async teardown(): Promise<void> {
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }

    const { channel, connection } = this;

    // Сначала сбрасываем состояние: события закрытия от нас самих игнорируются как устаревшие
    this.channel = null;
    this.connection = null;
    this.connected = false;

    if (channel) {
      try {
        await channel.close();
      } catch (error) {
        this.logger.warn('Ошибка закрытия канала:', {
          error: this.messageOf(error),
        });
      }
    }

    if (connection) {
      try {
        await connection.close();
      } catch (error) {
        this.logger.warn('Ошибка закрытия соединения:', {
          error: this.messageOf(error),
        });
      }
    }
  }

  private async closeQuietly(connection: ChannelModel): Promise<void> {
    try {
      await connection.close();
    } catch {
      // уже закрыто: это и нужно
    }
  }

  private messageOf(error: unknown): string {
    return error instanceof Error
      ? error.message
      : typeof error === 'string'
        ? error
        : 'unknown error';
  }
}
