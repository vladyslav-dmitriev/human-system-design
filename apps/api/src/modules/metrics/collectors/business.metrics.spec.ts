import { MetricsService } from '../metrics.service';
import { BusinessMetrics } from './business.metrics';

const series = async (metrics: MetricsService, name: string) => {
  const metric = metrics.register.getSingleMetric(name) as unknown as {
    get: () => Promise<{
      values: Array<{ labels: Record<string, string>; value: number }>;
    }>;
  };
  const { values } = await metric.get();

  return values.map((v) => ({ ...v.labels, value: v.value }));
};

describe('BusinessMetrics', () => {
  let metrics: MetricsService;
  let business: BusinessMetrics;

  beforeEach(() => {
    metrics = new MetricsService();
    business = new BusinessMetrics(metrics);
  });

  it('counts registrations by status', async () => {
    business.registration('created');
    business.registration('created');
    business.registration('email_taken');

    expect(await series(metrics, 'user_registrations_total')).toEqual([
      { status: 'created', value: 2 },
      { status: 'email_taken', value: 1 },
    ]);
  });

  it('counts payments by type and status', async () => {
    business.payment('one_time_purchase', 'succeeded');
    business.payment('one_time_purchase', 'failed');

    expect(await series(metrics, 'payments_total')).toEqual([
      { type: 'one_time_purchase', status: 'succeeded', value: 1 },
      { type: 'one_time_purchase', status: 'failed', value: 1 },
    ]);
  });

  it('keeps Stripe event types bounded: unknown types collapse to "other"', async () => {
    business.stripeWebhook('invoice.paid', 'accepted');
    business.stripeWebhook('charge.dispute.created', 'ignored');
    business.stripeWebhook('evt_with_random_id_123', 'ignored');
    business.stripeWebhook(undefined, 'invalid_signature');

    const labels = await series(metrics, 'stripe_webhook_events_total');

    expect(labels).toEqual([
      { event_type: 'invoice.paid', status: 'accepted', value: 1 },
      { event_type: 'other', status: 'ignored', value: 2 },
      { event_type: 'unknown', status: 'invalid_signature', value: 1 },
    ]);
  });

  it('keeps email providers bounded: unknown provider becomes "unknown"', async () => {
    business.email('sendgrid', 'sent');
    business.email('resend', 'failed');
    business.email('user@example.com', 'sent');
    business.email(undefined, 'sent');

    expect(await series(metrics, 'emails_total')).toEqual([
      { provider: 'sendgrid', status: 'sent', value: 1 },
      { provider: 'resend', status: 'failed', value: 1 },
      { provider: 'unknown', status: 'sent', value: 2 },
    ]);
  });

  it('counts SMS and exhausted jobs', async () => {
    business.sms('twilio', 'rate_limited');
    business.jobExhausted('payment-queue');

    expect(await series(metrics, 'sms_total')).toEqual([
      { provider: 'twilio', status: 'rate_limited', value: 1 },
    ]);
    expect(await series(metrics, 'bullmq_jobs_exhausted_total')).toEqual([
      { queue: 'payment-queue', value: 1 },
    ]);
  });
  describe('initSeries (серии нулём при старте)', () => {
    const countSeries = async () => {
      const names = [
        'user_registrations_total',
        'payments_total',
        'stripe_webhook_events_total',
        'emails_total',
        'sms_total',
      ];
      const counts: Record<string, number> = {};

      for (const name of names) {
        counts[name] = (await series(metrics, name)).length;
      }

      return counts;
    };

    it('создаёт серии для всех достижимых комбинаций меток со значением 0', async () => {
      business.onModuleInit();

      expect(await countSeries()).toEqual({
        user_registrations_total: 2,
        payments_total: 6,
        // 4 типа событий + other для 4 статусов, плюс unknown только для invalid_signature
        stripe_webhook_events_total: 21,
        emails_total: 6,
        sms_total: 3,
      });
      expect(
        (await series(metrics, 'payments_total')).every((s) => s.value === 0),
      ).toBe(true);
      expect(await series(metrics, 'emails_total')).toContainEqual({
        provider: 'unknown',
        status: 'failed',
        value: 0,
      });
      expect(
        await series(metrics, 'stripe_webhook_events_total'),
      ).toContainEqual({
        event_type: 'unknown',
        status: 'invalid_signature',
        value: 0,
      });
    });

    it('серии из onModuleInit попадают в вывод /metrics нулями', async () => {
      business.onModuleInit();

      const text = await metrics.getMetrics();

      expect(text).toContain(
        'emails_total{provider="sendgrid",status="sent"} 0',
      );
      expect(text).toContain(
        'payments_total{type="subscription_purchase",status="failed"} 0',
      );
      expect(text).toContain(
        'sms_total{provider="twilio",status="rate_limited"} 0',
      );
    });

    it('не создаёт серий вне закрытых списков: всё достижимое через публичные методы уже есть', async () => {
      business.onModuleInit();
      const before = await countSeries();

      business.registration('created');
      business.payment('subscription_upgrade', 'failed');
      for (const status of [
        'accepted',
        'duplicate',
        'ignored',
        'enqueue_failed',
      ] as const) {
        business.stripeWebhook('unknown.event', status);
        business.stripeWebhook('invoice.paid', status);
      }
      business.stripeWebhook(undefined, 'invalid_signature');
      business.email('smtp-evil', 'sent');
      business.email(undefined, 'failed');
      business.sms('twilio', 'sent');

      expect(await countSeries()).toEqual(before);
    });

    it('не сбрасывает уже накопленные значения при повторном вызове', async () => {
      business.payment('one_time_purchase', 'succeeded');
      business.initSeries();

      expect(
        (await series(metrics, 'payments_total')).find(
          (s: Record<string, unknown>) =>
            s.type === 'one_time_purchase' && s.status === 'succeeded',
        )?.value,
      ).toBe(1);
    });

    it('increase() по первому событию видит серию: до inc() значение уже 0', async () => {
      business.onModuleInit();
      business.payment('one_time_purchase', 'failed');

      const failed = (await series(metrics, 'payments_total')).find(
        (s: Record<string, unknown>) =>
          s.type === 'one_time_purchase' && s.status === 'failed',
      );

      expect(failed?.value).toBe(1);
    });
  });
});
