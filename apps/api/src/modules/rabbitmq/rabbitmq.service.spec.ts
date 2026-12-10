import { EventEmitter } from 'events';

import { RabbitMQService } from './rabbitmq.service';
import { EXCHANGES } from './constants/exchanges.constants';

const managers = {
  assertExchange: jest.fn(),
  assertQueues: jest.fn(),
  applyBindings: jest.fn(),
  resetBindings: jest.fn(),
};

jest.mock('./utils/rabbitmq.logger', () => ({
  RabbitMQLogger: class {
    info = jest.fn();
    warn = jest.fn();
    error = jest.fn();
    debug = jest.fn();
  },
}));
jest.mock('./managers/queue.manager', () => ({
  RabbitMQQueueManager: class {
    assertExchange = managers.assertExchange;
    assertQueues = managers.assertQueues;
  },
}));
jest.mock('./bindings/queue-binder', () => ({
  RabbitMQQueueBinder: class {
    applyBindings = managers.applyBindings;
    reset = managers.resetBindings;
  },
}));
jest.mock('uuid', () => ({ v4: () => 'test-id' }));
jest.mock('./rabbitmq.health', () => ({ RabbitMQHealth: class {} }));

class FakeConnection extends EventEmitter {
  start = jest.fn();
  connect = jest.fn().mockResolvedValue(undefined);
  close = jest.fn().mockResolvedValue(undefined);
  triggerReconnect = jest.fn();
  markReady = jest.fn().mockReturnValue(0);
  isConnected = jest.fn().mockReturnValue(true);
}

class FakeConsumer extends EventEmitter {
  registerAll = jest.fn().mockResolvedValue(undefined);
  resetConsumers = jest.fn();
}

const flush = async () => {
  for (let i = 0; i < 20; i++) await Promise.resolve();
};

describe('RabbitMQService: настройка после (пере)подключения', () => {
  let connection: FakeConnection;
  let emailConsumer: FakeConsumer;
  let service: RabbitMQService;

  beforeEach(() => {
    jest.clearAllMocks();
    managers.assertExchange.mockResolvedValue(undefined);
    managers.assertQueues.mockResolvedValue(undefined);
    managers.applyBindings.mockResolvedValue({ success: 1, failed: 0 });
    connection = new FakeConnection();
    emailConsumer = new FakeConsumer();
    service = new RabbitMQService(
      { exchange: 'app.exchange' } as never,
      connection as never,
      {} as never,
      {} as never,
      {} as never,
      emailConsumer as never,
      new FakeConsumer() as never,
      new FakeConsumer() as never,
    );
  });

  afterEach(async () => {
    await service.shutdown();
  });

  it('onModuleInit запускает подключение в фоне и не ждёт брокера', () => {
    connection.start.mockImplementation(() => undefined);

    const result = service.onModuleInit();

    expect(result).toBeUndefined();
    expect(connection.start).toHaveBeenCalledTimes(1);
    expect(connection.connect).not.toHaveBeenCalled();
    expect(service.isAvailable()).toBe(false);
  });

  it('после connected объявляет обменники, очереди, биндинги и регистрирует консьюмеров', async () => {
    service.onModuleInit();

    connection.emit('connected');
    await flush();

    expect(managers.assertExchange).toHaveBeenCalledTimes(
      Object.keys(EXCHANGES).length,
    );
    expect(managers.assertQueues).toHaveBeenCalledTimes(1);
    expect(managers.applyBindings).toHaveBeenCalledTimes(1);
    expect(emailConsumer.registerAll).toHaveBeenCalledTimes(1);
    expect(connection.markReady).toHaveBeenCalledTimes(1);
    expect(service.isAvailable()).toBe(true);
  });

  it('после обрыва и нового connected заново регистрирует консьюмеров и топологию', async () => {
    service.onModuleInit();
    connection.emit('connected');
    await flush();

    connection.emit('disconnected', 'соединение закрыто');

    expect(emailConsumer.resetConsumers).toHaveBeenCalledTimes(1);
    expect(managers.resetBindings).toHaveBeenCalled();
    expect(service.isAvailable()).toBe(false);

    connection.emit('connected');
    await flush();

    expect(managers.assertExchange).toHaveBeenCalledTimes(
      2 * Object.keys(EXCHANGES).length,
    );
    expect(managers.assertQueues).toHaveBeenCalledTimes(2);
    expect(managers.applyBindings).toHaveBeenCalledTimes(2);
    expect(emailConsumer.registerAll).toHaveBeenCalledTimes(2);
    expect(service.isAvailable()).toBe(true);
  });

  it('сбрасывает кэш применённых биндингов перед повторным применением', async () => {
    service.onModuleInit();

    connection.emit('connected');
    await flush();

    const resetOrder = managers.resetBindings.mock.invocationCallOrder[0];
    const applyOrder = managers.applyBindings.mock.invocationCallOrder[0];

    expect(resetOrder).toBeLessThan(applyOrder);
  });

  it('повторный connected во время настройки не запускает вторую настройку', async () => {
    let finish!: () => void;
    managers.assertQueues.mockImplementationOnce(
      () =>
        new Promise<void>((resolve) => {
          finish = resolve;
        }),
    );
    service.onModuleInit();

    connection.emit('connected');
    await flush();
    connection.emit('connected');
    finish();
    await flush();

    expect(emailConsumer.registerAll).toHaveBeenCalledTimes(1);
  });

  it('ошибка настройки (очереди, консьюмеры) пересоздаёт соединение с ростом паузы', async () => {
    emailConsumer.registerAll.mockRejectedValueOnce(
      new Error('channel closed'),
    );
    service.onModuleInit();

    connection.emit('connected');
    await flush();

    expect(connection.triggerReconnect).toHaveBeenCalledWith(
      'ошибка настройки топологии',
      true,
    );
    expect(connection.markReady).not.toHaveBeenCalled();
    expect(service.isAvailable()).toBe(false);
  });

  it('после неудачной настройки следующий connected настраивает заново', async () => {
    managers.assertQueues.mockRejectedValueOnce(new Error('boom'));
    service.onModuleInit();

    connection.emit('connected');
    await flush();
    connection.emit('disconnected', 'x');
    connection.emit('connected');
    await flush();

    expect(emailConsumer.registerAll).toHaveBeenCalledTimes(1);
    expect(service.isAvailable()).toBe(true);
  });

  it('если брокер отменил консьюмера, пересоздаёт соединение', async () => {
    service.onModuleInit();
    connection.emit('connected');
    await flush();

    emailConsumer.emit('cancelled', { queue: 'email.high.queue' });

    expect(connection.triggerReconnect).toHaveBeenCalledWith(
      'брокер отменил консьюмера',
    );
  });

  it('shutdown закрывает соединение (отмена повторов) и отписывается от событий', async () => {
    service.onModuleInit();

    await service.shutdown();
    connection.emit('connected');
    await flush();

    expect(connection.close).toHaveBeenCalledTimes(1);
    expect(managers.assertQueues).not.toHaveBeenCalled();
  });

  it('shutdown закрывает соединение даже если инициализации так и не было', async () => {
    service.onModuleInit();

    await service.onModuleDestroy();

    expect(connection.close).toHaveBeenCalledTimes(1);
  });
});
