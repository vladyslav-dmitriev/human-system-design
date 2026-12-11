/**
 * Grafana Faro (RUM): Web Vitals, сессии, просмотры страниц, тайминги загрузки и трейсы fetch из браузера.
 * Подробности: docs/observability.md.
 *
 * Включается только если при сборке задан NEXT_PUBLIC_FARO_URL (адрес коллектора Frontend Observability
 * в Grafana Cloud, публичный). Без него модуль даже не загружается (см. instrumentation-client.ts).
 *
 * Ошибки JS и консоль Faro не собирает: ошибки уже идут в Sentry (docs/sentry.md).
 * Запросы к API получают traceparent, поэтому трейс начинается в браузере и продолжается в Traefik, web и api.
 */
import {
  initializeFaro,
  PerformanceInstrumentation,
  SessionInstrumentation,
  ViewInstrumentation,
  WebVitalsInstrumentation,
  type TransportItem,
} from "@grafana/faro-web-sdk";
import { TracingInstrumentation } from "@grafana/faro-web-tracing";

import { stripUrlSecrets } from "./sentry";

export const FARO_URL = process.env.NEXT_PUBLIC_FARO_URL;

const FARO_APP_NAME = "hsd-web";

const escapeRegExp = (value: string) =>
  value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** Origin API для браузера: только туда (и на свой origin) уходит traceparent */
export const apiOriginPattern = (
  apiClientUrl: string | undefined,
): RegExp | undefined => {
  if (!apiClientUrl) return undefined;
  try {
    return new RegExp(`^${escapeRegExp(new URL(apiClientUrl).origin)}(/|$)`);
  } catch {
    return undefined;
  }
};

const URL_WITH_SECRETS = /^(https?:)?\/\/[^\s]*[?#]|^\/[^\s]*[?#]/;

/** Убирает query и hash из всех URL в записи: в них бывают токены (подтверждение почты, сброс пароля) */
export const scrubUrls = <T>(value: T): T => {
  if (typeof value === "string") {
    return (URL_WITH_SECRETS.test(value) ? stripUrlSecrets(value) : value) as T;
  }
  if (Array.isArray(value)) {
    return value.map((item: unknown) => scrubUrls(item)) as T;
  }
  if (value && typeof value === "object") {
    return Object.fromEntries(
      Object.entries(value).map(([key, item]) => [key, scrubUrls(item)]),
    ) as T;
  }
  return value;
};

export const beforeSend = (item: TransportItem): TransportItem =>
  scrubUrls(item);

export function initFaro(): void {
  if (!FARO_URL) return;

  const apiOrigin = apiOriginPattern(process.env.NEXT_PUBLIC_API_CLIENT_URL);

  initializeFaro({
    url: FARO_URL,
    app: {
      name: FARO_APP_NAME,
      environment: process.env.NODE_ENV,
    },
    // Сессия только в sessionStorage вкладки, без cookie и без хранения между визитами
    sessionTracking: { enabled: true, persistent: false },
    beforeSend,
    instrumentations: [
      new WebVitalsInstrumentation(),
      new SessionInstrumentation(),
      new ViewInstrumentation(),
      new PerformanceInstrumentation(),
      new TracingInstrumentation({
        instrumentationOptions: {
          propagateTraceHeaderCorsUrls: apiOrigin ? [apiOrigin] : [],
        },
      }),
    ],
  });
}
