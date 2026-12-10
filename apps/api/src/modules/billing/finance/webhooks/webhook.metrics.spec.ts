import { WebhookService } from './webhook.service';
import { PaymentProcessor } from './payment.processes';
import { MetricsService } from '../../../metrics/metrics.service';
import { BusinessMetrics } from '../../../metrics/collectors/business.metrics';

jest.mock('@nestjs/bullmq', () => ({
  WorkerHost: class WorkerHost {},
  Processor: () => () => undefined,
  OnWorkerEvent: () => () => undefined,
}));
jest.mock('./payment.handler', () => ({ PaymentHandler: class {} }));
jest.mock('../../payments', () => ({ PaymentsService: class {} }));
jest.mock('../../../redis', () => ({ REDIS_CLIENT: 'REDIS_CLIENT' }));
jest.mock('../../payment-method', () => ({ PaymentMethodService: class {} }));
jest.mock('../../invoice', () => ({ InvoiceService: class {} }));
jest.mock('../../../user', () => ({ UserRepository: class {} }));
jest.mock('../../feature', () => ({ FeatureRepository: class {} }));

const counter = async (metrics: MetricsService, name: string) => {
  const metric = metrics.register.getSingleMetric(name) as unknown as {
    get: () => Promise<{
      values: Array<{ labels: Record<string, string>; value: number }>;
    }>;
  };

  return (await metric.get()).values.map((v) => ({ ...v.labels, n: v.value }));
};

describe('Stripe webhook metrics', () => {
  const handler = {
    handleSubscriptionPurchase: jest.fn(),
    handleOneTimePurchase: jest.fn(),
    handleSubscriptionUpgrade: jest.fn(),
    handleSubscriptionSync: jest.fn(),
  };
  const payments = { constructEvent: jest.fn() };
  const redis = { set: jest.fn(), del: jest.fn() };
  const raw = Buffer.from('{}');
  let metrics: MetricsService;
  let service: WebhookService;

  const event = (type: string, id = 'evt_1') => ({
    id,
    type,
    data: { object: {} },
  });

  beforeEach(() => {
    jest.resetAllMocks();
    metrics = new MetricsService();
    service = new WebhookService(
      handler as never,
      payments as never,
      redis as never,
      new BusinessMetrics(metrics),
    );
    redis.set.mockResolvedValue('OK');
    redis.del.mockResolvedValue(1);
  });

  it('counts accepted events by type', async () => {
    payments.constructEvent.mockResolvedValue(event('invoice.paid'));

    await service.execute(raw, 'sig');

    expect(await counter(metrics, 'stripe_webhook_events_total')).toEqual([
      { event_type: 'invoice.paid', status: 'accepted', n: 1 },
    ]);
  });

  it('counts duplicates, ignored events and bad signatures without event ids in labels', async () => {
    payments.constructEvent.mockResolvedValueOnce(event('invoice.paid'));
    redis.set.mockResolvedValueOnce(null);
    await service.execute(raw, 'sig');

    payments.constructEvent.mockResolvedValueOnce(
      event('customer.created', 'evt_secret_id'),
    );
    await service.execute(raw, 'sig');

    payments.constructEvent.mockRejectedValueOnce(new Error('bad'));
    await service.execute(raw, 'sig').catch(() => undefined);

    expect(await counter(metrics, 'stripe_webhook_events_total')).toEqual([
      { event_type: 'invoice.paid', status: 'duplicate', n: 1 },
      { event_type: 'other', status: 'ignored', n: 1 },
      { event_type: 'unknown', status: 'invalid_signature', n: 1 },
    ]);
  });

  it('counts enqueue failures and rethrows', async () => {
    payments.constructEvent.mockResolvedValue(event('invoice.paid'));
    handler.handleSubscriptionPurchase.mockRejectedValue(new Error('redis'));

    await expect(service.execute(raw, 'sig')).rejects.toThrow('redis');

    expect(await counter(metrics, 'stripe_webhook_events_total')).toEqual([
      { event_type: 'invoice.paid', status: 'enqueue_failed', n: 1 },
    ]);
  });
});

describe('PaymentProcessor metrics', () => {
  let metrics: MetricsService;
  let processor: PaymentProcessor;
  const redis = { del: jest.fn() };

  const job = (name: string, attemptsMade = 1) =>
    ({
      name,
      attemptsMade,
      opts: { attempts: 5 },
      remove: jest.fn().mockResolvedValue(undefined),
      data: { eventId: 'evt_1', object: {} },
    }) as never;

  beforeEach(() => {
    jest.resetAllMocks();
    redis.del.mockResolvedValue(1);
    metrics = new MetricsService();
    processor = new PaymentProcessor(
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      redis as never,
      new BusinessMetrics(metrics),
    );
  });

  it('counts succeeded and failed payment attempts per type', async () => {
    jest
      .spyOn(processor, 'handleOneTimePurchase')
      .mockResolvedValueOnce(undefined)
      .mockRejectedValueOnce(new Error('db'));

    await processor.process(job('one-time-purchase'));
    await expect(processor.process(job('one-time-purchase'))).rejects.toThrow(
      'db',
    );

    expect(await counter(metrics, 'payments_total')).toEqual([
      { type: 'one_time_purchase', status: 'succeeded', n: 1 },
      { type: 'one_time_purchase', status: 'failed', n: 1 },
    ]);
  });

  it('does not count subscription sync as a payment', async () => {
    jest.spyOn(processor, 'handleSubscriptionSync').mockResolvedValue();

    await processor.process(job('subscription-sync'));

    expect(await counter(metrics, 'payments_total')).toEqual([]);
  });

  it('counts a job as exhausted only after the last attempt (even though the job is removed)', async () => {
    await processor.onFailed(job('one-time-purchase', 2), new Error('x'));
    expect(await counter(metrics, 'bullmq_jobs_exhausted_total')).toEqual([]);

    await processor.onFailed(job('one-time-purchase', 5), new Error('x'));
    expect(await counter(metrics, 'bullmq_jobs_exhausted_total')).toEqual([
      { queue: 'payment-queue', n: 1 },
    ]);
  });
});
