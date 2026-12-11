import * as Sentry from '@sentry/node';

import { captureServerError, startSentry } from './sentry';

jest.mock('@sentry/node', () => ({
  init: jest.fn(),
  isEnabled: jest.fn(),
  captureException: jest.fn(),
  onUnhandledRejectionIntegration: jest.fn(() => ({ name: 'test' })),
}));

describe('sentry', () => {
  beforeEach(() => {
    jest.mocked(Sentry.init).mockClear();
    jest.mocked(Sentry.captureException).mockClear();
  });

  it('does not start without SENTRY_DSN', () => {
    expect(startSentry({})).toBe(false);
    expect(Sentry.init).not.toHaveBeenCalled();
  });

  it('starts without its own tracing when SENTRY_DSN is set', () => {
    expect(
      startSentry({ SENTRY_DSN: 'https://key@o1.ingest.de.sentry.io/2' }),
    ).toBe(true);
    expect(Sentry.init).toHaveBeenCalledWith(
      expect.objectContaining({
        enableOpenTelemetrySetup: false,
        tracePropagationTargets: [],
      }),
    );
    expect(Sentry.init).toHaveBeenCalledWith(
      expect.not.objectContaining({ tracesSampleRate: expect.anything() }),
    );
  });

  it('does nothing while Sentry is off', () => {
    jest.mocked(Sentry.isEnabled).mockReturnValue(false);
    captureServerError(new Error('x'));
    expect(Sentry.captureException).not.toHaveBeenCalled();
  });

  it('sends errors as is and replaces thrown objects', () => {
    jest.mocked(Sentry.isEnabled).mockReturnValue(true);
    const error = new Error('db is down');

    captureServerError(error);
    captureServerError({ email: 'a@b.c' });

    expect(Sentry.captureException).toHaveBeenNthCalledWith(1, error);
    const replaced = jest.mocked(Sentry.captureException).mock.calls[1][0];
    expect(replaced).toBeInstanceOf(Error);
    expect(JSON.stringify(replaced)).not.toContain('a@b.c');
    expect((replaced as Error).message).toBe('Non-Error exception thrown');
  });
});
