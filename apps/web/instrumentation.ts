/**
 * Трейсинг OpenTelemetry для Next.js (SSR). Подробности: docs/observability.md.
 *
 * Включается только в рантайме nodejs и только если задан OTEL_EXPORTER_OTLP_ENDPOINT
 * (и OTEL_SDK_DISABLED не равен "true"). Иначе register() ничего не делает.
 * Остальные OTEL_* (протокол, сэмплер, ресурсные атрибуты, заголовки) @vercel/otel
 * читает из окружения сам.
 *
 * Здесь же включаются JSON-логи (LOG_FORMAT=json, shared/lib/json-console.ts) и Sentry
 * для ошибок сервера (docs/sentry.md).
 */
import * as Sentry from "@sentry/nextjs";

/** Ошибки серверных компонентов, route handlers и server actions уходят в Sentry (docs/sentry.md) */
export const onRequestError = Sentry.captureRequestError;

export async function register(): Promise<void> {
  if (process.env.NEXT_RUNTIME !== "nodejs") return;

  // JSON-логи с trace_id (LOG_FORMAT=json на проде). До Sentry: его интеграция console оборачивает уже наши методы
  if (process.env.LOG_FORMAT?.trim().toLowerCase() === "json") {
    const { installJsonConsole } = await import("./shared/lib/json-console");
    installJsonConsole();
  }

  // Sentry ловит только ошибки и не трогает OpenTelemetry (см. sentry.server.config.ts).
  // Включается DSN, заданным при сборке: без него конфиг даже не загружается.
  if (process.env.NEXT_PUBLIC_SENTRY_DSN) {
    await import("./sentry.server.config");
  }

  if (!process.env.OTEL_EXPORTER_OTLP_ENDPOINT) return;
  if (process.env.OTEL_SDK_DISABLED === "true") return;

  // Динамический импорт: вне nodejs и без endpoint SDK даже не загружается
  const { registerOTel } = await import("@vercel/otel");

  // Адрес API, к которому SSR ходит напрямую (см. apps/web/api.ts): туда уходит traceparent
  const apiServerUrl = process.env.NEXT_PUBLIC_API_SERVER_URL;

  registerOTel({
    serviceName: process.env.OTEL_SERVICE_NAME || "hsd-web",
    instrumentationConfig: {
      fetch: {
        propagateContextUrls: apiServerUrl ? [apiServerUrl] : [],
      },
    },
  });
}
