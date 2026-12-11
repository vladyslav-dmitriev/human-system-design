import type { ErrorEvent } from '@sentry/node';

import {
  grafanaTraceLinks,
  linkOtelTrace,
  scrubEvent,
  stripUrlSecrets,
} from './sentry.event';

const TRACE_ID = '0af7651916cd43dd8448eb211c80319c';
const SPAN_ID = 'b7ad6b7169203331';
const GRAFANA_URL = 'https://example.grafana.net';

const event = (overrides: Partial<ErrorEvent> = {}): ErrorEvent => ({
  type: undefined,
  ...overrides,
});

const decodePane = (url: string) => {
  const panes = new URL(url).searchParams.get('panes');

  return JSON.parse(panes ?? '{}').a;
};

describe('stripUrlSecrets', () => {
  it('cuts query and hash', () => {
    expect(stripUrlSecrets('/auth/verify?token=abc#x')).toBe('/auth/verify');
    expect(stripUrlSecrets('/users/me')).toBe('/users/me');
    expect(stripUrlSecrets(42)).toBe(42);
  });
});

describe('scrubEvent', () => {
  it('keeps only user id and drops request secrets', () => {
    const result = scrubEvent(
      event({
        user: { id: 'u1', email: 'a@b.c', ip_address: '1.2.3.4' },
        request: {
          url: 'https://api.example.com/auth?code=123',
          method: 'POST',
          cookies: { session: 's' },
          headers: { authorization: 'Bearer t' },
          data: { password: 'p' },
          query_string: 'code=123',
        },
        breadcrumbs: [
          { data: { url: 'https://s3.example.com/f?X-Amz-Signature=x' } },
        ],
        extra: { email: 'a@b.c' },
      }),
    );

    expect(result.extra).toBeUndefined();

    expect(result.user).toEqual({ id: 'u1' });
    expect(result.request).toEqual({
      url: 'https://api.example.com/auth',
      method: 'POST',
    });
    expect(result.breadcrumbs?.[0].data?.url).toBe('https://s3.example.com/f');
  });

  it('removes a user without id', () => {
    expect(scrubEvent(event({ user: { email: 'a@b.c' } })).user).toBe(
      undefined,
    );
  });
});

describe('grafanaTraceLinks', () => {
  it('opens the trace in Tempo and its logs in Loki around the error time', () => {
    const links = grafanaTraceLinks(`${GRAFANA_URL}/`, TRACE_ID, 1_000_000_000);

    expect(links.trace.startsWith(`${GRAFANA_URL}/explore?`)).toBe(true);

    const tracePane = decodePane(links.trace);

    expect(tracePane.datasource).toBe('hsd-traces');
    expect(tracePane.queries[0].query).toBe(TRACE_ID);
    expect(tracePane.range).toEqual({
      from: String(1_000_000_000 - 3_600_000),
      to: String(1_000_000_000 + 3_600_000),
    });

    const logsPane = decodePane(links.logs);

    expect(logsPane.datasource).toBe('hsd-logs');
    expect(logsPane.queries[0].expr).toBe(`{namespace="app"} |= "${TRACE_ID}"`);
  });
});

describe('linkOtelTrace', () => {
  it('uses the OpenTelemetry trace as the event trace and adds Grafana links', () => {
    const result = linkOtelTrace(
      event({
        timestamp: 1_000_000,
        tags: { a: 'b' },
        contexts: {
          trace: { trace_id: 'f'.repeat(32), span_id: 'e'.repeat(16) },
        },
      }),
      { traceId: TRACE_ID, spanId: SPAN_ID },
      GRAFANA_URL,
    );

    expect(result.tags).toEqual({ a: 'b', trace_id: TRACE_ID });
    expect(result.contexts?.trace).toEqual({
      trace_id: TRACE_ID,
      span_id: SPAN_ID,
    });

    const links = result.contexts?.grafana as { trace: string; logs: string };

    expect(decodePane(links.trace).queries[0].query).toBe(TRACE_ID);
    expect(decodePane(links.trace).range.from).toBe(
      String(1_000_000_000 - 3_600_000),
    );
  });

  it('links the trace without Grafana links when GRAFANA_URL is empty', () => {
    const result = linkOtelTrace(
      event(),
      { traceId: TRACE_ID, spanId: SPAN_ID },
      ' ',
    );

    expect(result.tags?.trace_id).toBe(TRACE_ID);
    expect(result.contexts?.grafana).toBeUndefined();
  });

  it('leaves the event alone without a valid span', () => {
    const original = event({ tags: { a: 'b' } });

    expect(linkOtelTrace(original, undefined, GRAFANA_URL)).toEqual({
      type: undefined,
      tags: { a: 'b' },
    });
    expect(
      linkOtelTrace(
        event(),
        { traceId: '0'.repeat(32), spanId: SPAN_ID },
        GRAFANA_URL,
      ).tags,
    ).toBeUndefined();
    expect(
      linkOtelTrace(event(), { traceId: 'xyz', spanId: SPAN_ID }, GRAFANA_URL)
        .tags,
    ).toBeUndefined();
  });
});
