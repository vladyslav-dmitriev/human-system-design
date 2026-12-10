import { HttpException, HttpStatus } from '@nestjs/common';

import { EmailService } from './email.service';
import { SmsService } from '../sms/sms.service';
import { MetricsService } from '../../metrics/metrics.service';
import { BusinessMetrics } from '../../metrics/collectors/business.metrics';

jest.mock('@nestjs/bullmq', () => ({ InjectQueue: () => () => undefined }));
jest.mock('../../redis', () => ({ REDIS_CLIENT: 'REDIS_CLIENT' }));
jest.mock('../../user/user.repository', () => ({
  UserRepository: class UserRepository {},
}));

const counter = async (metrics: MetricsService, name: string) => {
  const metric = metrics.register.getSingleMetric(name) as unknown as {
    get: () => Promise<{
      values: Array<{ labels: Record<string, string>; value: number }>;
    }>;
  };

  return (await metric.get()).values.map((v) => ({ ...v.labels, n: v.value }));
};

describe('EmailService metrics', () => {
  const message = { to: 'a@test.dev', subject: 's', html: '<p/>' };
  let metrics: MetricsService;

  beforeEach(() => {
    metrics = new MetricsService();
  });

  const build = (provider: object) =>
    new EmailService(
      provider as never,
      { add: jest.fn() } as never,
      {} as never,
      new BusinessMetrics(metrics),
    );

  it('counts sent emails by provider, without addresses in labels', async () => {
    const service = build({
      providerName: 'resend',
      sendEmail: jest.fn().mockResolvedValue(undefined),
    });

    await service.sendEmail(message);

    expect(await counter(metrics, 'emails_total')).toEqual([
      { provider: 'resend', status: 'sent', n: 1 },
    ]);
  });

  it('counts failed attempts and rethrows so BullMQ retries', async () => {
    const service = build({
      providerName: 'sendgrid',
      sendEmail: jest.fn().mockRejectedValue(new Error('boom')),
    });

    await expect(service.sendEmail(message)).rejects.toThrow('boom');

    expect(await counter(metrics, 'emails_total')).toEqual([
      { provider: 'sendgrid', status: 'failed', n: 1 },
    ]);
  });
});

describe('SmsService metrics', () => {
  let metrics: MetricsService;
  const provider = { sendSmsCode: jest.fn(), verifySmsCode: jest.fn() };
  const redis = { set: jest.fn(), incr: jest.fn(), get: jest.fn() };
  const config = { get: jest.fn() };

  beforeEach(() => {
    jest.resetAllMocks();
    metrics = new MetricsService();
    redis.set.mockResolvedValue('OK');
    redis.incr.mockResolvedValue(1);
  });

  const build = () =>
    new SmsService(
      provider,
      {} as never,
      redis as never,
      config as never,
      new BusinessMetrics(metrics),
    );

  it('counts sent codes', async () => {
    provider.sendSmsCode.mockResolvedValue(true);

    await build().sendSmsCode({ phoneNumber: '+380501234567' });

    expect(await counter(metrics, 'sms_total')).toEqual([
      { provider: 'twilio', status: 'sent', n: 1 },
    ]);
  });

  it('counts provider failures and rethrows', async () => {
    provider.sendSmsCode.mockRejectedValue(new Error('twilio down'));

    await expect(
      build().sendSmsCode({ phoneNumber: '+380501234567' }),
    ).rejects.toThrow('twilio down');

    expect(await counter(metrics, 'sms_total')).toEqual([
      { provider: 'twilio', status: 'failed', n: 1 },
    ]);
  });

  it('counts rate-limited requests and does not call the provider', async () => {
    redis.incr.mockResolvedValue(10_000);

    const error = await build()
      .sendSmsCode({ phoneNumber: '+380501234567' })
      .catch((e: unknown) => e);

    expect(error).toBeInstanceOf(HttpException);
    expect((error as HttpException).getStatus()).toBe(
      HttpStatus.TOO_MANY_REQUESTS,
    );
    expect(provider.sendSmsCode).not.toHaveBeenCalled();
    expect(await counter(metrics, 'sms_total')).toEqual([
      { provider: 'twilio', status: 'rate_limited', n: 1 },
    ]);
  });
});
