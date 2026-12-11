/**
 * Grafana Faro (RUM) для Web Vitals реальных пользователей: LCP, INP, CLS, FCP, TTFB по страницам.
 * Подробности: docs/observability.md.
 *
 * Включается только если при сборке задан NEXT_PUBLIC_FARO_URL (адрес коллектора Frontend Observability
 * в Grafana Cloud, публичный). Без него модуль даже не загружается (см. instrumentation-client.ts).
 *
 * Собираем только Web Vitals и сессию (по ней Frontend Observability группирует замеры).
 * Ошибки JS и консоль не собираем (это Sentry), трейсы из браузера тоже: трейс запроса начинается в Traefik.
 */
import {
  initializeFaro,
  SessionInstrumentation,
  WebVitalsInstrumentation,
  type TransportItem,
} from "@grafana/faro-web-sdk";

import { stripUrlSecrets } from "./sentry";

export const FARO_URL = process.env.NEXT_PUBLIC_FARO_URL;

const FARO_APP_NAME = "hsd-web";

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
    ],
  });
}
