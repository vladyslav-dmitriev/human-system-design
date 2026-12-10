import { Injectable } from '@nestjs/common';
import client from 'prom-client';

@Injectable()
export class MetricsService {
  public readonly register = new client.Registry();

  // ====== DEFAULT METRICS ======
  constructor() {
    client.collectDefaultMetrics({
      register: this.register,
    });
  }

  // ====== HTTP ======
  public httpRequestsTotal = new client.Counter({
    name: 'http_requests_total',
    help: 'Total HTTP requests',
    labelNames: ['method', 'route', 'status'],
    registers: [this.register],
  });

  public httpRequestDuration = new client.Histogram({
    name: 'http_request_duration_seconds',
    help: 'HTTP request duration',
    labelNames: ['method', 'route', 'status'],
    buckets: [0.01, 0.05, 0.1, 0.3, 0.5, 1, 2, 5],
    registers: [this.register],
  });

  // ====== REDIS ======
  public redisCacheHitsMisses = new client.Counter({
    name: 'redis_cache_hits_misses',
    help: 'Redis cache hits/misses',
    labelNames: ['result'],
    registers: [this.register],
  });

  // ====== DATABASE ======
  public dbQueryDuration = new client.Histogram({
    name: 'database_query_duration_seconds',
    help: 'Database query duration',
    labelNames: ['operation', 'model'],
    buckets: [0.005, 0.01, 0.05, 0.1, 0.3, 1, 2],
    registers: [this.register],
  });

  // ====== BULLMQ (gauge'ы обновляются на скрейпе, см. QueueMetrics) ======
  // Метка queue: email-queue, pdf-queue, payment-queue (3 значения, жёсткий список).
  public queueWaiting = new client.Gauge({
    name: 'bullmq_queue_waiting',
    help: 'Jobs waiting in the BullMQ queue',
    labelNames: ['queue'],
    registers: [this.register],
  });

  public queueActive = new client.Gauge({
    name: 'bullmq_queue_active',
    help: 'Jobs being processed in the BullMQ queue',
    labelNames: ['queue'],
    registers: [this.register],
  });

  public queueFailed = new client.Gauge({
    name: 'bullmq_queue_failed',
    help: 'Jobs in the failed set of the BullMQ queue (payment-queue removes exhausted jobs, use bullmq_jobs_exhausted_total)',
    labelNames: ['queue'],
    registers: [this.register],
  });

  public queueOldestWaitingAge = new client.Gauge({
    name: 'bullmq_queue_oldest_waiting_age_seconds',
    help: 'Age of the oldest waiting job in seconds (0 when the queue has no waiting jobs)',
    labelNames: ['queue'],
    registers: [this.register],
  });

  public jobsExhausted = new client.Counter({
    name: 'bullmq_jobs_exhausted_total',
    help: 'Jobs that failed after the last retry attempt',
    labelNames: ['queue'],
    registers: [this.register],
  });

  // ====== BUSINESS (метки только из закрытых списков: статус, провайдер, тип события) ======
  public userRegistrations = new client.Counter({
    name: 'user_registrations_total',
    help: 'Account registrations by outcome',
    labelNames: ['status'],
    registers: [this.register],
  });

  public payments = new client.Counter({
    name: 'payments_total',
    help: 'Payment jobs processed from Stripe events (per attempt; succeeded includes idempotent repeats)',
    labelNames: ['type', 'status'],
    registers: [this.register],
  });

  public stripeWebhookEvents = new client.Counter({
    name: 'stripe_webhook_events_total',
    help: 'Stripe webhook events by type and outcome',
    labelNames: ['event_type', 'status'],
    registers: [this.register],
  });

  public emailsSent = new client.Counter({
    name: 'emails_total',
    help: 'Emails sent through the provider (per attempt)',
    labelNames: ['provider', 'status'],
    registers: [this.register],
  });

  public smsSent = new client.Counter({
    name: 'sms_total',
    help: 'SMS verification codes by provider and outcome',
    labelNames: ['provider', 'status'],
    registers: [this.register],
  });

  // ====== HELPERS ======
  private readonly scrapeHooks: Array<() => Promise<void>> = [];

  /** Хук вызывается перед каждой выдачей /metrics (обновление gauge'ов, которым нужен внешний запрос). */
  onScrape(hook: () => Promise<void>): void {
    this.scrapeHooks.push(hook);
  }

  async getMetrics(): Promise<string> {
    // Сбой хука не должен ронять /metrics: остальные метрики нужны всегда
    await Promise.allSettled(this.scrapeHooks.map((hook) => hook()));

    return this.register.metrics();
  }
}
