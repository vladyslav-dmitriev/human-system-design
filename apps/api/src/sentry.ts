/**
 * Sentry для API: ошибки 5xx из AllExceptionsFilter и падения процесса. Подробности: docs/sentry.md.
 *
 * Импортируется в main.ts сразу после ./tracing. Включается только при заданном SENTRY_DSN.
 * Трейсы и производительность остаются за OpenTelemetry (tracing.ts) → Grafana:
 *   - свой tracer provider Sentry не ставит (enableOpenTelemetrySetup: false, так и по умолчанию в @sentry/node 11);
 *   - tracesSampleRate не задан, спаны Sentry не собирает;
 *   - заголовки sentry-trace/baggage в исходящие запросы не добавляются (tracePropagationTargets: []);
 *   - trace_id события берётся из активного спана OpenTelemetry (linkOtelTrace), по нему событие
 *     ищется в Sentry, а из события открываются трейс и логи в Grafana.
 */
import { trace } from '@opentelemetry/api';
import * as Sentry from '@sentry/node';

import { isSentryEnabled } from './config/app.config';
import {
  linkOtelTrace,
  scrubEvent,
  SENTRY_DATA_COLLECTION,
} from './sentry.event';

const writeError = (message: string, error: unknown) => {
  process.stderr.write(
    `${JSON.stringify({
      level: 50,
      time: Date.now(),
      context: 'Sentry',
      msg: `${message} ${error instanceof Error ? error.message : JSON.stringify(error)}`,
    })}\n`,
  );
};

export const startSentry = (env: NodeJS.ProcessEnv = process.env): boolean => {
  if (!isSentryEnabled(env)) {
    return false;
  }

  try {
    Sentry.init({
      dsn: env.SENTRY_DSN.trim(),
      environment: env.SENTRY_ENVIRONMENT?.trim() || undefined,
      release: env.SENTRY_RELEASE?.trim() || undefined,
      dataCollection: SENTRY_DATA_COLLECTION,
      enableOpenTelemetrySetup: false,
      // Перехват загрузки модулей (Express и т.п.) нужен только для спанов Sentry, а их ведёт OpenTelemetry
      enableRuntimeChannelInjection: false,
      tracePropagationTargets: [],
      integrations: [
        // По умолчанию Sentry ловит unhandledRejection и не даёт процессу упасть. Оставляем поведение Node:
        // событие уходит в Sentry, процесс завершается, Kubernetes его перезапускает.
        Sentry.onUnhandledRejectionIntegration({ mode: 'strict' }),
      ],
      beforeSend: (event) =>
        linkOtelTrace(
          scrubEvent(event),
          trace.getActiveSpan()?.spanContext(),
          env.GRAFANA_URL,
        ),
    });

    return true;
  } catch (error) {
    writeError('Sentry initialization failed, Sentry is off', error);

    return false;
  }
};

/**
 * Отправляет серверную ошибку (5xx) в Sentry. Без SENTRY_DSN ничего не делает.
 * Вызывается в контексте запроса, поэтому событие получает trace_id его трейса.
 */
export const captureServerError = (exception: unknown): void => {
  if (!Sentry.isEnabled()) {
    return;
  }

  // Брошенный объект, а не Error, SDK сериализовал бы целиком. Его полный вид остаётся в логе Loki.
  Sentry.captureException(
    exception instanceof Error
      ? exception
      : new Error('Non-Error exception thrown'),
  );
};

startSentry();
