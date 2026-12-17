import {
  Global,
  Inject,
  Logger,
  Module,
  OnApplicationShutdown,
} from '@nestjs/common';
import Redis from 'ioredis';

import { getRedisUrl } from '../../config/redis.config';
import { REDIS_CLIENT } from './redis.constants';
import { SessionVersionService } from './session-version';

export { REDIS_CLIENT };

@Global()
@Module({
  providers: [
    {
      provide: REDIS_CLIENT,
      useFactory: () => {
        const logger = new Logger('Redis');
        const client = new Redis(getRedisUrl());

        client.on('connect', () => logger.log('Connected'));
        client.on('reconnecting', () => logger.warn('Reconnecting...'));
        client.on('error', (error) => logger.error(error.message));

        return client;
      },
    },
    SessionVersionService,
  ],
  exports: [REDIS_CLIENT, SessionVersionService],
})
export class RedisModule implements OnApplicationShutdown {
  constructor(@Inject(REDIS_CLIENT) private readonly redis: Redis) {}

  async onApplicationShutdown() {
    await this.redis.quit().catch(() => this.redis.disconnect());
  }
}
