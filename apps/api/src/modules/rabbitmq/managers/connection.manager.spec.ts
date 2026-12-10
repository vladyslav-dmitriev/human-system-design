import { EventEmitter } from 'events';
import amqp from 'amqplib';

import {
  RabbitMQConnection,
  RabbitMQUnavailableError,
} from './connection.manager';
import type { RabbitMQConfig } from '../rabbitmq.config';

const log = {
  info: jest.fn(),
  warn: jest.fn(),
  error: jest.fn(),
  debug: jest.fn(),
};

jest.mock('../utils/rabbitmq.logger', () => ({
  RabbitMQLogger: class {
    info = log.info;
    warn = log.warn;
    error = log.error;
    debug = log.debug;
  },
}));
jest.mock('amqplib', () => ({
  __esModule: true,
  default: { connect: jest.fn() },
}));

const connectMock = amqp.connect as unknown as jest.Mock;

class FakeChannel extends EventEmitter {
  prefetch = jest.fn().mockResolvedValue(undefined);
  close = jest.fn().mockResolvedValue(undefined);
}

class FakeAmqpConnection extends EventEmitter {
  channel = new FakeChannel();
  createChannel = jest.fn().mockResolvedValue(this.channel);
  close = jest.fn().mockResolvedValue(undefined);
}

const config = {
  url: 'amqp://user:pass@rabbitmq:5672/',
  prefetch: 1,
  reconnectInterval: 5000,
  maxReconnectInterval: 30000,
  reconnectLogEvery: 3,
} as RabbitMQConfig;

/** Дать промисам отработать (с поддельными таймерами). */
const flush = async () => {
  for (let i = 0; i < 10; i++) await Promise.resolve();
};

const refuse = () =>
  Object.assign(new Error('getaddrinfo ENOTFOUND rabbitmq'), {
    code: 'ENOTFOUND',
  });

describe('RabbitMQConnection: автопереподключение', () => {
  let connection: RabbitMQConnection;
  let created: FakeAmqpConnection[];

  beforeEach(() => {
    jest.useFakeTimers();
    jest.clearAllMocks();
    created = [];
    connectMock.mockReset();
    connection = new RabbitMQConnection(config);
  });

  afterEach(async () => {
    await connection.close();
    jest.useRealTimers();
  });

  /** Следующие вызовы amqp.connect: Error = отказ, 'ok' = успешное соединение. */
  const script = (...steps: Array<'ok' | Error>) => {
    for (const step of steps) {
      if (step === 'ok') {
        connectMock.mockImplementationOnce(() => {
          const fake = new FakeAmqpConnection();
          created.push(fake);

          return Promise.resolve(fake);
        });
      } else {
        connectMock.mockRejectedValueOnce(step);
      }
    }
  };

  it('start() не блокирует и не бросает, когда брокер недоступен', async () => {
    script(refuse());

    expect(() => connection.start()).not.toThrow();
    await flush();

    expect(connection.isConnected()).toBe(false);
    expect(connectMock).toHaveBeenCalledTimes(1);
  });

  it('повторяет подключение с экспоненциальной паузой и потолком 30 с', async () => {
    script(refuse(), refuse(), refuse(), refuse(), refuse(), refuse());

    connection.start();
    await flush();
    expect(connectMock).toHaveBeenCalledTimes(1);

    // Паузы после неудач: 5, 10, 20, 30, 30 с (дальше потолок)
    for (const [index, pause] of [5000, 10000, 20000, 30000, 30000].entries()) {
      await jest.advanceTimersByTimeAsync(pause - 1);
      expect(connectMock).toHaveBeenCalledTimes(index + 1);
      await jest.advanceTimersByTimeAsync(1);
      expect(connectMock).toHaveBeenCalledTimes(index + 2);
    }
  });

  it('после успешного подключения шлёт connected и сообщает число неудачных попыток', async () => {
    script(refuse(), refuse(), 'ok');
    const onConnected = jest.fn();

    connection.on('connected', onConnected);
    connection.start();
    await jest.advanceTimersByTimeAsync(5000 + 10000);

    expect(onConnected).toHaveBeenCalledTimes(1);
    expect(connection.isConnected()).toBe(true);
    expect(connection.markReady()).toBe(2);
    expect(connection.markReady()).toBe(0);
  });

  it('пишет в лог первую неудачную попытку и каждую N-ю, а не все подряд', async () => {
    // reconnectLogEvery = 3: логируются попытки 1, 3, 6
    script(...Array.from({ length: 6 }, refuse));

    connection.start();
    await flush();
    for (const pause of [5000, 10000, 20000, 30000, 30000]) {
      await jest.advanceTimersByTimeAsync(pause);
    }

    const attempts = log.warn.mock.calls
      .map(([message]) => String(message))
      .filter((message) => message.includes('Не удалось подключиться'))
      .map((message) => /попытка (\d+)/.exec(message)?.[1]);

    expect(attempts).toEqual(['1', '3', '6']);
    expect(log.warn.mock.calls[0][1]).toEqual({
      error: 'getaddrinfo ENOTFOUND rabbitmq',
    });
    // Не console: только Nest-логгер через RabbitMQLogger
    expect(log.error).not.toHaveBeenCalled();
  });

  it('при закрытии соединения в работе шлёт disconnected и переподключается', async () => {
    script('ok', 'ok');
    const onDisconnected = jest.fn();
    const onConnected = jest.fn();

    connection.on('disconnected', onDisconnected);
    connection.on('connected', onConnected);
    connection.start();
    await flush();
    expect(connection.isConnected()).toBe(true);

    created[0].emit('close');

    expect(connection.isConnected()).toBe(false);
    expect(onDisconnected).toHaveBeenCalledTimes(1);
    await expect(connection.getChannel()).rejects.toBeInstanceOf(
      RabbitMQUnavailableError,
    );

    await jest.advanceTimersByTimeAsync(5000);

    expect(connection.isConnected()).toBe(true);
    expect(onConnected).toHaveBeenCalledTimes(2);
    expect(created).toHaveLength(2);
  });

  it('ошибка соединения не роняет процесс и приводит к переподключению', async () => {
    script('ok', 'ok');

    connection.start();
    await flush();

    // Событие 'error' без слушателя у EventEmitter бросает: слушатель обязан быть
    expect(() =>
      created[0].emit('error', new Error('socket hang up')),
    ).not.toThrow();
    // за 'error' в amqplib всегда следует 'close': второе событие игнорируется как устаревшее
    created[0].emit('close');

    expect(connection.isConnected()).toBe(false);
    await jest.advanceTimersByTimeAsync(5000);

    expect(created).toHaveLength(2);
    expect(connection.isConnected()).toBe(true);
  });

  it('закрытие канала (например, 404 на очередь) пересоздаёт соединение', async () => {
    script('ok', 'ok');
    const onDisconnected = jest.fn();

    connection.on('disconnected', onDisconnected);
    connection.start();
    await flush();

    created[0].channel.emit('close');

    expect(onDisconnected).toHaveBeenCalledWith('канал закрыт');
    // Живое соединение с мёртвым каналом закрываем, чтобы не копить сокеты
    expect(created[0].close).toHaveBeenCalled();

    await jest.advanceTimersByTimeAsync(5000);

    expect(created).toHaveLength(2);
    expect(connection.isConnected()).toBe(true);
  });

  it('ошибка канала не бросает и тоже ведёт к переподключению', async () => {
    script('ok', 'ok');

    connection.start();
    await flush();

    expect(() =>
      created[0].channel.emit('error', new Error('PRECONDITION_FAILED')),
    ).not.toThrow();
    expect(connection.isConnected()).toBe(false);

    await jest.advanceTimersByTimeAsync(5000);

    expect(connection.isConnected()).toBe(true);
  });

  it('события уже заменённого соединения не рвут новое', async () => {
    script('ok', 'ok');

    connection.start();
    await flush();
    created[0].emit('close');
    await jest.advanceTimersByTimeAsync(5000);
    expect(connection.isConnected()).toBe(true);

    created[0].emit('close');
    created[0].channel.emit('close');

    expect(connection.isConnected()).toBe(true);
    expect(created).toHaveLength(2);
  });

  it('если и после подключения не удаётся, пауза продолжает расти, а не сбрасывается', async () => {
    script('ok', 'ok', 'ok');

    connection.start();
    await flush();
    // Настройка (топология) не удалась: счётчик неудач растёт, markReady не вызван
    connection.triggerReconnect('ошибка настройки', true);
    await jest.advanceTimersByTimeAsync(5000 - 1);
    expect(created).toHaveLength(1);
    await jest.advanceTimersByTimeAsync(1);
    expect(created).toHaveLength(2);

    connection.triggerReconnect('ошибка настройки', true);
    // вторая подряд неудача: пауза уже 10 с
    await jest.advanceTimersByTimeAsync(5000);
    expect(created).toHaveLength(2);
    await jest.advanceTimersByTimeAsync(5000);
    expect(created).toHaveLength(3);
  });

  it('getChannel без соединения сразу отдаёт понятную ошибку и не подключается сам', async () => {
    await expect(connection.getChannel()).rejects.toThrow(
      'RabbitMQ недоступен: соединение не установлено',
    );
    expect(connectMock).not.toHaveBeenCalled();
  });

  it('одновременные connect() делят одну попытку', async () => {
    script('ok');

    await Promise.all([connection.connect(), connection.connect()]);

    expect(connectMock).toHaveBeenCalledTimes(1);
  });

  it('close() отменяет запланированные попытки и закрывает соединение', async () => {
    script(refuse(), 'ok');

    connection.start();
    await flush();
    await connection.close();
    await jest.advanceTimersByTimeAsync(60000);

    expect(connectMock).toHaveBeenCalledTimes(1);
    expect(connection.isConnected()).toBe(false);
  });

  it('закрытие соединения самим приложением не запускает переподключение', async () => {
    script('ok');

    connection.start();
    await flush();
    await connection.close();
    created[0].emit('close');
    await jest.advanceTimersByTimeAsync(60000);

    expect(connectMock).toHaveBeenCalledTimes(1);
  });

  it('если close() пришёл во время подключения, новое соединение закрывается', async () => {
    let resolveConnect!: (value: FakeAmqpConnection) => void;
    connectMock.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          resolveConnect = resolve;
        }),
    );

    connection.start();
    await flush();
    await connection.close();

    const late = new FakeAmqpConnection();
    resolveConnect(late);
    await flush();

    expect(late.close).toHaveBeenCalled();
    expect(connection.isConnected()).toBe(false);
  });
});
