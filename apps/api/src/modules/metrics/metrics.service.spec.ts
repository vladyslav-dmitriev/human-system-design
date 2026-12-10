import { MetricsService } from './metrics.service';

describe('MetricsService scrape hooks', () => {
  it('runs registered hooks before rendering metrics', async () => {
    const metrics = new MetricsService();

    metrics.onScrape(() => {
      metrics.queueWaiting.labels('email-queue').set(5);

      return Promise.resolve();
    });

    expect(await metrics.getMetrics()).toContain(
      'bullmq_queue_waiting{queue="email-queue"} 5',
    );
  });

  it('still serves /metrics when a hook fails', async () => {
    const metrics = new MetricsService();

    metrics.onScrape(() => Promise.reject(new Error('redis down')));

    await expect(metrics.getMetrics()).resolves.toContain(
      'http_requests_total',
    );
  });

  it('exports the new series names the dashboards and alerts rely on', async () => {
    const metrics = new MetricsService();
    const names = (await metrics.register.getMetricsAsJSON()).map(
      (m) => m.name,
    );

    expect(names).toEqual(
      expect.arrayContaining([
        'bullmq_queue_waiting',
        'bullmq_queue_active',
        'bullmq_queue_failed',
        'bullmq_queue_oldest_waiting_age_seconds',
        'bullmq_jobs_exhausted_total',
        'user_registrations_total',
        'payments_total',
        'stripe_webhook_events_total',
        'emails_total',
        'sms_total',
      ]),
    );
  });
});
