/**
 * Sentry в браузере: необработанные ошибки, ошибки из error boundary и запись сессии (Replay) при ошибке.
 * Без NEXT_PUBLIC_SENTRY_DSN ничего не делает. Подробности: docs/sentry.md.
 *
 * tunnel: true: события уходят не в *.ingest.de.sentry.io, а на свой сервер по пути из хэша DSN
 * (вида /k3x9q2a), сервер Next пересылает их в Sentry (serveTunnelIntegration в sentry.server.config.ts).
 * Так их не режут блокировщики рекламы.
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
  SENTRY_REPLAY_OPTIONS,
  SENTRY_REPLAY_SAMPLE_RATES,
  scrubEvent,
  scrubReplayIntegration,
} from "@/shared/lib/sentry";

// CSP без 'unsafe-eval': Zod 4 при первой проверке пробует `Function("")` для JIT, ловит отказ
// и работает без JIT, но браузер всё равно шлёт отчёт о нарушении script-src. jitless убирает пробу.
zodConfig({ jitless: true });

if (SENTRY_DSN) {
  Sentry.init({
    dsn: SENTRY_DSN,
    environment: process.env.NEXT_PUBLIC_SENTRY_ENVIRONMENT || undefined,
    tunnel: true,
    dataCollection: SENTRY_DATA_COLLECTION,
    ignoreErrors: SENTRY_IGNORE_ERRORS,
    denyUrls: SENTRY_DENY_URLS,
    beforeSend: scrubEvent,
    integrations: [
      Sentry.replayIntegration(SENTRY_REPLAY_OPTIONS),
      scrubReplayIntegration(),
    ],
    ...SENTRY_REPLAY_SAMPLE_RATES,
  });
}

if (process.env.NEXT_PUBLIC_FARO_URL) {
  void import("@/shared/lib/faro")
    .then(({ initFaro }) => initFaro())
    .catch(() => {
      // RUM не должен ломать страницу
    });
}
