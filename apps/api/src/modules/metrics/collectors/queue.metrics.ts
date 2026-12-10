import { Inject, Injectable, Logger, OnModuleInit } from '@nestjs/common';
import { InjectQueue } from '@nestjs/bullmq';
import type { Queue } from 'bullmq';

import { QUEUE } from 'config/queue.config';
import { MetricsService } from '../metrics.service';

/** Redis недоступен: не держим скрейп дольше этого времени (интервал скрейпа Alloy 60 с). */
export const QUEUE_SCRAPE_TIMEOUT_MS = 3000;

/**
 * Gauge'ы очередей считаются в момент скрейпа `/metrics` (глубина, активные, упавшие,
 * возраст самой старой ожидающей задачи). Задачи не читаются, кроме одной: старейшей.
 */
@Injectable()
export class QueueMetrics implements OnModuleInit {
  private readonly logger = new Logger(QueueMetrics.name);
  private readonly queues: Record<string, Queue>;

  constructor(
    @Inject(MetricsService) private readonly metrics: MetricsService,
    @InjectQueue(QUEUE.EmailQueue) emailQueue: Queue,
    @InjectQueue(QUEUE.PdfQueue) pdfQueue: Queue,
    @InjectQueue(QUEUE.PaymentQueue) paymentQueue: Queue,
  ) {
    this.queues = {
      [QUEUE.EmailQueue]: emailQueue,
      [QUEUE.PdfQueue]: pdfQueue,
      [QUEUE.PaymentQueue]: paymentQueue,
    };
  }

  onModuleInit() {
    this.metrics.onScrape(() => this.collect());

    // Серия счётчика появляется после первого inc(), и increase() в алерте QueueJobsExhausted
    // не видит первую исчерпанную задачу после рестарта: создаём серии нулём (3 очереди).
    for (const name of Object.keys(this.queues)) {
      this.metrics.jobsExhausted.labels(name).inc(0);
    }
  }

  async collect(): Promise<void> {
    try {
      await this.withTimeout(
        Promise.all(
          Object.entries(this.queues).map(([name, queue]) =>
            this.collectQueue(name, queue),
          ),
        ),
      );
    } catch (error) {
      // Устаревшие значения хуже отсутствия данных: убираем серии, алерты на очереди
      // должны срабатывать и по пропаже (Redis недоступен), а не показывать старое «0»
      this.metrics.queueWaiting.reset();
      this.metrics.queueActive.reset();
      this.metrics.queueFailed.reset();
      this.metrics.queueOldestWaitingAge.reset();
      this.logger.warn(
        `Queue metrics not collected: ${error instanceof Error ? error.message : 'unknown error'}`,
      );
    }
  }

  private async collectQueue(name: string, queue: Queue) {
    const [counts, oldest] = await Promise.all([
      queue.getJobCounts('waiting', 'active', 'failed'),
      // Список ожидания отдаётся по возрастанию: индекс 0 = самая старая задача
      queue.getWaiting(0, 0),
    ]);

    const timestamp = oldest[0]?.timestamp;

    this.metrics.queueWaiting.labels(name).set(counts.waiting ?? 0);
    this.metrics.queueActive.labels(name).set(counts.active ?? 0);
    this.metrics.queueFailed.labels(name).set(counts.failed ?? 0);
    this.metrics.queueOldestWaitingAge
      .labels(name)
      .set(timestamp ? Math.max(0, (Date.now() - timestamp) / 1000) : 0);
  }

  private withTimeout<T>(promise: Promise<T>): Promise<T> {
    let timer: NodeJS.Timeout;

    return Promise.race([
      promise,
      new Promise<never>((_, reject) => {
        timer = setTimeout(
          () => reject(new Error('timeout')),
          QUEUE_SCRAPE_TIMEOUT_MS,
        );
      }),
    ]).finally(() => clearTimeout(timer));
  }
}
