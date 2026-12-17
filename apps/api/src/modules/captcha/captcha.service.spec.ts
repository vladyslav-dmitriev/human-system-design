import { Logger } from '@nestjs/common';

import { CaptchaService } from './captcha.service';

describe('CaptchaService', () => {
  const config = (values: Record<string, string | undefined>) =>
    ({ get: jest.fn((key: string) => values[key]) }) as never;

  const BASE = {
    GOOGLE_CAPTCHA_SECRET_KEY: 's3cret',
    CLIENT_URL: 'https://app.example.com',
  };

  const fetchMock = jest.fn();
  let warn: jest.SpyInstance;

  beforeEach(() => {
    fetchMock.mockReset();
    global.fetch = fetchMock as never;
    jest.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
    warn = jest
      .spyOn(Logger.prototype, 'warn')
      .mockImplementation(() => undefined);
  });

  const respond = (body: unknown) =>
    fetchMock.mockResolvedValue({ json: () => Promise.resolve(body) });

  /** Ответ Google, который проходит все проверки для action "login" */
  const ok = (overrides: Record<string, unknown> = {}) => ({
    success: true,
    score: 0.9,
    action: 'login',
    hostname: 'app.example.com',
    ...overrides,
  });

  it('throws on construction when the secret is missing', () => {
    expect(
      () =>
        new CaptchaService(
          config({ ...BASE, GOOGLE_CAPTCHA_SECRET_KEY: undefined }),
        ),
    ).toThrow('GOOGLE_CAPTCHA_SECRET_KEY is not defined');
  });

  it('GOOGLE_CAPTCHA_VERIFY_URL replaces the endpoint (CI stub)', async () => {
    respond(ok());
    const service = new CaptchaService(
      config({
        ...BASE,
        GOOGLE_CAPTCHA_VERIFY_URL: 'http://127.0.0.1:9999/siteverify',
      }),
    );

    await expect(service.verify('tok', { action: 'login' })).resolves.toBe(
      true,
    );
    expect(fetchMock.mock.calls[0][0]).toBe('http://127.0.0.1:9999/siteverify');
  });

  it('posts secret, token and ip to the reCAPTCHA endpoint', async () => {
    respond(ok());
    const service = new CaptchaService(config(BASE));

    await expect(
      service.verify('tok', { action: 'login', remoteIp: '1.2.3.4' }),
    ).resolves.toBe(true);

    const [url, init] = fetchMock.mock.calls[0];
    const body = new URLSearchParams(init.body);

    expect(url).toBe('https://www.google.com/recaptcha/api/siteverify');
    expect(init.method).toBe('POST');
    expect(body.get('secret')).toBe('s3cret');
    expect(body.get('response')).toBe('tok');
    expect(body.get('remoteip')).toBe('1.2.3.4');
  });

  it.each([
    [ok({ score: 0.5 }), true],
    [ok({ score: 0.49 }), false],
    [ok({ score: 0 }), false],
    [ok({ score: undefined }), false],
    [ok({ success: false }), false],
    [{ success: false }, false],
  ])(
    'treats %j as valid=%s (default threshold 0.5)',
    async (payload, expected) => {
      respond(payload);
      const service = new CaptchaService(config(BASE));

      await expect(service.verify('tok', { action: 'login' })).resolves.toBe(
        expected,
      );
    },
  );

  it('rejects a token issued for another action', async () => {
    respond(ok({ action: 'register' }));
    const service = new CaptchaService(config(BASE));

    await expect(service.verify('tok', { action: 'login' })).resolves.toBe(
      false,
    );
    expect(warn).toHaveBeenCalledWith(
      expect.stringContaining('action mismatch'),
    );
  });

  it('rejects a token without an action', async () => {
    respond(ok({ action: undefined }));
    const service = new CaptchaService(config(BASE));

    await expect(service.verify('tok', { action: 'login' })).resolves.toBe(
      false,
    );
  });

  describe('hostname', () => {
    it('accepts the CLIENT_URL host by default, case-insensitively', async () => {
      respond(ok({ hostname: 'APP.example.com' }));
      const service = new CaptchaService(config(BASE));

      await expect(service.verify('tok', { action: 'login' })).resolves.toBe(
        true,
      );
    });

    it('rejects a token from another site', async () => {
      respond(ok({ hostname: 'evil.example.net' }));
      const service = new CaptchaService(config(BASE));

      await expect(service.verify('tok', { action: 'login' })).resolves.toBe(
        false,
      );
      expect(warn).toHaveBeenCalledWith(
        expect.stringContaining('hostname not allowed'),
      );
    });

    it('uses CAPTCHA_ALLOWED_HOSTNAMES instead of CLIENT_URL when set', async () => {
      const service = new CaptchaService(
        config({
          ...BASE,
          CAPTCHA_ALLOWED_HOSTNAMES: ' myapp.local , localhost ',
        }),
      );

      respond(ok({ hostname: 'localhost' }));
      await expect(service.verify('tok', { action: 'login' })).resolves.toBe(
        true,
      );

      respond(ok({ hostname: 'app.example.com' }));
      await expect(service.verify('tok', { action: 'login' })).resolves.toBe(
        false,
      );
    });

    it('skips the check outside production when no hostname is configured', async () => {
      respond(ok({ hostname: 'anything.test' }));
      const service = new CaptchaService(
        config({ GOOGLE_CAPTCHA_SECRET_KEY: 'k', NODE_ENV: 'development' }),
      );

      await expect(service.verify('tok', { action: 'login' })).resolves.toBe(
        true,
      );
    });

    it('refuses to start in production without any hostname', () => {
      expect(
        () =>
          new CaptchaService(
            config({ GOOGLE_CAPTCHA_SECRET_KEY: 'k', NODE_ENV: 'production' }),
          ),
      ).toThrow('CAPTCHA_ALLOWED_HOSTNAMES or CLIENT_URL');
    });
  });

  it('reads the score threshold from CAPTCHA_MIN_SCORE', async () => {
    const service = new CaptchaService(
      config({ ...BASE, CAPTCHA_MIN_SCORE: '0.7' }),
    );

    respond(ok({ score: 0.69 }));
    await expect(service.verify('tok', { action: 'login' })).resolves.toBe(
      false,
    );

    respond(ok({ score: 0.7 }));
    await expect(service.verify('tok', { action: 'login' })).resolves.toBe(
      true,
    );
  });

  it('does not log the token', async () => {
    respond(ok({ action: 'register' }));
    const service = new CaptchaService(config(BASE));

    await service.verify('secret-token-value', { action: 'login' });

    expect(warn.mock.calls.flat().join(' ')).not.toContain(
      'secret-token-value',
    );
  });

  it('fails closed when the network call fails', async () => {
    fetchMock.mockRejectedValue(new Error('ECONNRESET'));
    const service = new CaptchaService(config(BASE));

    await expect(service.verify('tok', { action: 'login' })).resolves.toBe(
      false,
    );
  });

  it('fails closed when Google returns a non-JSON body', async () => {
    fetchMock.mockResolvedValue({
      json: () => Promise.reject(new SyntaxError('bad json')),
    });
    const service = new CaptchaService(config(BASE));

    await expect(service.verify('tok', { action: 'login' })).resolves.toBe(
      false,
    );
  });
});
