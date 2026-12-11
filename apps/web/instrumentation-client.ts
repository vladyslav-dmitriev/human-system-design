/**
 * Sentry в браузере: только необработанные ошибки и ошибки из error boundary.
 * Без NEXT_PUBLIC_SENTRY_DSN ничего не делает. Подробности: docs/sentry.md.
 *
 * Grafana Faro (Web Vitals реальных пользователей): только при NEXT_PUBLIC_FARO_URL,
 * модуль грузится отдельным чанком. Подробности: shared/lib/faro.ts, docs/observability.md.
 */
import * as Sentry from "@sentry/nextjs";
import { config as zodConfig } from "zod";
import {
  SENTRY_DATA_COLLECTION,
  SENTRY_DENY_URLS,
  SENTRY_DSN,
  SENTRY_IGNORE_ERRORS,
  scrubEvent,
} from "@/shared/lib/sentry";

// CSP без 'unsafe-eval': Zod 4 при первой проверке пробует `Function("")` для JIT, ловит отказ
// и работает без JIT, но браузер всё равно шлёт отчёт о нарушении script-src. jitless убирает пробу.
zodConfig({ jitless: true });

if (SENTRY_DSN) {
  Sentry.init({
    dsn: SENTRY_DSN,
    environment: process.env.NEXT_PUBLIC_SENTRY_ENVIRONMENT || undefined,
    dataCollection: SENTRY_DATA_COLLECTION,
    ignoreErrors: SENTRY_IGNORE_ERRORS,
    denyUrls: SENTRY_DENY_URLS,
    beforeSend: scrubEvent,
  });
}

if (process.env.NEXT_PUBLIC_FARO_URL) {
  void import("@/shared/lib/faro")
    .then(({ initFaro }) => initFaro())
    .catch(() => {
      // RUM не должен ломать страницу
    });
}
