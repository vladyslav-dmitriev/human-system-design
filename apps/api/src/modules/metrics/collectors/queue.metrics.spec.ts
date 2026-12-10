import { QUEUE } from 'config/queue.config';
import { MetricsService } from '../metrics.service';
import { QueueMetrics } from './queue.metrics';

jest.mock('@nestjs/bullmq', () => ({ InjectQueue: () => () => undefined }));

type FakeQueue = {
  getJobCounts: jest.Mock;
  getWaiting: jest.Mock;
};

const fakeQueue = (
  counts: Record<string, number>,
  oldestTimestamp?: number,
): FakeQueue => ({
  getJobCounts: jest.fn().mockResolvedValue(counts),
  getWaiting: jest
    .fn()
    .mockResolvedValue(
      oldestTimestamp === undefined ? [] : [{ timestamp: oldestTimestamp }],
    ),
});

const sample = async (
  metrics: MetricsService,
  name: string,
): Promise<Record<string, number>> => {
  const metric = metrics.register.getSingleMetric(name);
  const { values } = await (
    metric as unknown as {
      get: () => Promise<{
        values: Array<{ labels: { queue: string }; value: number }>;
      }>;
    }
  ).get();

  return Object.fromEntries(values.map((v) => [v.labels.queue, v.value]));
};

describe('QueueMetrics', () => {
  const NOW = 1_800_000_000_000;
  let metrics: MetricsService;

  beforeEach(() => {
    jest.spyOn(Date, 'now').mockReturnValue(NOW);
    metrics = new MetricsService();
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  const build = (email: FakeQueue, pdf: FakeQueue, payment: FakeQueue) =>
    new QueueMetrics(metrics, email as never, pdf as never, payment as never);

  it('exports waiting, active, failed and oldest-waiting age per queue', async () => {
    const email = fakeQueue({ waiting: 4, active: 1, failed: 2 }, NOW - 90_000);
    const pdf = fakeQueue({ waiting: 0, active: 0, failed: 0 });
    const payment = fakeQueue(
      { waiting: 7, active: 2, failed: 0 },
      NOW - 5_500,
    );

    await build(email, pdf, payment).collect();

    expect(await sample(metrics, 'bullmq_queue_waiting')).toEqual({
      [QUEUE.EmailQueue]: 4,
      [QUEUE.PdfQueue]: 0,
      [QUEUE.PaymentQueue]: 7,
    });
    expect(await sample(metrics, 'bullmq_queue_active')).toEqual({
      [QUEUE.EmailQueue]: 1,
      [QUEUE.PdfQueue]: 0,
      [QUEUE.PaymentQueue]: 2,
    });
    expect(await sample(metrics, 'bullmq_queue_failed')).toEqual({
      [QUEUE.EmailQueue]: 2,
      [QUEUE.PdfQueue]: 0,
      [QUEUE.PaymentQueue]: 0,
    });
    expect(
      await sample(metrics, 'bullmq_queue_oldest_waiting_age_seconds'),
    ).toEqual({
      [QUEUE.EmailQueue]: 90,
      [QUEUE.PdfQueue]: 0,
      [QUEUE.PaymentQueue]: 5.5,
    });
  });

  it('reads only the single oldest waiting job, not the whole list', async () => {
    const email = fakeQueue({ waiting: 1000 }, NOW - 1000);

    await build(email, fakeQueue({}), fakeQueue({})).collect();

    expect(email.getWaiting).toHaveBeenCalledWith(0, 0);
    expect(email.getJobCounts).toHaveBeenCalledWith(
      'waiting',
      'active',
      'failed',
    );
  });

  it('never exports negative age when the clock is behind the job timestamp', async () => {
    const email = fakeQueue({ waiting: 1 }, NOW + 5_000);

    await build(email, fakeQueue({}), fakeQueue({})).collect();

    expect(
      (await sample(metrics, 'bullmq_queue_oldest_waiting_age_seconds'))[
        QUEUE.EmailQueue
      ],
    ).toBe(0);
  });

  it('drops the series (no stale values) when Redis is unavailable', async () => {
    const collector = build(
      fakeQueue({ waiting: 3 }),
      fakeQueue({}),
      fakeQueue({}),
    );

    await collector.collect();
    expect(
      Object.keys(await sample(metrics, 'bullmq_queue_waiting')),
    ).toHaveLength(3);

    const broken = fakeQueue({});

    broken.getJobCounts.mockRejectedValue(new Error('ECONNREFUSED'));
    await build(broken, fakeQueue({}), fakeQueue({})).collect();

    expect(await sample(metrics, 'bullmq_queue_waiting')).toEqual({});
    expect(
      await sample(metrics, 'bullmq_queue_oldest_waiting_age_seconds'),
    ).toEqual({});
  });

  it('registers itself as a scrape hook, so /metrics refreshes the gauges', async () => {
    const email = fakeQueue({ waiting: 9 });
    const collector = build(email, fakeQueue({}), fakeQueue({}));

    collector.onModuleInit();
    const text = await metrics.getMetrics();

    expect(text).toContain('bullmq_queue_waiting{queue="email-queue"} 9');
  });

  it('при старте создаёт серии bullmq_jobs_exhausted_total нулём для всех очередей', async () => {
    const queue = () => fakeQueue({});

    build(queue(), queue(), queue()).onModuleInit();

    expect(await sample(metrics, 'bullmq_jobs_exhausted_total')).toEqual({
      [QUEUE.EmailQueue]: 0,
      [QUEUE.PdfQueue]: 0,
      [QUEUE.PaymentQueue]: 0,
    });
  });
});
