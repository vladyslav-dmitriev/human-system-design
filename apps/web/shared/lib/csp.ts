/**
 * Content-Security-Policy страниц web. Задаётся в proxy.ts на каждый запрос, потому что
 * script-src содержит одноразовый nonce: Next ставит его на свои inline-скрипты гидрации,
 * а 'strict-dynamic' разрешает скрипты, которые подгружают уже доверенные (Stripe.js,
 * reCAPTCHA, чанки Next). 'unsafe-inline' для скриптов больше не нужен.
 *
 * Хосты в script-src и 'self' читают только браузеры без поддержки 'strict-dynamic' (CSP2),
 * современные их игнорируют. Traefik и nginx свою CSP для web не ставят.
 */

/** Заголовок запроса, из которого серверные компоненты читают nonce (app/[locale]/layout.tsx). */
export const NONCE_HEADER = "x-nonce";

/** 128 бит случайности в base64, новый на каждый запрос. */
export function createNonce(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(16));

  return btoa(String.fromCharCode(...bytes));
}

interface CspOptions {
  nonce: string;
  /** next dev: React Refresh требует 'unsafe-eval', HMR ходит по websocket */
  dev?: boolean;
  /** Куда браузер шлёт отчёты о нарушениях (Sentry security endpoint) */
  reportUri?: string;
}

const STRIPE_SCRIPTS = ["https://js.stripe.com", "https://*.js.stripe.com"];
const RECAPTCHA = ["https://www.google.com/recaptcha/"];

export function buildContentSecurityPolicy({
  nonce,
  dev = false,
  reportUri,
}: CspOptions): string {
  const directives: Record<string, string[]> = {
    "default-src": ["'self'"],
    "script-src": [
      "'self'",
      `'nonce-${nonce}'`,
      "'strict-dynamic'",
      ...(dev ? ["'unsafe-eval'"] : []),
      ...STRIPE_SCRIPTS,
      ...RECAPTCHA,
      "https://www.gstatic.com/recaptcha/",
      "https://cdn.amplitude.com",
      "https://cdn.growthbook.io",
    ],
    // Стили: inline-стили Radix, next-themes и Recharts (style-атрибуты и <style>) без nonce
    "style-src": ["'self'", "'unsafe-inline'"],
    "img-src": ["'self'", "data:", "blob:", "https:"],
    "font-src": ["'self'", "data:"],
    // Воркер сжатия Sentry Replay
    "worker-src": ["'self'", "blob:"],
    "connect-src": [
      "'self'",
      ...(dev ? ["ws:", "wss:"] : []),
      "https://api.stripe.com",
      "https://m.stripe.network",
      ...RECAPTCHA,
      "https://*.amplitude.com",
      "https://cdn.growthbook.io",
      "https://*.grafana.net",
    ],
    "frame-src": [
      ...STRIPE_SCRIPTS,
      "https://hooks.stripe.com",
      ...RECAPTCHA,
      "https://recaptcha.google.com",
    ],
    "object-src": ["'none'"],
    "base-uri": ["'self'"],
    "form-action": ["'self'"],
    "frame-ancestors": ["'none'"],
    ...(reportUri ? { "report-uri": [reportUri] } : {}),
  };

  return Object.entries(directives)
    .map(([name, values]) => `${name} ${values.join(" ")}`)
    .join("; ");
}
