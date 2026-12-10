import { Prisma } from '@prisma/client';

import { AuthService } from './auth.service';
import { MetricsService } from '../metrics/metrics.service';
import { BusinessMetrics } from '../metrics/collectors/business.metrics';

jest.mock('../sender/email', () => ({ EmailService: class EmailService {} }));
jest.mock('../sender/email/email-verification.service', () => ({
  EmailVerificationService: class EmailVerificationService {},
}));
jest.mock('../sender/sms', () => ({ SmsService: class SmsService {} }));
jest.mock('../user', () => ({ UserRepository: class UserRepository {} }));
jest.mock('../redis', () => ({
  REDIS_CLIENT: 'REDIS_CLIENT',
  bumpSessionVersion: jest.fn(),
  getSessionVersion: jest.fn(),
}));
jest.mock('./auth.repository', () => ({
  AuthRepository: class AuthRepository {},
}));

describe('AuthService registration metrics', () => {
  const userRepository = {
    checkUserEmailExist: jest.fn(),
    createUser: jest.fn(),
  };
  const emailService = { sendVerificationEmail: jest.fn() };
  const emailVerification = { createToken: jest.fn() };
  const dto = {
    name: 'Ann',
    email: 'a@test.dev',
    password: 'secret-pass',
    locale: 'en',
  };
  let metrics: MetricsService;
  let service: AuthService;

  const registrations = async () => {
    const metric = metrics.register.getSingleMetric(
      'user_registrations_total',
    ) as unknown as {
      get: () => Promise<{
        values: Array<{ labels: { status: string }; value: number }>;
      }>;
    };

    return (await metric.get()).values.map((v) => ({
      status: v.labels.status,
      n: v.value,
    }));
  };

  beforeEach(() => {
    jest.resetAllMocks();
    metrics = new MetricsService();
    emailVerification.createToken.mockReturnValue('t');
    service = new AuthService(
      {} as never,
      userRepository as never,
      emailService as never,
      emailVerification as never,
      {} as never,
      {} as never,
      new BusinessMetrics(metrics),
    );
  });

  it('counts a created account', async () => {
    userRepository.checkUserEmailExist.mockResolvedValue(null);
    userRepository.createUser.mockResolvedValue({ id: 'u1' });

    await service.createAccount(dto as never);

    expect(await registrations()).toEqual([{ status: 'created', n: 1 }]);
  });

  it('counts a taken email, both on lookup and on a unique-constraint race', async () => {
    userRepository.checkUserEmailExist.mockResolvedValueOnce({ id: 'u0' });
    await service.createAccount(dto as never).catch(() => undefined);

    userRepository.checkUserEmailExist.mockResolvedValueOnce(null);
    userRepository.createUser.mockRejectedValueOnce(
      new Prisma.PrismaClientKnownRequestError('dup', {
        code: 'P2002',
        clientVersion: 'test',
      }),
    );
    await service.createAccount(dto as never).catch(() => undefined);

    expect(await registrations()).toEqual([{ status: 'email_taken', n: 2 }]);
  });
});
