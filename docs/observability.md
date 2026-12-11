# Трейсы и JSON-логи с traceId (OpenTelemetry → Alloy → Grafana Cloud)

Статус (2026-12-11): план выполнен, всё работает в проде. Трейсы и JSON-логи включены для api и web, настроены связки лог ↔ трейс, 31 алерт в Grafana (почта и Telegram для `critical`), 6 дашбордов в Terraform (Service Health, Server & Kubernetes, API Logs & Traces, Dependencies, Business, Grafana Cloud usage), контроль лимитов Free, runbooks на каждый алерт. Открытые пункты собраны в разделе «Что осталось сделать»: применить два новых дашборда (Service Health, Server & Kubernetes), SLO после накопления данных, Sentry по решению владельца, учебный сбой для проверки доставки алертов. Пункты бывшего блока «Вне объёма» (очереди, JSON-логи web, сэмплинг, Faro, Traefik, exemplars, traceId в ошибках) сделаны в PR 120, 121, 123–127, их ручные шаги в разделе «Расширения».

## Цель

По одному traceId видеть путь запроса SSR → API → Postgres/Redis/внешние API и находить все логи этого запроса в Loki, а из лога открывать трейс. До этого были только метрики и логи подов (Alloy в Grafana Cloud). Не было трейсов, структурированных логов, связки «лог ↔ трейс» и телеметрии Next.js; теперь всё это есть.

## Решения

- Охват: API и web в проде. Локально и в CI телеметрия выключена (нет `OTEL_EXPORTER_OTLP_ENDPOINT`). Локальный стек Grafana в docker-compose не делаем.
- Логи API: `nestjs-pino`, JSON в stdout, Alloy уже собирает stdout подов в Loki. Инструментация OTel для pino добавляет в каждую запись `trace_id`, `span_id`, `trace_flags`.
- Трейсы: OTLP/HTTP (4318) от api и web на Alloy `alloy-receiver` (namespace `monitoring`), оттуда OTLP/gRPC в Grafana Cloud Traces (Tempo).
- API на CommonJS, поэтому ESM-loader для OTel не нужен: `src/tracing.ts` импортируется первой строкой `src/main.ts`. Инструментации подключаем явным списком (http, express, nestjs-core, pg, ioredis, undici, amqplib, pino), а не `auto-instrumentations-node` целиком: лимит памяти пода был 384 Mi (теперь 512 Mi).
- Prisma идёт через `@prisma/adapter-pg`, SQL-спаны даёт инструментация `pg`. Параметры SQL в спаны не пишем.
- Оговорка про охват: сквозной трейс получится для цепочки SSR (Next.js) → API → БД. Запросы, которые браузер шлёт в API напрямую через ingress, начинают трейс в Traefik (PR 126). Трейсинг из браузера не включаем: Faro собирает только Web Vitals.
- Расширения (PR 120, 121, 123–127): задачи BullMQ в трейсе запроса, JSON-логи web с `trace_id`, корневой спан Traefik, tail-сэмплинг в Alloy, exemplars на гистограмме задержки, `traceId` в теле ошибок API, Faro для Web Vitals. Подробности в разделе «Расширения».

## Поток данных

```
Browser ─▶ Traefik ─▶ web (Next SSR, @vercel/otel) ─traceparent─▶ api (NestJS, OTel SDK) ─job─▶ BullMQ worker
   │ Faro: Web Vitals            │ OTLP/HTTP :4318 (Traefik, web, api)                        │ pino JSON в stdout (api и web)
   ▼                             ▼
Grafana Cloud        Alloy alloy-receiver ─▶ Alloy traces-sampler (tail) ─ OTLP/gRPC ─▶ Grafana Cloud Traces (Tempo)
(Frontend Obs.)      stdout подов ─▶ Alloy alloy-logs ─▶ Grafana Cloud Logs (Loki)
Grafana: derived field в Loki (trace_id) ─▶ Tempo; «trace to logs» в Tempo ─▶ Loki; exemplar trace_id в hsd-metrics ─▶ Tempo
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
| `LOG_FORMAT`                  | `json` (JSON-логи сервера Next, без переменной логи текстовые)       | web      |
| `NEXT_PUBLIC_FARO_URL`        | адрес коллектора Faro (GitHub Variables, вшивается при сборке)       | web      |

Пустой `OTEL_EXPORTER_OTLP_ENDPOINT` или `OTEL_SDK_DISABLED=true` полностью выключает трейсинг; приложение стартует как раньше.

Включено в `values-prod.yaml` (PR 80, откат удалением переменных). Заодно `api.resources.limits.memory` поднят с 384Mi до 512Mi (SDK добавляет десятки МБ); память смотреть по `container_memory_working_set_bytes`, алерт `PodMemoryNearLimit`. Фактический блок:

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

## Что сделано

Выкатка закончена (2026-12-08 … 2026-12-11), все шаги смержены отдельными PR:

- Приёмник Alloy и destination traces, `tempo-username` в `seal-secrets.sh` (PR 72, реальный эндпоинт Tempo: PR 78).
- API: `src/tracing.ts`, `nestjs-pino`, `isTracingEnabled`, `console.*` заменены на Nest `Logger` (PR 79). Web: `instrumentation.ts` с `@vercel/otel` (PR 77).
- Включение на проде: OTEL-переменные и лимит памяти api 512Mi в `values-prod.yaml` (PR 80). Связки лог ↔ трейс через свои источники Grafana (PR 82).
- Метрики очередей и бизнес-счётчики, скрейп RabbitMQ (PR 88); алерты, runbooks, дашборды и Telegram (PR 84, 86, 94, 96, 98); алерты Free-лимитов и SSR web, фильтр проб (PR 100, 103); автопереподключение api к RabbitMQ (PR 99, проверено на проде, runbooks обновлены в PR 105).

## Что осталось сделать

1. Дашборд «Service Health (RED)» и «Server & Kubernetes (USE)» готовы в коде (PR 108); после мержа применить `terraform apply` в `infra/terraform/alerts` и проверить, что панели получают данные (особенно CPU по подам и сеть).
2. Учебный сбой для проверки доставки: убить под api, убедиться, что письмо и Telegram пришли и что после восстановления пришло «resolved» (раздел «Доставка и качество алертов»).
3. SLO по доступности и задержке, когда накопится 2–4 недели данных (раздел «SLO»).
4. Sentry: web в проде; api, связка с Grafana по `trace_id`, туннель и Replay готовы в коде, нужны DSN проекта `hsd-api` и `terraform apply` (раздел «Ошибки приложения», [docs/sentry.md](sentry.md)).
5. После мержа PR 120, 121, 123–127: ручные шаги из раздела «Расширения» (скоуп `metrics:read` и `terraform apply` для exemplars, приложение Faro и `NEXT_PUBLIC_FARO_URL`, проверка пода сэмплера).

## Ручные шаги (токены вводит человек)

Выполнены. Нужны заново только при смене токена, ID экземпляров или пересоздании стека Grafana Cloud: SealedSecret `grafana-cloud` лежит в git, а источники `hsd-logs` и `hsd-traces` живут в Grafana и создаются `terraform apply` в `infra/terraform/alerts`, поэтому при пересоздании сервера (`destroy` + `apply` основного корня) повторять их не нужно.

1. Grafana Cloud → стек → Tempo → Details: взять OTLP-эндпоинт Traces (вид `https://tempo-prod-NN-prod-<регион>.grafana.net:443`) и ID экземпляра Traces. Эндпоинт подставлен в `destinations.grafana-cloud-traces.url`: `https://tempo-prod-30-prod-us-east-3.grafana.net:443` (хост взят из источника `grafanacloud-traces`; если Tempo ответит 404 или отказом, сверить адрес на странице Details в портале).
2. Access policy: добавить токену скоуп `traces:write` (или выпустить новый).
3. `infra/scripts/seal-secrets.sh --grafana --force` в своём терминале (вводятся три ID и токен), закоммитить обновлённый `infra/k8s/monitoring/grafana-cloud.yaml`.
4. По желанию `terraform apply` в `infra/terraform/alerts` (дашборд «API Logs & Traces»).
5. Связки лог ↔ трейс: `infra/terraform/alerts/datasources.tf` создаёт свои источники `hsd-logs` (derived field `trace_id` → Tempo) и `hsd-traces` (trace to logs → Loki), потому что встроенные `grafanacloud-logs` и `grafanacloud-traces` provisioned и в интерфейсе не редактируются (проверено 2026-12-10). Перед `terraform apply` создать токен чтения (Cloud access policy со скоупами `metrics:read`, `logs:read` и `traces:read`; `metrics:read` нужен источнику `hsd-metrics` с exemplars) и передать его как `TF_VAR_cloud_read_token`; дашборд `api-logs-traces` переключён на `hsd-logs` и `hsd-traces`.

## Критерии приёмки

- В Grafana Explore (Tempo) виден трейс SSR-страницы: спан `hsd-web` → спан `hsd-api` с тем же traceId → спаны `pg`, `ioredis`, внешний HTTP.
- В Explore (Loki) логи API в JSON с `trace_id` и `span_id`; по `trace_id` из трейса находятся все логи запроса, из лога открывается трейс.
- `/health` и `/metrics` не порождают спанов и access-логов.
- В логах и спанах нет `Authorization`, cookie, `X-Internal-Secret`, тел запросов и параметров SQL.
- Без `OTEL_EXPORTER_OTLP_ENDPOINT` приложение стартует и работает как раньше (локально, CI, docker-smoke); недоступный Alloy не роняет API.
- Метрики, алерты и дашборд «Service Health» (uid `api-overview`) работают без изменений; `typecheck`, `lint`, тесты api и web, `helm.yml`, `terraform.yml`, `ci.yml` зелёные.
- Память пода api в пределах лимита после недели работы.

## Риски

- Память сервера: 8 ГБ (`cpx32`) на всё приложение, зависимости и мониторинг; приёмник и SDK добавляют нагрузку. Меры: лимит приёмника 256 Mi, явный список инструментаций, лимит api и web 512 Mi, алерты `PodMemoryNearLimit` и `NodeMemoryHigh`.
- Лимиты Free: трейсы 50 ГБ в месяц, хранение 14 дней. Объём режет tail-сэмплинг в Alloy (`sampling_percentage` в `infra/helm/monitoring/values.yaml`), `OTEL_TRACES_SAMPLER_ARG` остаётся 1.0.
- PII в логах и спанах: redact заголовков, без тел и параметров SQL, route вместо URL.
- Кардинальность: `trace_id` остаётся полем в JSON-строке, не лейблом Loki.
- Формат уровня в запросах дашборда: запросы в `api-logs-traces.json` рассчитаны на числовой `level` pino (50 = error, 40 = warn). Если логгер настроят на текстовые уровни, поправить запросы.
- Заголовок `X-Scope-OrgID` в экспортёре трейсов берётся из секрета (поле `tenantId` пустое): так же устроен destination логов; после первого выката убедиться, что Tempo принимает данные, при отказе задать `tenantId` или `extraHeaders`.

## Дашборды Grafana

Принцип: один дашборд отвечает на один вопрос, 6–12 панелей, сверху ключевые числа, ниже детали; у каждой панели понятно, что «хорошо» и что «плохо». Всего 5 дашбордов, больше не нужно. Алерты важнее дашбордов: на график смотрят, когда уже есть повод. Все дашборды описываем в Terraform рядом с существующими (`infra/terraform/alerts/dashboards/*.json`, ресурсы в `dashboards.tf`).

| #   | Дашборд                   | Вопрос                                                | Статус                       |
| --- | ------------------------- | ----------------------------------------------------- | ---------------------------- |
| 1   | Service Health (RED)      | «Сайт и API работают нормально?»                      | сделано (PR 108)             |
| 2   | Server & Kubernetes (USE) | «Хватает ли серверу ресурсов?»                        | сделано (PR 108)             |
| 3   | Dependencies              | «Что из Postgres, Redis, RabbitMQ, очередей сломано?» | сделано (очереди и RabbitMQ) |
| 4   | Business / Product        | «Люди могут регистрироваться и платить?»              | сделано                      |
| 5   | Logs & Traces (отладка)   | «Что именно упало и почему?»                          | сделано (PR 72)              |

**1. Service Health (RED), сделано (uid `api-overview`, ссылки алертов не менялись).** Сверху: доступность сайта и API (Synthetic Monitoring), RPS, доля 5xx, p95, ошибки SSR web за час. Ниже: RPS и 5xx по маршрутам, коды ответов, p50/p95/p99, p95 по маршрутам, топ-10 медленных маршрутов и маршрутов с ошибками, трейсы `hsd-web` (медленные и с ошибками) из Tempo, затем Redis, БД и память Node.js. У каждой панели в описании написано, что считать хорошим. У web нет метрик, поэтому «время ответа SSR» смотрим по трейсам.

**2. Server & Kubernetes (USE), сделано (uid `server-k8s`).** Сверху: память, CPU, диск и тома (PVC) в процентах, поды не готовы, рестарты за 24 часа. Ниже: память сервера, память контейнеров app против лимита (порог 90%, как у `PodMemoryNearLimit`), память и CPU по подам app и monitoring, рестарты и OOMKilled, заполнение томов, сеть. Своя сборка из метрик, которые уже есть в Grafana Cloud (готовые приложения и community-дашборды не импортируем: лимит Free 10 тыс. серий). Swap не выводим: метрик swap в проверенном наборе нет (на живых данных не смотрели). CPU по подам и сеть сервера не проверялись на живых данных до применения: если панель пустая, проверить, что метрика не отфильтрована чартом (`metricsTuning` в `infra/helm/monitoring/values.yaml`).

**3. Dependencies.** Блок на каждую зависимость:

- Postgres: возраст последнего бэкапа (метрика уже есть, алерт `PostgresBackupStale`), `database_query_duration_seconds`, размер БД.
- Redis: `redis_cache_hits_misses`, память.
- RabbitMQ и BullMQ: глубина очередей (`email-queue`, `pdf-queue`, `payment-queue`), число упавших задач, возраст самой старой задачи. Главный индикатор «письма и PDF не уходят».

**4. Business / Product.** Регистрации и логины, успешные и неуспешные платежи, вебхуки Stripe (получено и ошибки), отправлено писем и SMS, ошибки провайдеров (Resend, Twilio), использование дневного лимита SMS. Важна «тишина»: платежи не падают, но их нет несколько часов.

**5. Logs & Traces.** Уже в PR 72: ошибки в логах, последние предупреждения и ошибки, трейсы с ошибками `hsd-api`, последние трейсы `hsd-web`.

### Каких метрик не хватало (сделано в PR 88, выкачено)

Метрики добавлены в код и инфраструктуру и работают на проде. Дашборды `dependencies` и `business` и алерты по ним сделаны (PR 94).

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

Порядок был такой: сначала метрики (backend, devops), затем дашборды и алерты по ним в Terraform, затем проверка на живых данных. Остаётся из дашбордов только пункты 1 и 2 таблицы выше.

## Алерты

Сейчас в `infra/terraform/alerts/rules.tf` 31 правило (по группам: api, kubernetes, logs, queues, business, uptime, node, limits) и два канала: письмо `email-owner` для всех (плюс Telegram для `critical`, см. ниже) с группировкой по папке и `severity` (одна авария даёт одно письмо), повтор `critical` раз в 12 часов, `warning` и встроенные проверки Synthetic Monitoring раз в сутки (по анализу писем за 27.11–10.12 прежний повтор раз в 4 часа дал около 280 писем от четырёх правил). Прод выключается `terraform destroy` для экономии, поэтому в `infra/terraform/alerts` есть переключатель `prod_enabled` (пауза правил и mute timing для проверок Synthetic Monitoring на время простоя); порядок: `destroy` прода, затем `apply -var prod_enabled=false`; `apply` прода, затем (когда поды Ready) `apply` без переменной. Заведены ли правила в самой Grafana, проверяется в Alerting → Alert rules (папка `human-system-design (prod)`); применяются `terraform apply` в `infra/terraform/alerts`.

Сделано (PR `cc/alerts-runbooks`, 2026-12-10): `PodOOMKilled`, `PodMemoryNearLimit`, `PostgresVolumeAlmostFull`, `MetricsPipelineDown` (сторож на `up` kubelet, `no_data = Alerting`), `ApiErrorLogsSpike` (LogQL по `level >= 50`), аннотации `runbook_url` (на разделы `docs/runbooks.md`) и `dashboard_url` у api-алертов. Затем (PR `cc/alerts-queues-payments`): группа `queues` (`RabbitMQDown`, `RabbitMQNoConsumers`, `RabbitMQBacklog`, `QueueOldestJobTooOld`, `QueueJobsExhausted`) и группа `business` (`StripeWebhookEnqueueFailed`, `StripeWebhookInvalidSignature`, `PaymentsFailing`, `EmailSendFailing`, `SmsSendFailing`, `StripeWebhooksSilent`), дашборды `dependencies` и `business`. `StripeWebhooksSilent` выключено по умолчанию (`payments_silence_alert`), пока платежи не идут регулярно. Затем (PR `cc/alerts-telegram`): второй канал для `critical`, Telegram (`telegram-owner`). Затем (PR `cc/obs-limits-ssr-probes`): `WebSsrErrorLogs` (LogQL по логам контейнера `web`, группа `logs`), группа `limits` (`GrafanaCloudSeriesNearLimit`, `GrafanaCloudLogsNearLimit`, `GrafanaCloudTracesNearLimit`: 80% лимитов Free по метрикам источника `grafanacloud-usage`), дашборд `grafana-cloud-usage`, фильтр спанов проб k8s в Alloy `alloy-receiver`.

Доработки api к этим алертам (2026-12-10, PR 99): (1) автопереподключение к RabbitMQ: после обрыва или недоступного брокера при старте `RabbitMQConnection` повторяет подключение с паузой 5, 10, 20, 30 с (потолок 30 с, лог первой неудачи и каждой 10-й), `RabbitMQService` после каждого подключения заново объявляет обменники, очереди, биндинги и регистрирует консьюмеров; ручной `rollout restart` после `RabbitMQDown` и `RabbitMQNoConsumers` больше не нужен (проверено остановкой брокера на проде 2026-12-11, runbooks обновлены в PR 105); (2) инициализация меток счётчиков нулём при старте (`BusinessMetrics.onModuleInit`, `QueueMetrics.onModuleInit`): `increase()` видит первое событие после рестарта для `bullmq_jobs_exhausted_total`, `stripe_webhook_events_total`, `payments_total`, `user_registrations_total`, `emails_total`, `sms_total`; +41 серия из закрытых списков меток (около 2,7 тыс. из 10 тыс. активных серий Free становятся примерно 2,74 тыс.).

Первоначальный список правил (всё из него сделано, оставлен для истории):

- ~~Очередь застряла~~ сделано (`queues`): глубина и возраст самой старой задачи в `email-queue`, `pdf-queue`, `payment-queue`.
- ~~Платежи и Stripe~~ сделано (`business`): доля ошибок вебхуков; «тишина» (нет успешных платежей N часов в рабочее время, порог подобрать по реальному трафику).
- ~~OOMKilled и память близка к лимиту~~ сделано (`PodOOMKilled`, `PodMemoryNearLimit`).
- ~~Заполнение тома Postgres~~ сделано (`PostgresVolumeAlmostFull`).
- ~~Всплеск ошибок в логах~~ сделано (`ApiErrorLogsSpike`).
- Ошибки SSR в web: сделано (`WebSsrErrorLogs`, по логам: у web нет `/metrics`, а строк в логах мало, каждая значима).
- ~~«Сторож» мониторинга~~ сделано (`MetricsPipelineDown`, `no_data = Alerting`).
- Лимиты Free: сделано (`limits`, см. «Контроль лимитов Free»).

Доставка и качество алертов:

- ~~Для `critical` добавить второй канал~~ Сделано: Telegram (`telegram-owner` в `contact.tf`). `critical` уходит и на email, и в Telegram (два соседних маршрута по метке `severity`, первый с `continue = true`), `warning` и Synthetic Monitoring только на email; при `prod_enabled = false` Telegram глушится `prod-off`. Токен бота и chat_id вводит человек (`TF_VAR_telegram_bot_token`, `TF_VAR_telegram_chat_id`), в git их нет; порядок настройки в `infra/terraform/alerts/README.md`.
- ~~Аннотации `dashboard_url` и `runbook_url` в алертах~~ сделано (PR 86).
- Один раз проверить доставку: кнопка Test на контактах (Telegram настроен и работает) и учебный сбой (убить под api, убедиться, что письмо и Telegram пришли и что после восстановления пришло «resolved»). **Открыто:** учебный сбой в git и доках не зафиксирован.
- Правило качества: алерт должен быть срочным, действенным и понятным; если на него нечего ответить, это панель дашборда, а не алерт.

## Runbooks

Файл `docs/runbooks.md` готов: раздел на каждый из 31 алерт, заголовок равен имени алерта, ссылка идёт в аннотацию `runbook_url`. В разделе: что означает алерт, как проверить (дашборд, команда `kubectl`, запрос в Loki/Tempo), типичные причины, что делать, когда эскалировать (для проекта с одним владельцем: когда откатывать релиз). При добавлении правила в `rules.tf` добавляйте и раздел в runbooks.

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

## Ошибки приложения

Решено (2026-12-11): Sentry для ошибок браузера, сервера web и 5xx api, регион EU, без трейсов Sentry. Серверные события несут `trace_id` из OpenTelemetry и ссылки на трейс и логи в Grafana, в логах Loki есть ссылка «Найти в Sentry». Браузер шлёт через туннель на свой домен, Session Replay только при ошибке и с маскированием. Дополняет Grafana, не заменяет её. Ручные шаги и проверка в [docs/sentry.md](sentry.md).

## Расширения (бывший блок «Вне объёма», PR 120, 121, 123–127)

Решения приняты 2026-12-11: tail-сэмплинг в Alloy вместо снижения головного сэмплера, Faro только для Web Vitals реальных пользователей (ошибки JS остаются в Sentry, трейс начинается в Traefik), `traceId` в теле ошибки с показом пользователю на 5xx, по PR на пункт.

| Пункт                                 | PR  | Где                                                                    | После мержа                                                                   |
| ------------------------------------- | --- | ---------------------------------------------------------------------- | ----------------------------------------------------------------------------- |
| Спаны BullMQ и контекст через очереди | 120 | `apps/api/src/utils/queue-telemetry.ts`                                | ничего: включается вместе с трейсингом                                        |
| `traceId` в теле ошибок API           | 121 | фильтр `AllExceptionsFilter`, web: `getApiError`, `useApiErrorMessage` | проверить код ошибки в тосте на 5xx                                           |
| Exemplars метрик                      | 123 | api: `/metrics` в OpenMetrics; Terraform: источник `hsd-metrics`       | скоуп `metrics:read` токену чтения, `terraform apply`                         |
| JSON-логи web                         | 124 | `apps/web/shared/lib/json-console.ts`, `LOG_FORMAT: json`              | ничего: деплой web                                                            |
| Тюнинг и tail-based сэмплинг          | 125 | `infra/helm/monitoring/values.yaml`                                    | под `monitoring-grafana-cloud-traces-sampler` Ready, объём трейсов падает     |
| Трейсинг Traefik                      | 126 | `infra/k8s/traefik/helmchartconfig.yaml`                               | в трейсе страницы корень `hsd-traefik`                                        |
| Faro (Web Vitals)                     | 127 | `apps/web/shared/lib/faro.ts`                                          | создать приложение Frontend Observability, `NEXT_PUBLIC_FARO_URL` в Variables |

**Очереди.** Адаптер интерфейса `telemetry` BullMQ 5 поверх `@opentelemetry/api`: задача несёт `traceparent`, поэтому `add <queue>.<job>` → `process <queue>` → спаны Postgres и Redis внутри обработчика лежат в трейсе запроса. Служебные операции воркера (опрос `getNextJob`, проверка зависших задач) трейсятся только внутри существующего трейса, иначе каждые несколько секунд появлялся бы пустой трейс. Упавшая задача помечает спан ошибкой.

**`traceId` в ошибках.** Тело ошибки API: `{ statusCode, message, error, code, traceId? }`, поле есть только при включённом трейсинге. web показывает его только у 5xx («Код ошибки: …») и пишет breadcrumb в Sentry. По коду из обращения пользователя трейс ищется в Tempo, логи по нему в Loki.

**Exemplars.** `/metrics` api отдаётся в формате OpenMetrics, у бакетов `http_request_duration_seconds` есть exemplar `trace_id` (только у записанных трейсов). Из-за требований OpenMetrics `redis_cache_hits_misses` переименован в `redis_cache_hits_misses_total`. Встроенный `grafanacloud-prom` не редактируется, поэтому панели задержки дашборда Service Health ходят в свой источник `hsd-metrics` (exemplar `trace_id` → `hsd-traces`).

**JSON-логи web.** При `LOG_FORMAT=json` `instrumentation.ts` заменяет `console.*` на одну JSON-строку в формате pino (`level`, `time`, `msg`, `trace_id`, `span_id`, `trace_flags`), стек ошибки остаётся в `msg` одной строкой. Несколько строк старта сервера печатаются до `register()` и остаются текстом. Алерт `WebSsrErrorLogs` не менялся: его регулярка срабатывает и на JSON-строку.

**Сэмплинг.** Приложения и Traefik пишут 100%, решение принимает отдельный Alloy-сэмплер после сборки трейса (ожидание 15 с, кэш решений для поздних спанов). Сохраняется трейс с ошибкой, дольше 1 с или из 25% остальных. Долю менять `sampling_percentage`, выключить `processors.tailSampling.enabled: false`. Exemplar или `traceId` ошибки 4xx могут указывать на отброшенный трейс; ошибки и медленные запросы сохраняются всегда.

**Traefik.** OTLP/HTTP на `alloy-receiver`, `serviceName: hsd-traefik`, `sampleRate: 1.0`. Traefik стал корнем трейса: видно время на краю до спанов web и api. Query-параметры маскируются, заголовки не пишем.

**Faro.** Нужен для Web Vitals реальных пользователей (LCP, INP, CLS, FCP, TTFB по страницам в Grafana Cloud → Frontend Observability). Включается `NEXT_PUBLIC_FARO_URL` при сборке, модуль грузится отдельным чанком. Собираем только Web Vitals и сессию (во вкладке, без cookie); ошибки JS и консоль остаются в Sentry, трейсинг из браузера не включаем. Перед отправкой из всех URL вырезаются query и hash. Если понадобится трейс от браузера, добавляется `@grafana/faro-web-tracing` с `traceparent` только на origin API.

Остаются вне объёма: spanmetrics (метрики из спанов; HTTP-метрики уже есть в prom-client) и локальный стек в docker-compose.

## Проверка

1. `pnpm --filter api typecheck lint:check test`, `pnpm --filter web typecheck test:run`, `pnpm lint`.
2. `helm template monitoring grafana/k8s-monitoring --version 4.6.2 -n monitoring -f infra/helm/monitoring/values.yaml`; `helm lint` и `helm template` для `infra/helm/app` (local и prod); `terraform fmt -check` и `validate` в `infra/terraform/alerts`.
3. `docker build` целей `prod` и `web`, запуск без endpoint, `/health` отвечает.
4. После деплоя (по команде человека): открыть страницу, найти трейс `hsd-web` в Tempo, проверить связку лог ↔ трейс, память Alloy-receiver и api.
