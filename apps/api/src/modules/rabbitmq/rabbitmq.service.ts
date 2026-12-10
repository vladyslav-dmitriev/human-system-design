import {
  Injectable,
  Inject,
  OnModuleInit,
  OnModuleDestroy,
} from '@nestjs/common';
import {
  RABBITMQ_CONFIG,
  RABBITMQ_CONNECTION,
  RABBITMQ_EMAIL_PRODUCER,
  RABBITMQ_ORDER_PRODUCER,
  RABBITMQ_NOTIFICATION_PRODUCER,
  RABBITMQ_EMAIL_CONSUMER,
  RABBITMQ_ORDER_CONSUMER,
  RABBITMQ_NOTIFICATION_CONSUMER,
} from './constants/tokens.constants';
import { RabbitMQConfig } from './rabbitmq.config';
import { RabbitMQConnection } from './managers/connection.manager';
import { RabbitMQQueueManager } from './managers/queue.manager';
import { RabbitMQHealth } from './rabbitmq.health';
import { RabbitMQLogger } from './utils/rabbitmq.logger';
import { EXCHANGES } from './constants/exchanges.constants';
import { QUEUES } from './constants/queues.constants';
import { RabbitMQQueueBinder } from './bindings/queue-binder';
import { EmailProducer } from './producers/email.producer';
import { OrderProducer } from './producers/order.producer';
import { NotificationProducer } from './producers/notification.producer';
import { RabbitMQConsumer } from './consumers/rabbitmq.consumer';
import { EmailConsumer } from './consumers/email.consumer';
import { OrderConsumer } from './consumers/order.consumer';
import { NotificationConsumer } from './consumers/notification.consumer';

/**
 * Владелец жизненного цикла RabbitMQ: после каждого успешного подключения (первого и
 * повторного) объявляет обменники, очереди, биндинги и регистрирует консьюмеров.
 * Сами повторные попытки подключения ведёт `RabbitMQConnection` (экспоненциальная пауза).
 * Недоступный брокер не блокирует старт приложения и не роняет процесс.
 */
@Injectable()
export class RabbitMQService implements OnModuleInit, OnModuleDestroy {
  private readonly logger: RabbitMQLogger;
  private queueManager: RabbitMQQueueManager;
  private queueBinder: RabbitMQQueueBinder;
  private health: RabbitMQHealth;
  private isInitialized = false;
  private setupPromise: Promise<void> | null = null;
  private destroyed = false;

  constructor(
    @Inject(RABBITMQ_CONFIG) private config: RabbitMQConfig,
    @Inject(RABBITMQ_CONNECTION) private connection: RabbitMQConnection,
    @Inject(RABBITMQ_EMAIL_PRODUCER) private emailProducer: EmailProducer,
    @Inject(RABBITMQ_ORDER_PRODUCER) private orderProducer: OrderProducer,
    @Inject(RABBITMQ_NOTIFICATION_PRODUCER)
    private notificationProducer: NotificationProducer,
    @Inject(RABBITMQ_EMAIL_CONSUMER) private emailConsumer: EmailConsumer,
    @Inject(RABBITMQ_ORDER_CONSUMER) private orderConsumer: OrderConsumer,
    @Inject(RABBITMQ_NOTIFICATION_CONSUMER)
    private notificationConsumer: NotificationConsumer,
  ) {
    this.logger = new RabbitMQLogger('RabbitMQService');
    this.queueManager = new RabbitMQQueueManager(this.connection);
    this.queueBinder = new RabbitMQQueueBinder(this.connection);
    this.health = new RabbitMQHealth(this.connection, this.queueManager);
  }

  /** Консьюмеры, которые нужно (пере)регистрировать после каждого подключения. */
  private activeConsumers(): RabbitMQConsumer[] {
    return [this.emailConsumer];
  }

  onModuleInit(): void {
    this.destroyed = false;
    this.connection.on('connected', this.handleConnected);
    this.connection.on('disconnected', this.handleDisconnected);

    // В фоне: первая попытка не ждёт брокера, а при неудаче идут повторы с паузой
    this.connection.start();
  }

  private readonly handleConnected = (): void => {
    void this.setupAfterConnect();
  };

  private readonly handleDisconnected = (): void => {
    // Теги консьюмеров и применённые биндинги относились к потерянному соединению
    this.isInitialized = false;
    this.queueBinder.reset();
    for (const consumer of this.activeConsumers()) {
      consumer.resetConsumers();
    }
  };

  private readonly handleConsumerCancelled = (): void => {
    this.connection.triggerReconnect('брокер отменил консьюмера');
  };

  private async setupAfterConnect(): Promise<void> {
    try {
      await this.setup();
    } catch (error) {
      if (this.destroyed) return;

      this.logger.error(
        '❌ Не удалось настроить RabbitMQ после подключения, переподключение:',
        error,
      );
      this.connection.triggerReconnect('ошибка настройки топологии', true);
    }
  }

  /** Подключается (если ещё нет) и настраивает топологию и консьюмеров; бросает при ошибке. */
  async init(): Promise<void> {
    if (this.isInitialized) return;

    await this.connection.connect();
    await this.setup();
  }

  /** Одновременные вызовы (событие `connected` и ручной `init()`) делят одну настройку. */
  private setup(): Promise<void> {
    this.setupPromise ??= this.runSetup().finally(() => {
      this.setupPromise = null;
    });

    return this.setupPromise;
  }

  private async runSetup(): Promise<void> {
    if (this.isInitialized) return;

    this.logger.info('🚀 Инициализация RabbitMQ сервиса...');

    // 1. Создаем обменники
    for (const exchange of Object.values(EXCHANGES)) {
      await this.queueManager.assertExchange(exchange);
    }
    this.logger.info(`✅ Создано ${Object.keys(EXCHANGES).length} обменников`);

    // 2. Создаем очереди
    await this.queueManager.assertQueues();

    // 3. Применяем биндинги (после переподключения кэш применённых нужно сбросить:
    // брокер мог потерять их вместе с очередями)
    this.queueBinder.reset();
    await this.queueBinder.applyBindings(
      Object.values(QUEUES),
      this.config.exchange,
    );

    // 4. Регистрируем консьюмеров
    for (const consumer of this.activeConsumers()) {
      await consumer.registerAll();
      // Брокер может отменить консьюмера сам: тогда пересоздаём соединение
      consumer.removeListener('cancelled', this.handleConsumerCancelled);
      consumer.on('cancelled', this.handleConsumerCancelled);
    }

    this.isInitialized = true;

    const failedAttempts = this.connection.markReady();
    this.logger.info(
      failedAttempts > 0
        ? `✅ RabbitMQ восстановлен после ${failedAttempts} неудачных попыток подключения, консьюмеры зарегистрированы`
        : '✅ RabbitMQ сервис успешно инициализирован',
    );
  }

  isAvailable(): boolean {
    return this.isInitialized && this.connection.isConnected();
  }

  async onModuleDestroy(): Promise<void> {
    await this.shutdown();
  }

  async shutdown(): Promise<void> {
    this.destroyed = true;
    this.connection.removeListener('connected', this.handleConnected);
    this.connection.removeListener('disconnected', this.handleDisconnected);
    for (const consumer of this.activeConsumers()) {
      consumer.removeListener('cancelled', this.handleConsumerCancelled);
    }

    this.logger.info('🛑 Остановка RabbitMQ...');
    // Закрытие отменяет и запланированные повторные попытки подключения
    await this.connection.close();
    this.isInitialized = false;
  }

  // ============================================
  // ✅ ГЕТТЕРЫ ДЛЯ ПРОДЮСЕРОВ
  // ============================================

  getEmailProducer(): EmailProducer {
    return this.emailProducer;
  }

  getOrderProducer(): OrderProducer {
    return this.orderProducer;
  }

  getNotificationProducer(): NotificationProducer {
    return this.notificationProducer;
  }

  // ============================================
  // ✅ ГЕТТЕРЫ ДЛЯ КОНСЬЮМЕРОВ
  // ============================================

  getEmailConsumer(): EmailConsumer {
    return this.emailConsumer;
  }

  getOrderConsumer(): OrderConsumer {
    return this.orderConsumer;
  }

  getNotificationConsumer(): NotificationConsumer {
    return this.notificationConsumer;
  }

  // ✅ НОВЫЙ МЕТОД: возвращает любого консьюмера (для тестов)
  getConsumer(): EmailConsumer | OrderConsumer | NotificationConsumer {
    return this.emailConsumer;
  }

  // ============================================
  // ДРУГИЕ ГЕТТЕРЫ
  // ============================================

  getConnection(): RabbitMQConnection {
    return this.connection;
  }

  getQueueManager(): RabbitMQQueueManager {
    return this.queueManager;
  }

  getQueueBinder(): RabbitMQQueueBinder {
    return this.queueBinder;
  }

  getHealth(): RabbitMQHealth {
    return this.health;
  }

  getConfig(): RabbitMQConfig {
    return this.config;
  }

  getStatus(): {
    initialized: boolean;
    connected: boolean;
  } {
    return {
      initialized: this.isInitialized,
      connected: this.connection.isConnected(),
    };
  }
}
