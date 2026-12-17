import path from "node:path";
import { fileURLToPath } from "node:url";
import createNextIntlPlugin from "next-intl/plugin";
import { withSentryConfig } from "@sentry/nextjs/config";
import { todoImageRemotePatterns } from "./shared/config/remote-images.js";

// Корень монорепо задаём явно: иначе Next ищет lockfile выше по дереву
// и может взять чужой (например, ~/pnpm-lock.yaml)
const monorepoRoot = path.join(
  path.dirname(fileURLToPath(import.meta.url)),
  "../..",
);

/** @type {import('next').NextConfig} */
const nextConfig = {
  // standalone: минимальный server.js + нужные node_modules для prod-образа (Docker / k8s)
  output: "standalone",
  outputFileTracingRoot: monorepoRoot,
  allowedDevOrigins: ["myapp.local"],
  turbopack: {
    root: monorepoRoot,
  },
  transpilePackages: ["@repo/i18n"],
  images: {
    remotePatterns: [
      {
        protocol: "https",
        hostname: "lh3.googleusercontent.com",
      },
      {
        protocol: "https",
        hostname: "avatars.githubusercontent.com",
      },
      // Картинки todo из S3 / R2 (shared/config/remote-images.js)
      ...todoImageRemotePatterns(),
    ],
  },
};

const withNextIntl = createNextIntlPlugin("./i18n/request.ts");

// Sentry (docs/sentry.md). Загрузка sourcemaps идёт только при SENTRY_AUTH_TOKEN (CI-сборка образа);
// без токена (локально, форки, PR) сборка проходит как раньше. Хост EU задаётся SENTRY_URL.
export default withSentryConfig(withNextIntl(nextConfig), {
  org: process.env.SENTRY_ORG,
  project: process.env.SENTRY_PROJECT,
  authToken: process.env.SENTRY_AUTH_TOKEN,
  release: { name: process.env.SENTRY_RELEASE || undefined },
  telemetry: false,
  silent: !process.env.CI,
  widenClientFileUpload: true,
  // Исходные карты нужны только Sentry, в образ и в браузер они не попадают
  sourcemaps: { deleteSourcemapsAfterUpload: true },
});
