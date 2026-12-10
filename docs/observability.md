# Трейсы и JSON-логи с traceId (OpenTelemetry → Alloy → Grafana Cloud)

Статус (2026-12-10): план утверждён. Часть infra смержена (PR 72, 2026-12-08), но в `values.yaml` остаётся заглушка Tempo-эндпоинта, а ключ `tempo-username` в SealedSecret нужно добавить вручную (раздел «Ручные шаги»). Код API и web в работе (отдельные ветки и PR). Код api и web и включение на проде отложены до сброса лимитов, чек-лист в разделе «Что осталось сделать».

## Цель

По одному traceId видеть путь запроса SSR → API → Postgres/Redis/внешние API и находить все логи этого запроса в Loki, а из лога открывать трейс. Сейчас есть только метрики и логи подов (Alloy в Grafana Cloud). Не было: трейсов, структурированных логов, связки «лог ↔ трейс», телеметрии Next.js.

## Решения

- Охват: API и web в проде. Локально и в CI телеметрия выключена (нет `OTEL_EXPORTER_OTLP_ENDPOINT`). Локальный стек Grafana в docker-compose не делаем.
- Логи API: `nestjs-pino`, JSON в stdout, Alloy уже собирает stdout подов в Loki. Инструментация OTel для pino добавляет в каждую запись `trace_id`, `span_id`, `trace_flags`.
- Трейсы: OTLP/HTTP (4318) от api и web на Alloy `alloy-receiver` (namespace `monitoring`), оттуда OTLP/gRPC в Grafana Cloud Traces (Tempo).
- API на CommonJS, поэтому ESM-loader для OTel не нужен: `src/tracing.ts` импортируется первой строкой `src/main.ts`. Инструментации подключаем явным списком (http, express, nestjs-core, pg, ioredis, undici, amqplib, pino), а не `auto-instrumentations-node` целиком: лимит памяти пода 384 Mi.
- Prisma идёт через `@prisma/adapter-pg`, SQL-спаны даёт инструментация `pg`. Параметры SQL в спаны не пишем.
- Оговорка про охват: сквозной трейс получится для цепочки SSR (Next.js) → API → БД. Запросы, которые браузер шлёт в API напрямую через ingress, начинают трейс на API (браузерного трейсинга нет).

## Поток данных

```
Browser ─▶ Traefik ─▶ web (Next SSR, @vercel/otel) ─traceparent─▶ api (NestJS, OTel SDK)
                          │ OTLP/HTTP :4318                          │ OTLP/HTTP :4318, pino JSON в stdout
                          ▼                                          ▼
              Alloy alloy-receiver (ns monitoring) ─ OTLP/gRPC ─▶ Grafana Cloud Traces (Tempo)
stdout подов ─▶ Alloy alloy-logs (уже есть) ─▶ Grafana Cloud Logs (Loki)
Grafana: derived field в Loki (trace_id) ─▶ Tempo; «trace to logs» в Tempo ─▶ Loki
```

## Конфигурация (контракт)

Переменные окружения приложений (задаются только в `infra/helm/app/values-prod.yaml`, в `values.yaml`, `values-local.yaml` и CI их нет):

| Переменная                    | Значение в проде                                                     | Где      |
| ----------------------------- | -------------------------------------------------------------------- | -------- |
| `OTEL_SERVICE_NAME`           | `hsd-api` / `hsd-web`                                                | api, web |
| `OTEL_EXPORTER_OTLP_ENDPOINT` | `http://monitoring-alloy-receiver.monitoring.svc.cluster.local:4318` | api, web |
| `OTEL_EXPORTER_OTLP_PROTOCOL` | `http/protobuf`                                                      | api, web |
| `OTEL_TRACES_SAMPLER`         | `parentbased_traceidratio`                                           | api, web |
| `OTEL_TRACES_SAMPLER_ARG`     | `"1.0"` (при малом трафике 100%, позже снижаем)                      | api, web |
| `OTEL_RESOURCE_ATTRIBUTES`    | `deployment.environment=prod`                                        | api, web |
| `LOG_LEVEL`                   | `info`                                                               | api      |

Пустой `OTEL_EXPORTER_OTLP_ENDPOINT` или `OTEL_SDK_DISABLED=true` полностью выключает трейсинг; приложение стартует как раньше.

Включение в `values-prod.yaml` (последний PR, откат удалением переменных). Заодно поднять `api.resources.limits.memory` с 384Mi до 512Mi (SDK добавляет десятки МБ) и проверить память по `container_memory_working_set_bytes`:

```yaml
config:
  api:
    OTEL_SERVICE_NAME: hsd-api
    OTEL_EXPORTER_OTLP_ENDPOINT: http://monitoring-alloy-receiver.monitoring.svc.cluster.local:4318
    OTEL_EXPORTER_OTLP_PROTOCOL: http/protobuf
    OTEL_TRACES_SAMPLER: parentbased_traceidratio
    OTEL_TRACES_SAMPLER_ARG: "1.0"
    OTEL_RESOURCE_ATTRIBUTES: deployment.environment=prod
    LOG_LEVEL: info
  web:
    OTEL_SERVICE_NAME: hsd-web
    # остальные OTEL_* те же, что у api
```

Alloy (`infra/helm/monitoring/values.yaml`): коллектор `alloy-receiver` (deployment, 1 реплика, лимит 256 Mi), фича `applicationObservability` с OTLP gRPC 4317 и HTTP 4318, destination `grafana-cloud-traces` (`type: otlp`, `protocol: grpc`, только traces). Чарт 4.6.2 требует для этой фичи destinations под все три сигнала, поэтому список `destinations` не задан и используются все подходящие; приложения шлют только traces. Service приёмника называется `monitoring-alloy-receiver` (имя релиза `monitoring` из `infra/argocd/applications/monitoring.yaml`).

Секрет `grafana-cloud` получает ключ `tempo-username` (ID экземпляра Traces), токену нужен скоуп `traces:write`.

## Что осталось сделать

Сделано: PR 72 (приёмник Alloy, destination traces, `tempo-username` в `seal-secrets.sh`, дашборд, этот документ). Остальное по порядку (каждый шаг отдельный PR в `main`, у агента своя зона по CLAUDE.md):

1. **API (`backend`, только `apps/api`)**:
   - Зависимости в `dependencies`: `@opentelemetry/sdk-node`, `exporter-trace-otlp-http`, `resources`, `semantic-conventions`, инструментации `http`, `express`, `nestjs-core`, `pg`, `ioredis`, `undici`, `amqplib`, `pino`; `nestjs-pino`, `pino`, `pino-http`; `pino-pretty` в `devDependencies`. Без `auto-instrumentations-node`.
   - `src/tracing.ts`: NodeSDK только при заданном `OTEL_EXPORTER_OTLP_ENDPOINT` и `OTEL_SDK_DISABLED !== 'true'`; ошибки инициализации и экспорта не роняют старт; игнорировать `/health` и `/metrics`; без `enhancedDatabaseReporting` в `pg`; `sdk.shutdown()` на SIGTERM. Хелпер `isTracingEnabled(env)` в `src/config/app.config.ts` по образцу `isMetricsEnabled`.
   - `src/main.ts`: `import './tracing';` первой строкой, `NestFactory.create(..., { rawBody: true, bufferLogs: true })`, `app.useLogger(app.get(Logger))`.
   - `LoggerModule.forRootAsync` в `src/modules/app.module.ts`: `LOG_LEVEL` (default `info`), JSON в проде, `pino-pretty` локально, redact `authorization`, `cookie`, `set-cookie`, `x-internal-secret`, без тел запросов, route вместо сырого URL, `autoLogging.ignore` для `/health` и `/metrics`. `LOG_LEVEL` в Joi (`src/config/validation.ts`) и `.env.example`.
   - Убрать `console.*`: `rabbitmq/utils/rabbitmq.logger.ts` (делегировать в Nest `Logger`), `rabbitmq.producers.ts` (два `console.log` около строк 59-60), `billing/payment-method/payment-method.service.ts` (около 71, 140, 161), `prisma/prisma.service.ts` (около 99), `emails/i18n.ts` (около 31). Поле `logger` в `AllExceptionsFilter` не переименовывать.
   - Проверить, что `amqplib`-инструментация сама кладёт `traceparent` в headers RabbitMQ.
   - Тесты jest: `isTracingEnabled`, redact, `RabbitMQLogger`. Готово, когда зелёные `typecheck`, `lint:check`, `test` (и e2e), а `node dist/src/main.js` стартует без endpoint с JSON-логами; с заглушкой-приёмником (otel-tui или `otel/opentelemetry-collector`) видны спаны http/express/pg/ioredis и `trace_id` в логах.
2. **Web (`frontend`, только `apps/web`)**: зависимости `@vercel/otel`, `@opentelemetry/api` (и экспортёр, если нужен версии); `apps/web/instrumentation.ts` с `registerOTel` только при `NEXT_RUNTIME === 'nodejs'` и заданном endpoint, `propagateContextUrls` по `NEXT_PUBLIC_API_SERVER_URL`; проверить standalone-сборку (`pnpm --filter web build`, запуск без endpoint и с заглушкой, при наличии Docker `docker build --target web`); тест vitest; закомментированные `OTEL_SERVICE_NAME` и `OTEL_EXPORTER_OTLP_ENDPOINT` в `.env.example`. Контракт `apps/web/api.ts` не меняется.
3. **Ручные шаги** (раздел ниже) до слияния PR 72, особенно эндпоинт Tempo вместо заглушки и `seal-secrets.sh --grafana --force`.
4. **PR включения (`devops`)**: блок `config.api` и `config.web` из раздела «Конфигурация» в `infra/helm/app/values-prod.yaml` и `api.resources.limits.memory` 512Mi; проверить, что `helm template` для prod зелёный.
5. **Связки в Grafana** (derived field Loki → Tempo, trace to logs), затем `qa` (критерии приёмки), `reviewer` и `security` один раз на готовый diff.

## Задачи по зонам

- **backend (`apps/api`)**: зависимости OTel и pino, `src/tracing.ts`, `isTracingEnabled` в `src/config/app.config.ts`, `LoggerModule` (redact `authorization`, `cookie`, `set-cookie`, `x-internal-secret`; без тел запросов; `/health` и `/metrics` не логируем и не трассируем), замена `console.*` на Nest `Logger`, `LOG_LEVEL` в Joi и `.env.example`, тесты.
- **frontend (`apps/web`)**: `apps/web/instrumentation.ts` с `registerOTel` (только `NEXT_RUNTIME=nodejs` и при заданном endpoint), `propagateContextUrls` для адреса API, проверка standalone-сборки, тест.
- **devops**: коллектор и destination в `infra/helm/monitoring/values.yaml`, `seal-secrets.sh --grafana` (ключ `tempo-username`), дашборд `infra/terraform/alerts/dashboards/api-logs-traces.json`, OTEL-переменные в `values-prod.yaml` (последний PR), документация.
- **qa, reviewer, security**: проверка критериев приёмки; `security` смотрит PII в логах и спанах, секреты, токен.

## Порядок выкатки

1. PR devops: Alloy-receiver и destination traces. Перед слиянием человек выполняет ручные шаги ниже, иначе приёмник не запустится (нет ключа `tempo-username`).
2. PR backend: код трейсинга и JSON-логи. Без endpoint трейсинг выключен, логи уже JSON.
3. PR frontend: `instrumentation.ts`, неактивен без endpoint.
4. PR включения: OTEL-переменные и лимит памяти в `values-prod.yaml`.
5. Связки в Grafana и дашборд.

## Ручные шаги (токены вводит человек)

1. Grafana Cloud → стек → Tempo → Details: взять OTLP-эндпоинт Traces (вид `https://tempo-prod-NN-prod-<регион>.grafana.net:443`) и ID экземпляра Traces. Эндпоинт подставлен в `destinations.grafana-cloud-traces.url`: `https://tempo-prod-30-prod-us-east-3.grafana.net:443` (хост взят из источника `grafanacloud-traces`; если Tempo ответит 404 или отказом, сверить адрес на странице Details в портале).
2. Access policy: добавить токену скоуп `traces:write` (или выпустить новый).
3. `infra/scripts/seal-secrets.sh --grafana --force` в своём терминале (вводятся три ID и токен), закоммитить обновлённый `infra/k8s/monitoring/grafana-cloud.yaml`.
4. По желанию `terraform apply` в `infra/terraform/alerts` (дашборд «API Logs & Traces»).
5. Связки лог ↔ трейс: `infra/terraform/alerts/datasources.tf` создаёт свои источники `hsd-logs` (derived field `trace_id` → Tempo) и `hsd-traces` (trace to logs → Loki), потому что встроенные `grafanacloud-logs` и `grafanacloud-traces` provisioned и в интерфейсе не редактируются (проверено 2026-12-10). Перед `terraform apply` создать токен чтения (Cloud access policy со скоупами `logs:read` и `traces:read`) и передать его как `TF_VAR_cloud_read_token`; дашборд `api-logs-traces` переключён на `hsd-logs` и `hsd-traces`.

## Критерии приёмки

- В Grafana Explore (Tempo) виден трейс SSR-страницы: спан `hsd-web` → спан `hsd-api` с тем же traceId → спаны `pg`, `ioredis`, внешний HTTP.
- В Explore (Loki) логи API в JSON с `trace_id` и `span_id`; по `trace_id` из трейса находятся все логи запроса, из лога открывается трейс.
- `/health` и `/metrics` не порождают спанов и access-логов.
- В логах и спанах нет `Authorization`, cookie, `X-Internal-Secret`, тел запросов и параметров SQL.
- Без `OTEL_EXPORTER_OTLP_ENDPOINT` приложение стартует и работает как раньше (локально, CI, docker-smoke); недоступный Alloy не роняет API.
- Метрики, алерты и дашборд «API Overview» работают без изменений; `typecheck`, `lint`, тесты api и web, `helm.yml`, `terraform.yml`, `ci.yml` зелёные.
- Память пода api в пределах лимита после недели работы.

## Риски

- Память сервера 4 ГБ: новый приёмник и SDK. Меры: лимит приёмника 256 Mi, явный список инструментаций, лимит api 512 Mi, наблюдение по метрикам.
- Лимиты Free: трейсы 50 ГБ в месяц, хранение 14 дней; при росте трафика снижаем `OTEL_TRACES_SAMPLER_ARG`.
- PII в логах и спанах: redact заголовков, без тел и параметров SQL, route вместо URL.
- Кардинальность: `trace_id` остаётся полем в JSON-строке, не лейблом Loki.
- Формат уровня в запросах дашборда: запросы в `api-logs-traces.json` рассчитаны на числовой `level` pino (50 = error, 40 = warn). Если логгер настроят на текстовые уровни, поправить запросы.
- Заголовок `X-Scope-OrgID` в экспортёре трейсов берётся из секрета (поле `tenantId` пустое): так же устроен destination логов; после первого выката убедиться, что Tempo принимает данные, при отказе задать `tenantId` или `extraHeaders`.

## Дашборды Grafana (следующий этап, делаем позже)

Принцип: один дашборд отвечает на один вопрос, 6–12 панелей, сверху ключевые числа, ниже детали; у каждой панели понятно, что «хорошо» и что «плохо». Всего 5 дашбордов, больше не нужно. Алерты важнее дашбордов: на график смотрят, когда уже есть повод. Все дашборды описываем в Terraform рядом с существующими (`infra/terraform/alerts/dashboards/*.json`, ресурсы в `dashboards.tf`).

| #   | Дашборд                   | Вопрос                                                | Статус                         |
| --- | ------------------------- | ----------------------------------------------------- | ------------------------------ |
| 1   | Service Health (RED)      | «Сайт и API работают нормально?»                      | есть «API Overview», расширить |
| 2   | Server & Kubernetes (USE) | «Хватает ли серверу на 4 ГБ ресурсов?»                | сделать                        |
| 3   | Dependencies              | «Что из Postgres, Redis, RabbitMQ, очередей сломано?» | сделано (очереди и RabbitMQ)   |
| 4   | Business / Product        | «Люди могут регистрироваться и платить?»              | сделано                        |
| 5   | Logs & Traces (отладка)   | «Что именно упало и почему?»                          | есть в PR 72                   |

**1. Service Health (расширить «API Overview»).** Сверху: доступность (Synthetic Monitoring), RPS, доля 5xx, p95. Ниже: топ медленных маршрутов, ошибки по маршрутам, p50, p95, p99. Добавить web: время ответа SSR и ошибки (после включения трейсов).

**2. Server & Kubernetes.** Память узла и подов против лимитов (api 384 Mi, после включения трейсов 512 Mi; Alloy), OOMKilled и перезапуски подов, CPU, диск (Postgres растёт), swap. Сначала посмотреть готовые приложения Grafana Cloud (Kubernetes Monitoring, интеграция Linux node) и взять из них; не импортировать тяжёлые community-дашборды: на Free лимит 10 тыс. активных серий.

**3. Dependencies.** Блок на каждую зависимость:

- Postgres: возраст последнего бэкапа (метрика уже есть, алерт `PostgresBackupStale`), `database_query_duration_seconds`, размер БД.
- Redis: `redis_cache_hits_misses`, память.
- RabbitMQ и BullMQ: глубина очередей (`email-queue`, `pdf-queue`, `payment-queue`), число упавших задач, возраст самой старой задачи. Главный индикатор «письма и PDF не уходят».

**4. Business / Product.** Регистрации и логины, успешные и неуспешные платежи, вебхуки Stripe (получено и ошибки), отправлено писем и SMS, ошибки провайдеров (Resend, Twilio), использование дневного лимита SMS. Важна «тишина»: платежи не падают, но их нет несколько часов.

**5. Logs & Traces.** Уже в PR 72: ошибки в логах, последние предупреждения и ошибки, трейсы с ошибками `hsd-api`, последние трейсы `hsd-web`.

### Каких метрик не хватало (сделано в PR `cc/obs-queue-metrics`, ждёт выката)

Метрики добавлены в код и инфраструктуру, дашборды и алерты по ним делаются отдельным PR после выката и проверки на живых данных.

| Метрика                                                              | Метки                                                                                                                                          | Что показывает                                                                                                                                                                      |
| -------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `bullmq_queue_waiting`, `bullmq_queue_active`, `bullmq_queue_failed` | `queue` (`email-queue`, `pdf-queue`, `payment-queue`)                                                                                          | глубина очереди, задачи в работе, набор упавших в Redis                                                                                                                             |
| `bullmq_queue_oldest_waiting_age_seconds`                            | `queue`                                                                                                                                        | возраст самой старой ожидающей задачи (0, если очередь пуста)                                                                                                                       |
| `bullmq_jobs_exhausted_total`                                        | `queue`                                                                                                                                        | задачи, исчерпавшие все попытки (`payment-queue` удаляет упавшие задачи из Redis, поэтому `bullmq_queue_failed` для неё всегда около 0)                                             |
| `user_registrations_total`                                           | `status` (`created`, `email_taken`)                                                                                                            | регистрации                                                                                                                                                                         |
| `payments_total`                                                     | `type` (`subscription_purchase`, `subscription_upgrade`, `one_time_purchase`), `status` (`succeeded`, `failed`)                                | обработка платежей по каждой попытке; `succeeded` включает идемпотентный повтор                                                                                                     |
| `stripe_webhook_events_total`                                        | `event_type` (4 обрабатываемых типа, `other`, `unknown`), `status` (`accepted`, `duplicate`, `ignored`, `invalid_signature`, `enqueue_failed`) | вебхуки Stripe                                                                                                                                                                      |
| `emails_total`                                                       | `provider` (`sendgrid`, `resend`), `status` (`sent`, `failed`)                                                                                 | письма, по каждой попытке отправки                                                                                                                                                  |
| `sms_total`                                                          | `provider` (`twilio`), `status` (`sent`, `failed`, `rate_limited`)                                                                             | коды по SMS                                                                                                                                                                         |
| `rabbitmq_*`, `process_*`                                            | `job="rabbitmq"`                                                                                                                               | плагин `rabbitmq_prometheus` (порт 15692), аннотации скрейпа в `infra/helm/deps/templates/rabbitmq.yaml`; метрики `erlang_vm_*` отбрасываются в `infra/helm/monitoring/values.yaml` |

Gauge'и очередей считаются в момент скрейпа `/metrics` (`QueueMetrics`); при недоступном Redis серии пропадают, а не застывают на старых значениях (для алертов использовать `absent(...)`). Метки закрыты списками, id пользователей, email, телефонов и id событий Stripe в метки не попадают.

Оценка серий (лимит Free 10 тыс.): API до 43 (практически 25–30), RabbitMQ порядка 150–200 после отбрасывания `erlang_vm_*`; всего около 250, то есть до 2.5% лимита. Проверка после выката: `count({job="rabbitmq"})` и `count({__name__=~"bullmq_.*|user_registrations_total|payments_total|stripe_webhook_events_total|emails_total|sms_total"})` в Explore.

Исходный список (для истории):

- метрики BullMQ: глубина, активные, упавшие, возраст самой старой задачи по каждой из очередей `email-queue`, `pdf-queue`, `payment-queue` (экспортёр или собственные gauge в `src/modules/metrics/metrics.service.ts`);
- бизнес-счётчики в `metrics.service.ts`: регистрации, платежи по статусам, вебхуки Stripe по статусам, письма и SMS по провайдерам и статусам. Метки только низкой кардинальности (статус, провайдер, тип события), без id пользователей;
- сбор метрик RabbitMQ: порт 15692 (плагин Prometheus) уже открыт, нужна аннотация скрейпа `k8s.grafana.com/scrape` в `infra/helm/deps` (проверить по `infra/helm/deps/templates` и NetworkPolicy `allow-monitoring`, которая сейчас пускает 15692 из `monitoring`);
- следить за лимитом Free (10 тыс. активных серий): после добавления метрик посмотреть число серий в Grafana Cloud.

Порядок: сначала метрики (backend, devops), затем дашборды 2–4 в Terraform, затем проверка на живых данных. Алерты на очереди, платежи и «тишину» делаются вместе с этими метриками (отдельный пункт, в `rules.tf`).

## Алерты (следующий этап)

Сейчас в `infra/terraform/alerts/rules.tf` 11 правил (доступность, 5xx, p95, поды, бэкап, диск, память узла, TLS) и один канал: письмо `email-owner` с группировкой по папке и `severity` (одна авария даёт одно письмо), повтор `critical` раз в 12 часов, `warning` и встроенные проверки Synthetic Monitoring раз в сутки (по анализу писем за 27.11–10.12 прежний повтор раз в 4 часа дал около 280 писем от четырёх правил). Прод выключается `terraform destroy` для экономии, поэтому в `infra/terraform/alerts` есть переключатель `prod_enabled` (пауза правил и mute timing для проверок Synthetic Monitoring на время простоя); порядок: `destroy` прода, затем `apply -var prod_enabled=false`; `apply` прода, затем (когда поды Ready) `apply` без переменной. Заведены ли правила в самой Grafana, проверяется в Alerting → Alert rules (папка `human-system-design (prod)`); применяются `terraform apply` в `infra/terraform/alerts`.

Сделано (PR `cc/alerts-runbooks`, 2026-12-10): `PodOOMKilled`, `PodMemoryNearLimit`, `PostgresVolumeAlmostFull`, `MetricsPipelineDown` (сторож на `up` kubelet, `no_data = Alerting`), `ApiErrorLogsSpike` (LogQL по `level >= 50`), аннотации `runbook_url` (на разделы `docs/runbooks.md`) и `dashboard_url` у api-алертов. Затем (PR `cc/alerts-queues-payments`): группа `queues` (`RabbitMQDown`, `RabbitMQNoConsumers`, `RabbitMQBacklog`, `QueueOldestJobTooOld`, `QueueJobsExhausted`) и группа `business` (`StripeWebhookEnqueueFailed`, `StripeWebhookInvalidSignature`, `PaymentsFailing`, `EmailSendFailing`, `SmsSendFailing`, `StripeWebhooksSilent`), дашборды `dependencies` и `business`. `StripeWebhooksSilent` выключено по умолчанию (`payments_silence_alert`), пока платежи не идут регулярно. Затем (PR `cc/alerts-telegram`): второй канал для `critical`, Telegram (`telegram-owner`). Затем (PR `cc/obs-limits-ssr-probes`): `WebSsrErrorLogs` (LogQL по логам контейнера `web`, группа `logs`), группа `limits` (`GrafanaCloudSeriesNearLimit`, `GrafanaCloudLogsNearLimit`, `GrafanaCloudTracesNearLimit`: 80% лимитов Free по метрикам источника `grafanacloud-usage`), дашборд `grafana-cloud-usage`, фильтр спанов проб k8s в Alloy `alloy-receiver`.

Доработки api к этим алертам (2026-12-10): (1) автопереподключение к RabbitMQ: после обрыва или недоступного брокера при старте `RabbitMQConnection` повторяет подключение с паузой 5, 10, 20, 30 с (потолок 30 с, лог первой неудачи и каждой 10-й), `RabbitMQService` после каждого подключения заново объявляет обменники, очереди, биндинги и регистрирует консьюмеров; ручной `rollout restart` после `RabbitMQDown` и `RabbitMQNoConsumers` больше не нужен; (2) инициализация меток счётчиков нулём при старте (`BusinessMetrics.onModuleInit`, `QueueMetrics.onModuleInit`): `increase()` видит первое событие после рестарта для `bullmq_jobs_exhausted_total`, `stripe_webhook_events_total`, `payments_total`, `user_registrations_total`, `emails_total`, `sms_total`; +41 серия из закрытых списков меток (около 2,7 тыс. из 10 тыс. активных серий Free становятся примерно 2,74 тыс.).

Что добавить (по убыванию пользы; правила пишутся вместе с метриками из раздела про дашборды):

- Очередь застряла: глубина и возраст самой старой задачи в `email-queue`, `pdf-queue`, `payment-queue`.
- Платежи и Stripe: доля ошибок вебхуков; «тишина» (нет успешных платежей N часов в рабочее время, порог подобрать по реальному трафику).
- OOMKilled и память api близка к лимиту (`container_memory_working_set_bytes` против limit), в том числе после поднятия лимита до 512 Mi.
- Заполнение тома Postgres (PVC, `kubelet_volume_stats_*`), а не только корня узла.
- Всплеск ошибок в логах (LogQL по `level >= 50`) после включения JSON-логов.
- Ошибки SSR в web: сделано (`WebSsrErrorLogs`, по логам: у web нет `/metrics`, а строк в логах мало, каждая значима).
- «Сторож» мониторинга: алерт на пропажу данных Alloy (`absent(...)` или `up == 0`), потому что правила с `no_data = OK` при пустом ответе молчат; сейчас пропажу ловит только `ApiDown`.
- Лимиты Free: сделано (`limits`, см. «Контроль лимитов Free»).

Доставка и качество алертов:

- ~~Для `critical` добавить второй канал~~ Сделано: Telegram (`telegram-owner` в `contact.tf`). `critical` уходит и на email, и в Telegram (два соседних маршрута по метке `severity`, первый с `continue = true`), `warning` и Synthetic Monitoring только на email; при `prod_enabled = false` Telegram глушится `prod-off`. Токен бота и chat_id вводит человек (`TF_VAR_telegram_bot_token`, `TF_VAR_telegram_chat_id`), в git их нет; порядок настройки в `infra/terraform/alerts/README.md`.
- В каждый алерт добавить аннотации `dashboard` (ссылка на дашборд) и `runbook` (ссылка на раздел `docs/runbooks.md`). Для этого расширить `dynamic "rule"` в `rules.tf` полем `annotations` из `locals`.
- Один раз проверить доставку: кнопка Test на контакте и учебный сбой (убить под api, убедиться, что письмо и push пришли и что после восстановления пришло «resolved»).
- Правило качества: алерт должен быть срочным, действенным и понятным; если на него нечего ответить, это панель дашборда, а не алерт.

## Runbooks

Файл `docs/runbooks.md` создан (раздел на каждый из 31 алерт, заголовок равен имени алерта, ссылка идёт в аннотацию `runbook_url`): по разделу на алерт, 5–10 строк. Что означает, как проверить (дашборд, команда `kubectl`, запрос в Loki/Tempo), типичные причины, что делать, когда эскалировать (для проекта с одним владельцем: когда откатывать релиз). Начать с критичных: `ApiDown`, `ApiHighErrorRate`, `SiteDown`, `PostgresBackupStale`, `PodRestartingOften`, очереди, платежи. Ссылки на разделы идут в аннотацию `runbook`.

## Контроль лимитов Free

Тариф Grafana Cloud Free: 10 тыс. активных серий метрик, 50 ГБ логов и 50 ГБ трейсов в месяц, хранение 14 дней. После включения трейсов и новых метрик (очереди, бизнес-счётчики, RabbitMQ):

Сделано (проверено на живых данных 2026-12-10, источник `grafanacloud-usage` доступен на Free, шаг метрик 1 минута):

- серии: `grafanacloud_instance_active_series` (текущее число) против `grafanacloud_org_metrics_included_series` (10000); на момент проверки около 3,2-3,4 тыс.;
- логи: `grafanacloud_org_logs_usage` (ГБ с начала расчётного месяца, обнуляется в его начале) против `grafanacloud_org_logs_included_usage` (50);
- трейсы: `grafanacloud_org_traces_usage` против `grafanacloud_org_traces_included_usage` (50);
- скорость приёма и потоки Loki для дашборда: `grafanacloud_logs_instance_bytes_received_per_second`, `grafanacloud_traces_instance_bytes_received_per_second`, `grafanacloud_logs_instance_active_streams`;
- алерты группы `limits` на 80% (`rules.tf`), дашборд `grafana-cloud-usage` (`infra/terraform/alerts/dashboards/grafana-usage.json`), runbooks в `docs/runbooks.md`. Источник данных правил задаётся `usage_datasource_uid` (по умолчанию `grafanacloud-usage`).

При росте: снизить `OTEL_TRACES_SAMPLER_ARG`, отфильтровать лишние серии в Alloy, сократить уровень логов (`LOG_LEVEL`). Уведомления об использовании в самом портале Grafana Cloud (Usage) можно дополнительно включить вручную.

Фильтр проб: `applicationObservability.traces.filters.span` в `infra/helm/monitoring/values.yaml` отбрасывает спаны `GET /api/healthz` (readiness-проба web раз в 10 секунд, роут `apps/web/app/api/healthz/route.ts`). Раньше проба ходила на `/`, kubelet шёл по редиректу на `/en`, и в Tempo попадали два трейса с рендером главной на каждую пробу (фильтр только по `/` оставлял `GET /en`). Страницы пользователей и проверки Synthetic Monitoring приходят на `/en` и сохраняются.

## SLO (опционально)

Один SLO на доступность (например, 99.5% успешных запросов за 30 дней по `http_requests_total`) и один на задержку (95% запросов быстрее 1 с). Алерт по скорости сжигания бюджета ошибок (быстрое и медленное окно) вместо россыпи порогов 5xx и p95. Делать после накопления данных хотя бы за 2–4 недели.

## Ошибки приложения (опционально)

Sentry или аналог для исключений в api и web: стектрейсы, группировка, релизы. Дополняет Grafana (логи и трейсы), не заменяет её. Решение отдельное (ещё один сервис, ключи, политика PII), в этот план не входит, пока пользователь не решит.

## Вне объёма (следующие этапы)

BullMQ-спаны и контекст через очереди; логи web в JSON; тюнинг сэмплинга трейсов после недели работы; браузерный RUM (Grafana Faro); трейсинг Traefik; алерты по логам и spanmetrics; exemplars метрик; tail-based сэмплинг; локальный стек в docker-compose; `traceId` в теле ошибок API (меняет контракт web↔api).

## Проверка

1. `pnpm --filter api typecheck lint:check test`, `pnpm --filter web typecheck test:run`, `pnpm lint`.
2. `helm template monitoring grafana/k8s-monitoring --version 4.6.2 -n monitoring -f infra/helm/monitoring/values.yaml`; `helm lint` и `helm template` для `infra/helm/app` (local и prod); `terraform fmt -check` и `validate` в `infra/terraform/alerts`.
3. `docker build` целей `prod` и `web`, запуск без endpoint, `/health` отвечает.
4. После деплоя (по команде человека): открыть страницу, найти трейс `hsd-web` в Tempo, проверить связку лог ↔ трейс, память Alloy-receiver и api.
