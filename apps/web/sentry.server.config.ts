/**
 * Sentry на сервере Next.js (SSR, route handlers). Подключается из instrumentation.ts.
 *
 * enableOpenTelemetrySetup: false (в Next.js по умолчанию true): трейсинг ведёт @vercel/otel (instrumentation.ts) и отправляет
 * в Grafana. Sentry не должен ставить второй TracerProvider, иначе трейсы сломаются.
 * Поэтому Sentry на сервере только ловит ошибки, а trace_id события берёт из активного спана OpenTelemetry
 * (linkOtelTrace): по нему событие ищется в Sentry, из события открываются трейс и логи в Grafana (GRAFANA_URL).
 *
 * serveTunnelIntegration: сервер принимает события браузера (tunnel: true в instrumentation-client.ts) и пересылает
 * их в Sentry. Принимаются только конверты для своего DSN, заголовки запроса (cookie) не пересылаются.
 */
import { trace } from "@opentelemetry/api";
import * as Sentry from "@sentry/nextjs";
import {
  SENTRY_DATA_COLLECTION,
  SENTRY_DENY_URLS,
  SENTRY_DSN,
  SENTRY_IGNORE_ERRORS,
  linkOtelTrace,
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
    integrations: [Sentry.serveTunnelIntegration()],
    beforeSend: (event) =>
      linkOtelTrace(
        scrubEvent(event),
        trace.getActiveSpan()?.spanContext(),
        process.env.GRAFANA_URL,
      ),
  });
}
