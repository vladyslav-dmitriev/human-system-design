import { Test } from '@nestjs/testing';

import { RabbitMQModule } from './rabbitmq.module';
import { RabbitMQService } from './rabbitmq.service';
import { RABBITMQ_CONNECTION } from './constants/tokens.constants';
import type { RabbitMQConnection } from './managers/connection.manager';

jest.mock('uuid', () => ({ v4: () => 'test-id' }));

describe('RabbitMQModule при недоступном брокере', () => {
  it('стартует и останавливается без исключений, не ждёт брокера и не держит таймеры', async () => {
    const moduleRef = await Test.createTestingModule({
      imports: [
        RabbitMQModule.forRootAsync({
          // Порт 1: соединение отклоняется сразу
          useFactory: () => ({
            config: {
              url: 'amqp://guest:guest@127.0.0.1:1/',
              reconnectInterval: 60_000,
            },
          }),
        }),
      ],
    })
      .setLogger(false as never)
      .compile();

    const startedAt = Date.now();

    await moduleRef.init();

    // Старт не ждёт подключения: первая попытка идёт в фоне
    expect(Date.now() - startedAt).toBeLessThan(1000);

    const service = moduleRef.get(RabbitMQService);
    const connection = moduleRef.get<RabbitMQConnection>(RABBITMQ_CONNECTION);

    expect(service.isAvailable()).toBe(false);
    await expect(connection.getChannel()).rejects.toThrow(
      'RabbitMQ недоступен',
    );

    // close() отменяет повторные попытки: процесс не остаётся с висящим таймером
    await moduleRef.close();
  });
});
