/**
 * Sentry на сервере Next.js (SSR, route handlers). Подключается из instrumentation.ts.
 *
 * enableOpenTelemetrySetup: false (в Next.js по умолчанию true): трейсинг ведёт @vercel/otel (instrumentation.ts) и отправляет
 * в Grafana. Sentry не должен ставить второй TracerProvider, иначе трейсы сломаются.
 * Поэтому Sentry на сервере только ловит ошибки.
 */
import * as Sentry from "@sentry/nextjs";
import {
  SENTRY_DATA_COLLECTION,
  SENTRY_DENY_URLS,
  SENTRY_DSN,
  SENTRY_IGNORE_ERRORS,
  scrubEvent,
} from "@/shared/lib/sentry";

if (SENTRY_DSN) {
  Sentry.init({
    dsn: SENTRY_DSN,
    environment: process.env.NEXT_PUBLIC_SENTRY_ENVIRONMENT || undefined,
    dataCollection: SENTRY_DATA_COLLECTION,
    enableOpenTelemetrySetup: false,
    ignoreErrors: SENTRY_IGNORE_ERRORS,
    denyUrls: SENTRY_DENY_URLS,
    beforeSend: scrubEvent,
  });
}
