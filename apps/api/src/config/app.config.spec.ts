import { IGNORED_TELEMETRY_PATH, isTracingEnabled } from './app.config';

describe('isTracingEnabled', () => {
  it('is off without OTEL_EXPORTER_OTLP_ENDPOINT', () => {
    expect(isTracingEnabled({})).toBe(false);
  });

  it('is off for an empty or blank endpoint', () => {
    expect(isTracingEnabled({ OTEL_EXPORTER_OTLP_ENDPOINT: '' })).toBe(false);
    expect(isTracingEnabled({ OTEL_EXPORTER_OTLP_ENDPOINT: '   ' })).toBe(
      false,
    );
  });

  it('is on when the endpoint is set', () => {
    expect(
      isTracingEnabled({ OTEL_EXPORTER_OTLP_ENDPOINT: 'http://alloy:4318' }),
    ).toBe(true);
  });

  it('is off when OTEL_SDK_DISABLED=true even with an endpoint', () => {
    expect(
      isTracingEnabled({
        OTEL_EXPORTER_OTLP_ENDPOINT: 'http://alloy:4318',
        OTEL_SDK_DISABLED: 'true',
      }),
    ).toBe(false);
  });

  it('stays on when OTEL_SDK_DISABLED=false', () => {
    expect(
      isTracingEnabled({
        OTEL_EXPORTER_OTLP_ENDPOINT: 'http://alloy:4318',
        OTEL_SDK_DISABLED: 'false',
      }),
    ).toBe(true);
  });
});

describe('IGNORED_TELEMETRY_PATH', () => {
  it.each(['/health', '/health/', '/health?x=1', '/metrics', '/metrics?a=b'])(
    'ignores %s',
    (url) => {
      expect(IGNORED_TELEMETRY_PATH.test(url)).toBe(true);
    },
  );

  it.each(['/api/health', '/healthy', '/metricsfoo', '/todos', '/'])(
    'does not ignore %s',
    (url) => {
      expect(IGNORED_TELEMETRY_PATH.test(url)).toBe(false);
    },
  );
});
