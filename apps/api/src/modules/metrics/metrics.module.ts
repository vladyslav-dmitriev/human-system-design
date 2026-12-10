import { Global, Module } from '@nestjs/common';
import { APP_INTERCEPTOR } from '@nestjs/core';

import { QUEUE } from 'config/queue.config';
import { registerQueue } from 'utils/queue';

import { MetricsService } from './metrics.service';
import { MetricsController } from './metrics.controller';
import { MetricsInterceptor } from './metrics.interceptor';
import { RedisMetrics } from './collectors/redis.metrics';
import { DatabaseMetrics } from './collectors/database.metrics';
import { BusinessMetrics } from './collectors/business.metrics';
import { QueueMetrics } from './collectors/queue.metrics';

// Global, so CacheModule and PrismaModule can use the collectors without
// importing MetricsModule (MetricsModule itself depends on nothing -> no cycles).
@Global()
@Module({
  // Очереди нужны только для gauge'ов глубины (QueueMetrics); подключение к Redis общее из BullModule.forRootAsync
  imports: [
    registerQueue(QUEUE.EmailQueue),
    registerQueue(QUEUE.PdfQueue),
    registerQueue(QUEUE.PaymentQueue),
  ],
  controllers: [MetricsController],
  providers: [
    MetricsService,
    RedisMetrics,
    DatabaseMetrics,
    BusinessMetrics,
    QueueMetrics,
    {
      provide: APP_INTERCEPTOR,
      useClass: MetricsInterceptor,
    },
  ],
  exports: [MetricsService, RedisMetrics, DatabaseMetrics, BusinessMetrics],
})
export class MetricsModule {}
