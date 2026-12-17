// Хосты картинок пользователей для next/image. Один источник для next.config.js (images.remotePatterns)
// и для компонентов (isOptimizableImage), поэтому это обычный JS без зависимостей.
//
// Картинки todo лежат в бакете S3 или R2 под префиксом /todos/ (apps/api, S3StorageService):
//   - AWS S3: https://<bucket>.s3.<region>.amazonaws.com/todos/...
//   - R2 со своим доменом (AWS_S3_PUBLIC_URL у api): хост задаётся при сборке web в
//     NEXT_PUBLIC_IMAGE_REMOTE_HOSTS (через запятую), например files.example.com.
// Картинка с другого хоста показывается без оптимизации (unoptimized), а не ломается.

const TODO_IMAGES_PATH = "/todos/";

/** Хосты бакета из сборки (NEXT_PUBLIC_*: Next подставляет значение и в бандл браузера). */
const configuredHosts = () =>
  (process.env.NEXT_PUBLIC_IMAGE_REMOTE_HOSTS ?? "")
    .split(",")
    .map((h) => h.trim().toLowerCase())
    .filter(Boolean);

/** @returns {import('next').NextConfig['images']['remotePatterns']} */
export function todoImageRemotePatterns() {
  return [
    {
      protocol: "https",
      hostname: "**.amazonaws.com",
      pathname: `${TODO_IMAGES_PATH}**`,
    },
    ...configuredHosts().map((hostname) => ({
      protocol: /** @type {const} */ ("https"),
      hostname,
      pathname: `${TODO_IMAGES_PATH}**`,
    })),
  ];
}

/**
 * true, если URL попадает в remotePatterns и его можно отдать оптимизатору next/image.
 * @param {string} url
 */
export function isOptimizableImage(url) {
  let parsed;

  try {
    parsed = new URL(url);
  } catch {
    return false;
  }

  if (
    parsed.protocol !== "https:" ||
    !parsed.pathname.startsWith(TODO_IMAGES_PATH)
  ) {
    return false;
  }

  const host = parsed.hostname.toLowerCase();

  return host.endsWith(".amazonaws.com") || configuredHosts().includes(host);
}
