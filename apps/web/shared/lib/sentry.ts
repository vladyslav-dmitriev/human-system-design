/**
 * Общие настройки Sentry для браузера и сервера Next.js. Подробности: docs/sentry.md.
 *
 * Sentry включается только если при сборке задан NEXT_PUBLIC_SENTRY_DSN. Без него
 * инициализация пропускается, приложение работает как раньше. Трейсы Sentry не собирает
 * (их ведёт OpenTelemetry → Grafana): только ошибки и записи сессий (Replay) при ошибке.
 *
 * Держать в синхроне с apps/api/src/sentry.event.ts: там те же политика данных, scrubEvent и linkOtelTrace.
 */
import type {
  BrowserOptions,
  ErrorEvent,
  Event,
  NodeOptions,
  replayIntegration,
} from "@sentry/nextjs";

/**
 * Что SDK вправе собирать. В Sentry 11 по умолчанию включено всё (cookie, заголовки, query,
 * данные пользователя), поэтому выключаем явно: на сервере проходят сессионные cookie и токены.
 */
export const SENTRY_DATA_COLLECTION: NonNullable<
  NodeOptions["dataCollection"]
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

export const SENTRY_DSN = process.env.NEXT_PUBLIC_SENTRY_DSN;

/** Шум, который не стоит группировать в проблемы */
export const SENTRY_IGNORE_ERRORS = [
  "ResizeObserver loop limit exceeded",
  "ResizeObserver loop completed with undelivered notifications.",
];

/** Расширения браузера не наш код */
export const SENTRY_DENY_URLS = [
  /^chrome-extension:\/\//i,
  /^moz-extension:\/\//i,
  /^safari-(web-)?extension:\/\//i,
];

/** Убирает query и hash: в них бывают токены (подтверждение почты, сброс пароля) */
export function stripUrlSecrets(value: unknown): unknown {
  if (typeof value !== "string") return value;

  const cut = value.search(/[?#]/);

  return cut === -1 ? value : value.slice(0, cut);
}

/**
 * Чистит событие перед отправкой: никаких cookie, заголовков, тела запроса,
 * данных пользователя и query-строк. Остаются тип ошибки, стек, путь и окружение.
 */
export function scrubEvent(event: ErrorEvent): ErrorEvent {
  if (event.user) {
    event.user = event.user.id ? { id: event.user.id } : undefined;
  }

  // Поля брошенного объекта (не Error) SDK кладёт в extra: там могут быть данные пользователя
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

    for (const key of ["url", "from", "to"]) {
      if (key in data) data[key] = stripUrlSecrets(data[key]);
    }
  }

  return event;
}

/**
 * Session Replay только при ошибке: SDK держит в памяти последние ~60 с и отправляет их, если случилась
 * ошибка. Обычные сессии не записываются. Квота бесплатного плана около 50 записей в месяц.
 */
export const SENTRY_REPLAY_SAMPLE_RATES = {
  replaysSessionSampleRate: 0,
  replaysOnErrorSampleRate: 1,
} satisfies Pick<
  BrowserOptions,
  "replaysSessionSampleRate" | "replaysOnErrorSampleRate"
>;

type Integration = Extract<
  NonNullable<BrowserOptions["integrations"]>,
  unknown[]
>[number];
type ReplayOptions = NonNullable<Parameters<typeof replayIntegration>[0]>;
type RecordingEvent = Parameters<
  NonNullable<ReplayOptions["beforeAddRecordingEvent"]>
>[0];

/**
 * Убирает query из адресов в служебных событиях записи: навигация, сетевые запросы, хлебные крошки.
 * Снимки DOM SDK менять не даёт, поэтому весь текст и поля ввода в них маскируются (SENTRY_REPLAY_OPTIONS).
 */
export function scrubRecordingEvent(event: RecordingEvent): RecordingEvent {
  const data = event.data as {
    tag?: string;
    payload?: { description?: unknown; data?: Record<string, unknown> };
  };
  const payload = data?.payload;

  if (!payload) return event;

  if (data.tag === "performanceSpan" && "description" in payload) {
    payload.description = stripUrlSecrets(payload.description);
  }

  if (payload.data) {
    // previous: адрес предыдущей страницы у навигации (navigation.push)
    for (const key of ["url", "from", "to", "previous"]) {
      if (key in payload.data)
        payload.data[key] = stripUrlSecrets(payload.data[key]);
    }
  }

  return event;
}

/**
 * Настройки записи сессий: маскируется весь текст и все поля ввода, медиа не пишутся,
 * тела и заголовки запросов не пишутся (networkDetailAllowUrls пуст). Формы Stripe живут в чужих
 * iframe и в запись не попадают.
 */
export const SENTRY_REPLAY_OPTIONS = {
  maskAllText: true,
  maskAllInputs: true,
  blockAllMedia: true,
  networkDetailAllowUrls: [],
  beforeAddRecordingEvent: scrubRecordingEvent,
} satisfies ReplayOptions;

/** Убирает query из списка страниц записи: событие replay не проходит через beforeSend */
export function scrubReplayEvent(event: Event): Event {
  const replayEvent = event as Event & { urls?: unknown };

  if (event.type === "replay_event" && Array.isArray(replayEvent.urls)) {
    replayEvent.urls = replayEvent.urls.map(stripUrlSecrets);
  }

  return event;
}

export const scrubReplayIntegration = (): Integration => ({
  name: "ScrubReplayUrls",
  processEvent: scrubReplayEvent,
});

/** Источники данных Grafana со связкой «лог ↔ трейс» (infra/terraform/alerts/datasources.tf) */
const GRAFANA_TRACES_UID = "hsd-traces";
const GRAFANA_LOGS_UID = "hsd-logs";
/** Окно поиска вокруг времени ошибки: трейс и логи точно попадут в диапазон */
const GRAFANA_WINDOW_MS = 60 * 60 * 1000;

const TRACE_ID = /^(?!0+$)[0-9a-f]{32}$/;
const SPAN_ID = /^[0-9a-f]{16}$/;

export type OtelSpanContext = { traceId: string; spanId: string };

function exploreUrl(grafanaUrl: string, pane: Record<string, unknown>) {
  return `${grafanaUrl.replace(/\/+$/, "")}/explore?schemaVersion=1&orgId=1&panes=${encodeURIComponent(
    JSON.stringify({ a: pane }),
  )}`;
}

/** Ссылки Grafana Explore на трейс в Tempo и логи этого трейса в Loki */
export function grafanaTraceLinks(
  grafanaUrl: string,
  traceId: string,
  timestampMs: number,
): { trace: string; logs: string } {
  const range = {
    from: String(timestampMs - GRAFANA_WINDOW_MS),
    to: String(timestampMs + GRAFANA_WINDOW_MS),
  };

  return {
    trace: exploreUrl(grafanaUrl, {
      datasource: GRAFANA_TRACES_UID,
      queries: [
        {
          refId: "A",
          datasource: { type: "tempo", uid: GRAFANA_TRACES_UID },
          queryType: "traceql",
          query: traceId,
        },
      ],
      range,
    }),
    logs: exploreUrl(grafanaUrl, {
      datasource: GRAFANA_LOGS_UID,
      queries: [
        {
          refId: "A",
          datasource: { type: "loki", uid: GRAFANA_LOGS_UID },
          expr: `{namespace="app"} |= "${traceId}"`,
          queryType: "range",
        },
      ],
      range,
    }),
  };
}

/**
 * Связывает серверное событие с трейсом OpenTelemetry (@vercel/otel): trace_id трейса из Grafana
 * становится trace_id события (тег `trace_id` и контекст `trace`), а при заданном GRAFANA_URL в событии
 * появляется контекст `grafana` со ссылками на трейс и логи. Без активного спана событие не меняется.
 */
export function linkOtelTrace<T extends ErrorEvent>(
  event: T,
  spanContext: OtelSpanContext | undefined,
  grafanaUrl?: string,
): T {
  if (
    !spanContext ||
    !TRACE_ID.test(spanContext.traceId) ||
    !SPAN_ID.test(spanContext.spanId)
  ) {
    return event;
  }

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
}
