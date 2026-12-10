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
});
