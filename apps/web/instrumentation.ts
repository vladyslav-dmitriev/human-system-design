/**
 * Трейсинг OpenTelemetry для Next.js (SSR). Подробности: docs/observability.md.
 *
 * Включается только в рантайме nodejs и только если задан OTEL_EXPORTER_OTLP_ENDPOINT
 * (и OTEL_SDK_DISABLED не равен "true"). Иначе register() ничего не делает.
 * Остальные OTEL_* (протокол, сэмплер, ресурсные атрибуты, заголовки) @vercel/otel
 * читает из окружения сам.
 */
export async function register(): Promise<void> {
  if (process.env.NEXT_RUNTIME !== "nodejs") return;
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
