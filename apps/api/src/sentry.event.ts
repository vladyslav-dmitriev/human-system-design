/**
 * Чистые функции для событий Sentry в API: что SDK вправе собирать, чистка события и
 * связка с трейсом OpenTelemetry (ссылки в Grafana). Подробности: docs/sentry.md.
 *
 * Держать в синхроне с apps/web/shared/lib/sentry.ts: там те же политика данных, scrubEvent и linkOtelTrace.
 */
import type { ErrorEvent, NodeOptions } from '@sentry/node';

/**
 * В Sentry 11 по умолчанию собирается всё (cookie, заголовки, тело, query, данные пользователя).
 * В API через них проходят JWT, сессионные cookie и пароли, поэтому выключаем явно.
 */
export const SENTRY_DATA_COLLECTION: NonNullable<
  NodeOptions['dataCollection']
> = {
  userInfo: false,
  cookies: false,
  httpHeaders: false,
  httpBodies: [],
  urlQueryParams: false,
  databaseQueryData: false,
  queues: false,
  stackFrameVariables: false,
};

/** Источники данных Grafana со связкой «лог ↔ трейс» (infra/terraform/alerts/datasources.tf) */
const GRAFANA_TRACES_UID = 'hsd-traces';
const GRAFANA_LOGS_UID = 'hsd-logs';
/** Окно поиска вокруг времени ошибки: трейс и логи точно попадут в диапазон */
const GRAFANA_WINDOW_MS = 60 * 60 * 1000;

const INVALID_TRACE_ID = /^0+$/;
const TRACE_ID = /^[0-9a-f]{32}$/;
const SPAN_ID = /^[0-9a-f]{16}$/;

export type OtelSpanContext = { traceId: string; spanId: string };

/** Убирает query и hash: в них бывают токены (подтверждение почты, подписи S3) */
export const stripUrlSecrets = (value: unknown): unknown => {
  if (typeof value !== 'string') return value;

  const cut = value.search(/[?#]/);

  return cut === -1 ? value : value.slice(0, cut);
};

/**
 * Чистит событие перед отправкой: никаких cookie, заголовков, тела запроса,
 * данных пользователя и query-строк. Остаются тип ошибки, стек, метод, путь и окружение.
 */
export const scrubEvent = (event: ErrorEvent): ErrorEvent => {
  if (event.user) {
    event.user = event.user.id ? { id: event.user.id } : undefined;
  }

  // Поля брошенного объекта (не Error) SDK кладёт в extra: там могут быть данные запроса
  delete event.extra;

  if (event.request) {
    delete event.request.cookies;
    delete event.request.headers;
    delete event.request.data;
    delete event.request.query_string;
    event.request.url = stripUrlSecrets(event.request.url) as
      | string
      | undefined;
  }

  for (const breadcrumb of event.breadcrumbs ?? []) {
    const data = breadcrumb.data;

    if (!data) continue;

    for (const key of ['url', 'from', 'to']) {
      if (key in data) data[key] = stripUrlSecrets(data[key]);
    }
  }

  return event;
};

const exploreUrl = (grafanaUrl: string, pane: Record<string, unknown>) =>
  `${grafanaUrl.replace(/\/+$/, '')}/explore?schemaVersion=1&orgId=1&panes=${encodeURIComponent(
    JSON.stringify({ a: pane }),
  )}`;

/** Ссылки Grafana Explore на трейс в Tempo и логи этого трейса в Loki */
export const grafanaTraceLinks = (
  grafanaUrl: string,
  traceId: string,
  timestampMs: number,
): { trace: string; logs: string } => {
  const range = {
    from: String(timestampMs - GRAFANA_WINDOW_MS),
    to: String(timestampMs + GRAFANA_WINDOW_MS),
  };

  return {
    trace: exploreUrl(grafanaUrl, {
      datasource: GRAFANA_TRACES_UID,
      queries: [
        {
          refId: 'A',
          datasource: { type: 'tempo', uid: GRAFANA_TRACES_UID },
          queryType: 'traceql',
          query: traceId,
        },
      ],
      range,
    }),
    logs: exploreUrl(grafanaUrl, {
      datasource: GRAFANA_LOGS_UID,
      queries: [
        {
          refId: 'A',
          datasource: { type: 'loki', uid: GRAFANA_LOGS_UID },
          expr: `{namespace="app"} |= "${traceId}"`,
          queryType: 'range',
        },
      ],
      range,
    }),
  };
};

const isValidSpanContext = (
  spanContext: OtelSpanContext | undefined,
): spanContext is OtelSpanContext =>
  Boolean(
    spanContext &&
    TRACE_ID.test(spanContext.traceId) &&
    !INVALID_TRACE_ID.test(spanContext.traceId) &&
    SPAN_ID.test(spanContext.spanId),
  );

/**
 * Связывает событие с трейсом OpenTelemetry: trace_id трейса из Grafana становится trace_id события
 * (тег `trace_id` и контекст `trace`), а при заданном GRAFANA_URL в событии появляется контекст `grafana`
 * со ссылками на трейс и логи. Без активного спана событие не меняется.
 */
export const linkOtelTrace = <T extends ErrorEvent>(
  event: T,
  spanContext: OtelSpanContext | undefined,
  grafanaUrl?: string,
): T => {
  if (!isValidSpanContext(spanContext)) return event;

  const { traceId, spanId } = spanContext;

  event.tags = { ...event.tags, trace_id: traceId };
  event.contexts = {
    ...event.contexts,
    trace: { ...event.contexts?.trace, trace_id: traceId, span_id: spanId },
  };

  const baseUrl = grafanaUrl?.trim();

  if (baseUrl) {
    const timestampMs = event.timestamp ? event.timestamp * 1000 : Date.now();

    event.contexts.grafana = grafanaTraceLinks(baseUrl, traceId, timestampMs);
  }

  return event;
};
