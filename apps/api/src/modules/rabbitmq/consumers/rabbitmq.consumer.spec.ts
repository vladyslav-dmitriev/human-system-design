import { RabbitMQConsumer } from './rabbitmq.consumer';
import { QUEUES } from '../constants/queues.constants';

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

const makeChannel = () => ({
  prefetch: jest.fn().mockResolvedValue(undefined),
  checkQueue: jest.fn(),
  assertQueue: jest.fn().mockResolvedValue({ queue: 'q' }),
  bindQueue: jest.fn().mockResolvedValue(undefined),
  consume: jest.fn().mockResolvedValue({ consumerTag: 'tag-1' }),
});

const setup = () => {
  const channel = makeChannel();
  const connection = { getChannel: jest.fn().mockResolvedValue(channel) };
  const consumer = new RabbitMQConsumer(
    connection as never,
    {
      exchange: 'ex',
    } as never,
  );
  return { channel, consumer, connection };
};

describe('RabbitMQConsumer.register', () => {
  it('объявляет очередь через assertQueue и не вызывает checkQueue (404 закрывает канал)', async () => {
    const { channel, consumer } = setup();
    const def = Object.values(QUEUES)[0];

    await consumer.register({
      queue: def.name,
      routingKey: def.routingKey,
      handler: jest.fn(),
    });

    expect(channel.checkQueue).not.toHaveBeenCalled();
    expect(channel.assertQueue).toHaveBeenCalledWith(
      def.name,
      expect.objectContaining({ durable: def.durable ?? true }),
    );
    expect(channel.bindQueue).toHaveBeenCalledWith(
      def.name,
      'ex',
      def.routingKey,
    );
    expect(consumer.isActive(def.name)).toBe(true);
  });

  it('для очереди без определения берёт quorum-очередь по умолчанию', async () => {
    const { channel, consumer } = setup();

    await consumer.register({
      queue: 'custom.queue',
      routingKey: 'custom',
      handler: jest.fn(),
    });

    expect(channel.assertQueue).toHaveBeenCalledWith('custom.queue', {
      durable: true,
      arguments: { 'x-queue-type': 'quorum', 'x-max-priority': 5 },
    });
  });

  it('ошибку assertQueue пробрасывает наверх', async () => {
    const { channel, consumer } = setup();
    channel.assertQueue.mockRejectedValue(new Error('boom'));

    await expect(
      consumer.register({ queue: 'q', routingKey: 'k', handler: jest.fn() }),
    ).rejects.toThrow('boom');
    expect(channel.consume).not.toHaveBeenCalled();
  });
});

describe('RabbitMQConsumer: переподключение', () => {
  const messageOf = () =>
    ({
      content: Buffer.from('{"a":1}'),
      fields: { routingKey: 'k', exchange: 'ex', deliveryTag: 1 },
      properties: { messageId: 'm1' },
    }) as never;

  const registerWith = async (
    handler = jest.fn().mockResolvedValue(undefined),
  ) => {
    const { channel, consumer } = setup();

    await consumer.register({ queue: 'q', routingKey: 'k', handler });

    const deliver = channel.consume.mock.calls[0][1] as (m: unknown) => void;

    return { channel, consumer, deliver, handler };
  };

  const settle = async () => {
    for (let i = 0; i < 10; i++) await Promise.resolve();
  };

  it('повторный register той же очереди не создаёт второго консьюмера', async () => {
    const { channel, consumer } = setup();
    const options = { queue: 'q', routingKey: 'k', handler: jest.fn() };

    await consumer.register(options);
    await consumer.register(options);

    expect(channel.consume).toHaveBeenCalledTimes(1);
  });

  it('resetConsumers позволяет зарегистрировать очередь заново после обрыва', async () => {
    const { channel, consumer } = setup();
    const options = { queue: 'q', routingKey: 'k', handler: jest.fn() };

    await consumer.register(options);
    consumer.resetConsumers();

    expect(consumer.isActive('q')).toBe(false);

    await consumer.register(options);

    expect(channel.consume).toHaveBeenCalledTimes(2);
    expect(consumer.isActive('q')).toBe(true);
  });

  it('resetConsumers не снимает паузу очереди', async () => {
    const { consumer } = setup();

    await consumer.pause('q');
    consumer.resetConsumers();

    expect(consumer.isPaused('q')).toBe(true);
  });

  it('ack идёт в канал, из которого пришло сообщение, а не в новый после переподключения', async () => {
    const { channel, consumer, connection } = setup();
    const handler = jest.fn().mockResolvedValue(undefined);

    await consumer.register({ queue: 'q', routingKey: 'k', handler });
    const deliver = channel.consume.mock.calls[0][1] as (m: unknown) => void;
    const oldAck = jest.fn();
    const newAck = jest.fn();

    Object.assign(channel, { ack: oldAck });
    // После переподключения connection отдаёт уже другой канал
    connection.getChannel.mockResolvedValue({ ack: newAck });

    deliver(messageOf());
    await settle();

    expect(handler).toHaveBeenCalledTimes(1);
    expect(oldAck).toHaveBeenCalledTimes(1);
    expect(newAck).not.toHaveBeenCalled();
  });

  it('ошибка ack на закрытом канале логируется и не превращается в unhandled rejection', async () => {
    const { channel, deliver } = await registerWith();

    Object.assign(channel, {
      ack: jest.fn(() => {
        throw new Error('Channel closed');
      }),
    });
    log.warn.mockClear();

    deliver(messageOf());
    await settle();

    expect(log.warn).toHaveBeenCalledWith(
      expect.stringContaining('Не удалось подтвердить сообщение'),
      { error: 'Channel closed' },
    );
  });

  it('ошибка обработчика без слушателя error не бросает исключение', async () => {
    const { channel, deliver } = await registerWith(
      jest.fn().mockRejectedValue(new Error('handler failed')),
    );
    const nack = jest.fn();

    Object.assign(channel, { nack });

    deliver(messageOf());
    await settle();

    expect(nack).toHaveBeenCalledWith(expect.anything(), false, true);
  });

  it('если брокер отменил консьюмера (null), забывает тег и шлёт cancelled', async () => {
    const { consumer, deliver } = await registerWith();
    const onCancelled = jest.fn();

    consumer.on('cancelled', onCancelled);
    deliver(null);

    expect(consumer.isActive('q')).toBe(false);
    expect(onCancelled).toHaveBeenCalledWith({ queue: 'q' });
  });
});
