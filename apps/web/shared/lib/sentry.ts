/**
 * Общие настройки Sentry для браузера и сервера Next.js. Подробности: docs/sentry.md.
 *
 * Sentry включается только если при сборке задан NEXT_PUBLIC_SENTRY_DSN. Без него
 * инициализация пропускается, приложение работает как раньше. Трейсы Sentry не собирает
 * (их ведёт OpenTelemetry → Grafana), только ошибки.
 */
import type { ErrorEvent, NodeOptions } from "@sentry/nextjs";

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
