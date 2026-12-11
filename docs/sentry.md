# Sentry: ошибки браузера и сервера web

Статус (2026-12-11): код готов, выключен до задания `NEXT_PUBLIC_SENTRY_DSN`. Ручные шаги ниже делает человек.

## Зачем и что покрываем

Grafana-стек (метрики, логи, трейсы) отвечает на вопрос «здорова ли система», но не видит браузер: ошибка в React-компоненте или JS-исключение у пользователя не попадает ни в логи, ни в алерты. Sentry закрывает именно это и даёт группировку ошибок по релизам.

Решения (согласованы 2026-12-11):

- Охват: только `apps/web` (браузер, SSR и route handlers Next.js). API не подключаем: его 5xx со стеком уже в Loki с `trace_id`, а Sentry там дал бы только группировку и расход бесплатной квоты.
- Регион EU (`de.sentry.io`), данные хранятся в Германии.
- Session Replay выключен: запись сессий может захватить платёжные данные и профиль.
- Только ошибки. Трейсы и производительность остаются за OpenTelemetry → Grafana.

## Что сделано в коде

| Файл                                                    | Назначение                                                                                                  |
| ------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------- |
| `apps/web/instrumentation-client.ts`                    | Инициализация в браузере                                                                                    |
| `apps/web/sentry.server.config.ts`                      | Инициализация на сервере (из `register()` в `instrumentation.ts`)                                           |
| `apps/web/instrumentation.ts`                           | `onRequestError = Sentry.captureRequestError`: ошибки серверных компонентов, route handlers, server actions |
| `apps/web/shared/lib/sentry.ts`                         | Общие настройки: политика сбора данных, `scrubEvent`, шум и расширения браузера                             |
| `apps/web/app/[locale]/error.tsx`                       | Граница ошибки страницы: карточка, кнопки «Повторить» и «На главную», отправка в Sentry                     |
| `apps/web/app/global-error.tsx`                         | Ошибка в корневом layout: свой `<html>`, тексты из `@repo/i18n` без провайдера                              |
| `apps/web/next.config.js`                               | `withSentryConfig` (из `@sentry/nextjs/config`): release и загрузка sourcemaps                              |
| `Dockerfile`, `.github/workflows/docker.yml`            | Build args и BuildKit secret для sourcemaps                                                                 |
| `nginx/snippets/csp.inc`, `infra/helm/app/values*.yaml` | `https://*.ingest.de.sentry.io` в `connect-src`; в проде `report-uri` CSP на security-эндпоинт `hsd-web`    |

Тексты ошибок: `errorPage` в `packages/i18n/src/messages/{en,uk}/common.json`.

### Важные детали

- **Sentry 11 по умолчанию собирает всё** (cookie, заголовки, тело, query, данные пользователя). Опция `sendDefaultPii` убрана, вместо неё `dataCollection`. В `SENTRY_DATA_COLLECTION` всё выключено явно, плюс `scrubEvent` (`beforeSend`) как вторая линия: оставляет только `user.id`, чистит cookie, заголовки, тело, query-строки и query в URL хлебных крошек. Покрыто тестами `shared/lib/sentry.test.ts`.
- **Sentry не должен ставить свой tracer provider**: в Next.js по умолчанию `enableOpenTelemetrySetup: true`, что сломало бы трейсы `@vercel/otel`. На сервере задано `enableOpenTelemetrySetup: false`. Проверено: сервер с включённым Sentry по-прежнему шлёт `/v1/traces`.
- Без `NEXT_PUBLIC_SENTRY_DSN` инициализация не выполняется, поведение приложения не меняется.
- `@opentelemetry/api` в web закреплён на `~1.9.1`: пакеты Sentry требуют версию ниже 1.10 (peer-зависимость).
- `withSentryConfig` живёт в `@sentry/nextjs/config`, из корня пакета он не экспортируется.
- Трекер добавляет `clientTraceMetadata` (мета-теги `sentry-trace`/`baggage` в HTML). Это безвредно, но видно в разметке.

## Ручные шаги (человек)

1. Создать организацию Sentry в регионе **EU** и проект с платформой Next.js. Скопировать DSN.
2. Создать токен для загрузки sourcemaps: Settings → Developer Settings → Custom Integrations (Internal Integration), права `Project: Read & Write`, `Release: Admin`, `Organization: Read`.
3. В GitHub репозитория, Settings → Secrets and variables → Actions:
   - Variables: `NEXT_PUBLIC_SENTRY_DSN`, `SENTRY_ORG` (slug организации), `SENTRY_PROJECT` (slug проекта), `SENTRY_URL` = `https://de.sentry.io`, при желании `NEXT_PUBLIC_SENTRY_ENVIRONMENT` (по умолчанию `production`).
   - Secret: `SENTRY_AUTH_TOKEN`.
4. После мержа CI соберёт образ web с DSN и загрузит sourcemaps, ArgoCD выкатит его.
5. В Sentry настроить алерт «новая проблема» на почту (Alerts → Create Alert), включить интеграцию с GitHub для подозрительных коммитов (по желанию).

Токен только секретом, не переменной: репозиторий публичный, значения Variables в нём не маскируются в логах. Если токен случайно попал в Variables, его надо отозвать в Sentry и создать заново.

Без шага 3 ничего не ломается: образ собирается как раньше, Sentry выключен. Без токена Sentry включается, но стеки в браузере будут минифицированными.

## Проверка после выката

1. На прод-сайте открыть DevTools → Console и выполнить: `setTimeout(() => { throw new Error("sentry-prod-check") })`.
2. Через минуту ошибка должна появиться в Sentry в проекте, с релизом `sha-<коммит>`, окружением `production`, без cookie и query в запросе.
3. Для проверки стека по исходникам: в Sentry открыть событие, в стеке должны быть имена файлов `.tsx`, а не `chunk-*.js`.
4. Серверная часть проверяется так же, когда в SSR случится реальная ошибка. Отдельного тестового роута нет специально.

## Статус на 2026-12-11

- Прод: DSN в бандле, тестовая ошибка с боевого сайта дошла в проект `hsd-web` (организация `demoproject-co`, EU) с релизом `sha-<коммит>`, окружением `production`, без cookie, заголовков и query.
- Sourcemaps: первая сборка прошла без секрета `SENTRY_AUTH_TOKEN`, поэтому стеки были минифицированными. Секрет добавлен позже, проверять надо на ошибке из сборки после этого.
- CSP: полная политика web в боевом режиме, нарушения приходят в `hsd-web` как события типа CSP (`report-uri` в `ingress.headers.cspReportUri`, `infra/helm/app/values-prod.yaml`). Отчёт `frame-ancestors` от `https://www.google.com/` из iframe reCAPTCHA это политика самого Google, сюда он не попадает.

## Не сделано (осознанно)

- Sentry в `apps/api` (см. выше). Если захочется группировку и релизы на бэкенде: `@sentry/nestjs`, `Sentry.captureException` в `AllExceptionsFilter` для статусов 5xx, `enableOpenTelemetrySetup: false`.
- Связка Sentry ↔ Grafana по `trace_id` (тег в событии и ссылка в Tempo).
- Session Replay (понадобятся маскирование полей и проверка платёжных форм).
- Туннель (`tunnelRoute`): без него ad-block у части пользователей режет отправку. Включать, если по данным пропадает много событий.
