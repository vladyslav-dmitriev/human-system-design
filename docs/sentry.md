# Sentry: ошибки web и api

Статус (2026-12-17): web в проде (события идут). Вторым этапом добавлены Sentry в api, связка с Grafana по `trace_id`, туннель и Session Replay. Проект `hsd-api` создан, его DSN записан в `values-prod.yaml`, api шлёт 5xx после выкатки. Остальные ручные шаги ниже делает человек.

## Зачем и что покрываем

Grafana-стек (метрики, логи, трейсы) отвечает на вопрос «здорова ли система», но не видит браузер: ошибка в React-компоненте или JS-исключение у пользователя не попадает ни в логи, ни в алерты. Sentry закрывает именно это и даёт группировку ошибок по релизам.

Решения (согласованы 2026-12-11):

- Охват: `apps/web` (браузер, SSR и route handlers Next.js) и `apps/api` (5xx из `AllExceptionsFilter` и падения процесса). api шлёт в отдельный проект `hsd-api`, web в `hsd-web`.
- Регион EU (`de.sentry.io`), данные хранятся в Германии.
- Только ошибки. Трейсы и производительность остаются за OpenTelemetry → Grafana. Событие Sentry связано с трейсом через `trace_id` (см. «Связка с Grafana»).
- Session Replay только при ошибке (`replaysSessionSampleRate: 0`, `replaysOnErrorSampleRate: 1`), всё маскируется (см. «Session Replay»).
- Браузер шлёт события через туннель на свой домен, а не напрямую в Sentry: блокировщики рекламы их не режут.

## Что сделано в коде

| Файл                                                            | Назначение                                                                                                                                                                                 |
| --------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `apps/web/instrumentation-client.ts`                            | Инициализация в браузере: туннель (`tunnel: true`), Replay                                                                                                                                 |
| `apps/web/sentry.server.config.ts`                              | Инициализация на сервере (из `register()` в `instrumentation.ts`): приём туннеля, `trace_id` из OTel                                                                                       |
| `apps/web/instrumentation.ts`                                   | `onRequestError = Sentry.captureRequestError`: ошибки серверных компонентов, route handlers, server actions                                                                                |
| `apps/web/shared/lib/sentry.ts`                                 | Общие настройки: политика сбора данных, `scrubEvent`, шум, Replay, `linkOtelTrace`                                                                                                         |
| `apps/web/app/[locale]/error.tsx`                               | Граница ошибки страницы: карточка, кнопки «Повторить» и «На главную», отправка в Sentry                                                                                                    |
| `apps/web/app/global-error.tsx`                                 | Ошибка в корневом layout: свой `<html>`, тексты из `@repo/i18n` без провайдера                                                                                                             |
| `apps/web/next.config.js`                                       | `withSentryConfig` (из `@sentry/nextjs/config`): release и загрузка sourcemaps                                                                                                             |
| `Dockerfile`, `.github/workflows/docker.yml`                    | Build args и BuildKit secret для sourcemaps                                                                                                                                                |
| `apps/web/shared/lib/csp.ts`, `infra/helm/app/values-prod.yaml` | `worker-src 'self' blob:` для воркера сжатия Replay; хост Sentry в `connect-src` не нужен (туннель); в проде `report-uri` CSP на security-эндпоинт `hsd-web` (`config.web.CSP_REPORT_URI`) |
| `apps/api/src/sentry.ts`, `apps/api/src/sentry.event.ts`        | Sentry в api: инициализация, `captureServerError`, чистка события, `linkOtelTrace`                                                                                                         |
| `apps/api/src/common/filters/all-exceptions.filter.ts`          | 5xx уходят в Sentry (4xx нет)                                                                                                                                                              |
| `infra/helm/app/values-prod.yaml`                               | `SENTRY_DSN`, `SENTRY_ENVIRONMENT` для api; `GRAFANA_URL` для api и web                                                                                                                    |
| `Dockerfile` (этап `prod`)                                      | `SENTRY_RELEASE=sha-<коммит>` в образе api                                                                                                                                                 |
| `infra/terraform/alerts/datasources.tf`                         | Ссылка «Найти в Sentry» у `trace_id` в логах Loki                                                                                                                                          |

Тексты ошибок: `errorPage` в `packages/i18n/src/messages/{en,uk}/common.json`.

### Важные детали

- **Sentry 11 по умолчанию собирает всё** (cookie, заголовки, тело, query, данные пользователя). Опция `sendDefaultPii` убрана, вместо неё `dataCollection`. В `SENTRY_DATA_COLLECTION` всё выключено явно, плюс `scrubEvent` (`beforeSend`) как вторая линия: оставляет только `user.id`, чистит cookie, заголовки, тело, query-строки и query в URL хлебных крошек. Покрыто тестами `shared/lib/sentry.test.ts`.
- **Sentry не должен ставить свой tracer provider**: в Next.js по умолчанию `enableOpenTelemetrySetup: true`, что сломало бы трейсы `@vercel/otel`. На сервере задано `enableOpenTelemetrySetup: false`. Проверено: сервер с включённым Sentry по-прежнему шлёт `/v1/traces`.
- Без `NEXT_PUBLIC_SENTRY_DSN` инициализация не выполняется, поведение приложения не меняется.
- `@opentelemetry/api` в web закреплён на `~1.9.1` (его требуют пакеты OpenTelemetry SDK 2.x в `@vercel/otel`). У `@sentry/node` в монорепо одна версия зависимостей на все приложения, поэтому после подключения Sentry в api (там OTel API 1.10) пакеты Sentry в web тоже получают свою копию 1.10.0. Это совместимо: копия 1.10 читает глобальный провайдер, зарегистрированный 1.9.1, а сам Sentry провайдер не регистрирует (`enableOpenTelemetrySetup: false`). Проверено сборкой: трейсы web уходят и с включённым Sentry.
- `withSentryConfig` живёт в `@sentry/nextjs/config`, из корня пакета он не экспортируется.
- Трекер добавляет `clientTraceMetadata` (мета-теги `sentry-trace`/`baggage` в HTML). Это безвредно, но видно в разметке.

### Sentry в api

- `@sentry/node`, а не `@sentry/nestjs`: нужен только `captureException` в `AllExceptionsFilter`, без инструментации Nest.
- Импортируется в `main.ts` сразу после `./tracing`. Без `SENTRY_DSN` ничего не делает.
- Свой tracer provider не ставит (`enableOpenTelemetrySetup: false`, по умолчанию в `@sentry/node` 11), спаны не собирает (`tracesSampleRate` не задан), перехват загрузки модулей выключен (`enableRuntimeChannelInjection: false`), заголовки `sentry-trace`/`baggage` в исходящие запросы не добавляет (`tracePropagationTargets: []`). Проверено скриптом: OTel по-прежнему пишет серверные спаны и продолжает входящий `traceparent`.
- В Sentry уходят только 5xx (4xx это ошибки клиента, а не наши). Ошибки воркеров BullMQ и консьюмеров RabbitMQ вне HTTP пока только в логах.
- `unhandledRejection` в режиме `strict`: процесс, как и без Sentry, падает, Kubernetes его перезапускает. По умолчанию Sentry не дал бы ему упасть.
- Политика данных та же, что в web: `dataCollection` всё выключено, `scrubEvent` чистит cookie, заголовки, тело, query и `extra`. Исключение, которое не `Error`, уходит как `Non-Error exception thrown` (полный вид остаётся в логе Loki).
- Стек с путями `dist/*.js`; sourcemaps api не загружаем, номера строк близки к исходникам (tsc без минификации).

### Связка с Grafana по trace_id

- Серверные события (api и SSR web) получают `trace_id` активного спана OpenTelemetry: тег `trace_id` и `contexts.trace.trace_id` (то же значение, что в Tempo и в логах Loki). В Sentry событие ищется запросом `trace_id:<id>`.
- При заданном `GRAFANA_URL` в событии появляется контекст **grafana** со ссылками `trace` (трейс в Tempo, источник `hsd-traces`) и `logs` (логи пода с этим `trace_id`, источник `hsd-logs`), окно ±1 час от времени ошибки.
- Обратно: в Grafana у поля `trace_id` в логах Loki, кроме «Открыть трейс», есть ссылка «Найти в Sentry» (derived field в `infra/terraform/alerts/datasources.tf`, адрес организации в переменной `sentry_org_url`). Она открывает поиск проблем Sentry по тегу во всех проектах. Ссылка видна у любого лога с `trace_id`; если ошибки не было, поиск будет пустым.
- Ошибки браузера трейса OpenTelemetry не имеют (в браузере OTel нет), у них этой связки нет.
- Применяется `terraform apply` в `infra/terraform/alerts` (делает человек).

### Туннель

- В Sentry 11 опция `tunnelRoute` в `withSentryConfig` устарела. Вместо неё `tunnel: true` в браузерном `Sentry.init` и `serveTunnelIntegration()` в серверном.
- Путь туннеля это хэш DSN вида `/k3x9q2a` в корне домена: правилам блокировщиков не за что зацепиться. Ingress отправляет его в web (всё, кроме `/api/`).
- Запрос перехватывается на уровне http-сервера Node до Next, `proxy.ts` (next-intl) его не видит.
- Сервер пересылает только конверты для своего DSN (`NEXT_PUBLIC_SENTRY_DSN`, тот же, что в браузере), без заголовков запроса (cookie).
- Трафик событий и записей Replay проходит через под web. Объём небольшой: записи только при ошибке. Тело не буферизуется, а стримится в Sentry; лимит тела 1 МБ у Traefik и nginx, поэтому сегмент Replay тяжёлой страницы больше 1 МБ (после сжатия) потеряется.
- Rate limit у туннеля нет: как и прямой ingest с публичным DSN, им можно выжечь квоту. Защита на стороне Sentry: Spike Protection и Inbound Filters в настройках проекта.

### Session Replay

- Только при ошибке: SDK держит в памяти последние ~60 с и отправляет запись, если в сессии случилась ошибка. Обычные сессии не пишутся. Квота бесплатного плана около 50 записей в месяц.
- Маскируется весь текст (`maskAllText`) и все поля ввода (`maskAllInputs`), медиа не пишутся (`blockAllMedia`), тела и заголовки запросов не пишутся (`networkDetailAllowUrls: []`). Формы Stripe живут в чужих iframe и в запись не попадают.
- Query и hash вырезаются из адресов навигации (включая предыдущую страницу), сетевых запросов и хлебных крошек (`beforeAddRecordingEvent`) и из списка страниц записи (интеграция `ScrubReplayUrls`: событие replay не проходит через `beforeSend`).
- Остаточный риск: служебное событие rrweb `Meta` хранит полный `href` страницы, SDK менять его не даёт. Событие пишется при старте записи и на каждом полном снимке (раз в минуту в режиме буфера), то есть содержит адрес страницы, открытой в этот момент. Секрет в URL есть только у `/verify-email?token=...`: токен проверяется сервером ещё при рендере страницы, до загрузки JS, и даёт только повторно подтвердить ту же почту. Email пользователя раньше передавался в `/checkout?...&email=...`; теперь checkout берёт его из сессии, кнопки оплаты кладут в адрес только `priceId`, `type`, `billingOperation`. Не класть персональные данные и токены в query новых страниц. Проверено локально: остальное (текст, ввод, адреса навигации и запросов, список страниц) приходит без секретов.
- Сжатие записи идёт в web worker из `blob:`, отсюда `worker-src 'self' blob:` в CSP. CSP web теперь в боевом режиме (PR 122); чтобы убрать `blob:`, можно раздавать воркер со своего домена (`workerUrl` в `replayIntegration`) и оставить `worker-src 'self'`.
- Прибавка к бандлу браузера: интеграция Replay, около 50 КБ gzip.

## Ручные шаги (человек)

1. Создать организацию Sentry в регионе **EU** и проект с платформой Next.js. Скопировать DSN.
2. Создать токен для загрузки sourcemaps: Settings → Developer Settings → Custom Integrations (Internal Integration), права `Project: Read & Write`, `Release: Admin`, `Organization: Read`.
3. В GitHub репозитория, Settings → Secrets and variables → Actions:
   - Variables: `NEXT_PUBLIC_SENTRY_DSN`, `SENTRY_ORG` (slug организации), `SENTRY_PROJECT` (slug проекта), `SENTRY_URL` = `https://de.sentry.io`, при желании `NEXT_PUBLIC_SENTRY_ENVIRONMENT` (по умолчанию `production`).
   - Secret: `SENTRY_AUTH_TOKEN`.
4. После мержа CI соберёт образ web с DSN и загрузит sourcemaps, ArgoCD выкатит его.
5. В Sentry настроить алерт «новая проблема» на почту (Alerts → Create Alert), включить интеграцию с GitHub для подозрительных коммитов (по желанию).

Для второго этапа (api, связка с Grafana, туннель, Replay):

6. В организации `demoproject-co` создать проект `hsd-api` с платформой Node.js, скопировать DSN и вписать его в `SENTRY_DSN` в `infra/helm/app/values-prod.yaml` (коммит, ArgoCD выкатит). DSN не секрет, как и у web.
7. В Sentry, Settings → Projects → `hsd-web` → Replays: убедиться, что Replay включён для проекта. В обоих проектах проверить Security & Privacy: «Prevent Storing of IP Addresses» включено, Spike Protection включена.
8. `terraform apply` в `infra/terraform/alerts` (ссылка «Найти в Sentry» в логах Loki).

Токен только секретом, не переменной: репозиторий публичный, значения Variables в нём не маскируются в логах. Если токен случайно попал в Variables, его надо отозвать в Sentry и создать заново.

Без шага 3 ничего не ломается: образ собирается как раньше, Sentry выключен. Без токена Sentry включается, но стеки в браузере будут минифицированными.

## Проверка после выката

1. На прод-сайте открыть DevTools → Console и выполнить: `setTimeout(() => { throw new Error("sentry-prod-check") })`.
2. Через минуту ошибка должна появиться в Sentry в проекте, с релизом `sha-<коммит>`, окружением `production`, без cookie и query в запросе.
3. Для проверки стека по исходникам: в Sentry открыть событие, в стеке должны быть имена файлов `.tsx`, а не `chunk-*.js`.
4. Серверная часть проверяется так же, когда в SSR случится реальная ошибка. Отдельного тестового роута нет специально.
5. Туннель: в DevTools → Network запрос события уходит на `https://<домен>/<хэш>` (POST, ответ 200), а не на `*.ingest.de.sentry.io`.
6. Replay: у события из шага 1 во вкладке Replays есть запись, текст в ней заменён звёздочками, в адресах нет query.
7. api: после шага 6 из ручных шагов дождаться реальной 5xx (или проверить на стенде). В событии `hsd-api` есть тег `trace_id`, релиз `sha-<коммит>`, контекст **grafana**; ссылка `trace` открывает тот же трейс в Tempo.
8. Grafana: в Explore по `hsd-logs` у строки лога с `trace_id` есть ссылка «Найти в Sentry».

## Статус на 2026-12-11

- Прод: DSN в бандле, тестовая ошибка с боевого сайта дошла в проект `hsd-web` (организация `demoproject-co`, EU) с релизом `sha-<коммит>`, окружением `production`, без cookie, заголовков и query.
- Sourcemaps: первая сборка прошла без секрета `SENTRY_AUTH_TOKEN`, поэтому стеки были минифицированными. Секрет добавлен позже, проверять надо на ошибке из сборки после этого.
- CSP: полная политика web в боевом режиме, нарушения приходят в `hsd-web` как события типа CSP (`report-uri` из `config.web.CSP_REPORT_URI` в `infra/helm/app/values-prod.yaml`; с 2026-12 политику с nonce ставит сам web, `apps/web/proxy.ts`). Отчёт `frame-ancestors` от `https://www.google.com/` из iframe reCAPTCHA это политика самого Google, сюда он не попадает.

## Не сделано (осознанно)

- Ошибки фоновых задач api (BullMQ, RabbitMQ) в Sentry: пока только в логах Loki.
- Sourcemaps для api: стек по `dist/*.js` читается и так.
- Связка ошибок браузера с трейсом SSR: в браузере нет OpenTelemetry (RUM через Grafana Faro вне объёма).
