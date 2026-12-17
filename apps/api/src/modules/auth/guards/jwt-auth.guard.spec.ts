import {
  Logger,
  ServiceUnavailableException,
  UnauthorizedException,
  type ExecutionContext,
} from '@nestjs/common';
import { decode } from '@auth/core/jwt';

import { AuthGuard } from './jwt-auth.guard';

jest.mock('@auth/core/jwt', () => ({ decode: jest.fn() }));

const decodeMock = decode as jest.Mock;

const ctx = (request: Record<string, unknown>) =>
  ({
    switchToHttp: () => ({ getRequest: () => request }),
  }) as unknown as ExecutionContext;

describe('AuthGuard', () => {
  const sessionVersions = { get: jest.fn() };
  const prisma = { user: { findUnique: jest.fn() } };
  let guard: AuthGuard;
  const env = { ...process.env };

  beforeEach(() => {
    decodeMock.mockReset();
    sessionVersions.get.mockReset().mockResolvedValue(0);
    prisma.user.findUnique.mockReset().mockResolvedValue({ id: 'u1' });
    guard = new AuthGuard(sessionVersions as never, prisma as never);
    process.env = { ...env, AUTH_SECRET: 'test-secret' };
    delete process.env.NEXTAUTH_SECRET;
    jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
  });

  afterAll(() => {
    process.env = env;
    jest.restoreAllMocks();
  });

  it('rejects a request without cookies', async () => {
    await expect(guard.canActivate(ctx({}))).rejects.toBeInstanceOf(
      UnauthorizedException,
    );
    expect(decodeMock).not.toHaveBeenCalled();
  });

  it('rejects a request with unrelated cookies only', async () => {
    await expect(
      guard.canActivate(ctx({ cookies: { foo: 'bar' } })),
    ).rejects.toBeInstanceOf(UnauthorizedException);
  });

  it.each([
    'authjs.session-token',
    '__Secure-authjs.session-token',
    'next-auth.session-token',
    '__Secure-next-auth.session-token',
  ])('uses %s as the cookie name and salt', async (name) => {
    decodeMock.mockResolvedValue({ id: 'u1', email: 'a@test.dev' });
    const request: Record<string, unknown> = { cookies: { [name]: 'tok' } };

    await expect(guard.canActivate(ctx(request))).resolves.toBe(true);

    expect(decodeMock).toHaveBeenCalledWith({
      token: 'tok',
      secret: 'test-secret',
      salt: name,
    });
  });

  describe('production: only the __Secure- cookie is accepted', () => {
    beforeEach(() => {
      process.env.NODE_ENV = 'production';
    });

    it.each([
      'authjs.session-token',
      'next-auth.session-token',
      '__Secure-next-auth.session-token',
    ])('%s is ignored: 401 and no decode', async (name) => {
      await expect(
        guard.canActivate(ctx({ cookies: { [name]: 'forged' } })),
      ).rejects.toBeInstanceOf(UnauthorizedException);
      expect(decodeMock).not.toHaveBeenCalled();
    });

    it('a forged plain cookie next to the real __Secure- one does not win', async () => {
      decodeMock.mockResolvedValue({ id: 'u1', email: 'a@test.dev' });

      await guard.canActivate(
        ctx({
          cookies: {
            'authjs.session-token': 'forged',
            '__Secure-authjs.session-token': 'real',
          },
        }),
      );

      expect(decodeMock).toHaveBeenCalledWith({
        token: 'real',
        secret: 'test-secret',
        salt: '__Secure-authjs.session-token',
      });
    });
  });

  it('puts the decoded session into request.user, preferring payload.id over sub', async () => {
    decodeMock.mockResolvedValue({
      id: 'u1',
      sub: 'other',
      email: 'a@test.dev',
      name: 'Ann',
      role: 'ADMIN',
    });
    const request: Record<string, unknown> = {
      cookies: { 'authjs.session-token': 't' },
    };

    await guard.canActivate(ctx(request));

    expect(request.user).toEqual({
      id: 'u1',
      email: 'a@test.dev',
      name: 'Ann',
      role: 'ADMIN',
    });
  });

  it('falls back to sub when payload has no id', async () => {
    decodeMock.mockResolvedValue({ sub: 'sub-1', email: 'a@test.dev' });
    const request: Record<string, unknown> = {
      cookies: { 'authjs.session-token': 't' },
    };

    await guard.canActivate(ctx(request));

    expect((request.user as { id: string }).id).toBe('sub-1');
  });

  it('accepts NEXTAUTH_SECRET when AUTH_SECRET is unset', async () => {
    delete process.env.AUTH_SECRET;
    process.env.NEXTAUTH_SECRET = 'legacy';
    decodeMock.mockResolvedValue({ id: 'u1', email: 'e' });

    await guard.canActivate(ctx({ cookies: { 'authjs.session-token': 't' } }));

    expect(decodeMock).toHaveBeenCalledWith(
      expect.objectContaining({ secret: 'legacy' }),
    );
  });

  it('rejects (401) when no secret is configured, never decodes', async () => {
    delete process.env.AUTH_SECRET;

    await expect(
      guard.canActivate(ctx({ cookies: { 'authjs.session-token': 't' } })),
    ).rejects.toBeInstanceOf(UnauthorizedException);
    expect(decodeMock).not.toHaveBeenCalled();
  });

  it('rejects an empty payload and does not set request.user', async () => {
    decodeMock.mockResolvedValue(null);
    const request: Record<string, unknown> = {
      cookies: { 'authjs.session-token': 't' },
    };

    await expect(guard.canActivate(ctx(request))).rejects.toBeInstanceOf(
      UnauthorizedException,
    );
    expect(request.user).toBeUndefined();
  });

  it('rejects a token that fails to decode (tampered or expired)', async () => {
    decodeMock.mockRejectedValue(new Error('JWTExpired'));

    await expect(
      guard.canActivate(ctx({ cookies: { 'authjs.session-token': 't' } })),
    ).rejects.toBeInstanceOf(UnauthorizedException);
  });

  describe('session version (revoking sessions)', () => {
    const request = () => ({ cookies: { 'authjs.session-token': 't' } });

    it('token without sessionVersion counts as 0: passes while User.tokenVersion is 0', async () => {
      decodeMock.mockResolvedValue({ id: 'u1', email: 'e' });

      await expect(guard.canActivate(ctx(request()))).resolves.toBe(true);
      expect(sessionVersions.get).toHaveBeenCalledWith('u1');
    });

    it('token version equal to the current one passes', async () => {
      decodeMock.mockResolvedValue({ id: 'u1', sessionVersion: 3 });
      sessionVersions.get.mockResolvedValue(3);

      await expect(guard.canActivate(ctx(request()))).resolves.toBe(true);
    });

    it('token without the field after the version was bumped -> 401 UNAUTHORIZED', async () => {
      decodeMock.mockResolvedValue({ id: 'u1' });
      sessionVersions.get.mockResolvedValue(1);
      const req = request() as Record<string, unknown>;

      await expect(guard.canActivate(ctx(req))).rejects.toMatchObject({
        status: 401,
        response: expect.objectContaining({ code: 'UNAUTHORIZED' }),
      });
      expect(req.user).toBeUndefined();
    });

    it('stale token version (lower than the current one) -> 401', async () => {
      decodeMock.mockResolvedValue({ id: 'u1', sessionVersion: 1 });
      sessionVersions.get.mockResolvedValue(2);

      await expect(guard.canActivate(ctx(request()))).rejects.toBeInstanceOf(
        UnauthorizedException,
      );
    });

    it('token version ahead of the current one -> 401, never trusted', async () => {
      decodeMock.mockResolvedValue({ id: 'u1', sessionVersion: 5 });
      sessionVersions.get.mockResolvedValue(0);

      await expect(guard.canActivate(ctx(request()))).rejects.toBeInstanceOf(
        UnauthorizedException,
      );
    });

    it.each(['2', -1, null, {}])(
      'non-numeric or negative sessionVersion %j in the token counts as 0',
      async (value) => {
        decodeMock.mockResolvedValue({ id: 'u1', sessionVersion: value });
        sessionVersions.get.mockResolvedValue(1);

        await expect(guard.canActivate(ctx(request()))).rejects.toBeInstanceOf(
          UnauthorizedException,
        );
      },
    );

    it('user missing in the DB (no version) -> 401', async () => {
      decodeMock.mockResolvedValue({ id: 'ghost' });
      sessionVersions.get.mockResolvedValue(null);

      await expect(guard.canActivate(ctx(request()))).rejects.toBeInstanceOf(
        UnauthorizedException,
      );
    });

    it('version store down (DB unreachable) -> 503, not 401 and not a pass', async () => {
      decodeMock.mockResolvedValue({ id: 'u1' });
      sessionVersions.get.mockRejectedValue(new Error('ECONNREFUSED'));

      await expect(guard.canActivate(ctx(request()))).rejects.toBeInstanceOf(
        ServiceUnavailableException,
      );
    });

    it('a token without any user id is rejected', async () => {
      decodeMock.mockResolvedValue({ email: 'e' });

      await expect(guard.canActivate(ctx(request()))).rejects.toBeInstanceOf(
        UnauthorizedException,
      );
    });
  });
  describe('user must exist in the database', () => {
    const request = () => ({ cookies: { 'authjs.session-token': 't' } });

    it('401 when the token is valid but the user is gone (e.g. DB restored from an old backup)', async () => {
      decodeMock.mockResolvedValue({ id: 'ghost', email: 'a@test.dev' });
      prisma.user.findUnique.mockResolvedValue(null);

      await expect(guard.canActivate(ctx(request()))).rejects.toBeInstanceOf(
        UnauthorizedException,
      );
      expect(prisma.user.findUnique).toHaveBeenCalledWith({
        where: { id: 'ghost' },
        select: { id: true },
      });
    });

    it('does not hit the DB again for a known user within the TTL', async () => {
      decodeMock.mockResolvedValue({ id: 'u1', email: 'a@test.dev' });

      await guard.canActivate(ctx(request()));
      await guard.canActivate(ctx(request()));

      expect(prisma.user.findUnique).toHaveBeenCalledTimes(1);
    });

    it('a missing user is not cached: the next request checks the DB again', async () => {
      decodeMock.mockResolvedValue({ id: 'u2', email: 'a@test.dev' });
      prisma.user.findUnique.mockResolvedValueOnce(null);

      await expect(guard.canActivate(ctx(request()))).rejects.toBeInstanceOf(
        UnauthorizedException,
      );
      prisma.user.findUnique.mockResolvedValueOnce({ id: 'u2' });
      await expect(guard.canActivate(ctx(request()))).resolves.toBe(true);
    });

    it('503 (not 401) when the DB lookup itself fails', async () => {
      decodeMock.mockResolvedValue({ id: 'u1', email: 'a@test.dev' });
      prisma.user.findUnique.mockRejectedValue(new Error('db down'));

      await expect(guard.canActivate(ctx(request()))).rejects.toBeInstanceOf(
        ServiceUnavailableException,
      );
    });
  });
});
