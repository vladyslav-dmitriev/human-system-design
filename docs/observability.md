# Трейсы и JSON-логи с traceId (OpenTelemetry → Alloy → Grafana Cloud)

Статус (2026-12-03): план утверждён, идёт реализация тремя PR (infra, api, web), включение на проде отдельным последним PR.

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

1. Grafana Cloud → стек → Tempo → Details: взять OTLP-эндпоинт Traces (вид `https://tempo-prod-NN-prod-<регион>.grafana.net:443`) и ID экземпляра Traces. Подставить эндпоинт в `destinations.grafana-cloud-traces.url` (сейчас в `values.yaml` стоит заглушка `tempo-prod-REPLACE-prod-REPLACE`).
2. Access policy: добавить токену скоуп `traces:write` (или выпустить новый).
3. `infra/scripts/seal-secrets.sh --grafana --force` в своём терминале (вводятся три ID и токен), закоммитить обновлённый `infra/k8s/monitoring/grafana-cloud.yaml`.
4. По желанию `terraform apply` в `infra/terraform/alerts` (дашборд «API Logs & Traces»).
5. В Grafana: derived field в источнике Loki (регулярка `"trace_id":"(\w+)"`, внутренняя ссылка на Tempo) и «Trace to logs» в источнике Tempo (фильтр по `trace_id`). Если встроенные источники Grafana Cloud не редактируются, создать собственные через `grafana_data_source` в Terraform.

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

## Вне объёма (следующие этапы)

BullMQ-спаны и контекст через очереди; логи web в JSON; браузерный RUM (Grafana Faro); трейсинг Traefik; алерты по логам и spanmetrics; exemplars метрик; tail-based сэмплинг; локальный стек в docker-compose; `traceId` в теле ошибок API (меняет контракт web↔api).

## Проверка

1. `pnpm --filter api typecheck lint:check test`, `pnpm --filter web typecheck test:run`, `pnpm lint`.
2. `helm template monitoring grafana/k8s-monitoring --version 4.6.2 -n monitoring -f infra/helm/monitoring/values.yaml`; `helm lint` и `helm template` для `infra/helm/app` (local и prod); `terraform fmt -check` и `validate` в `infra/terraform/alerts`.
3. `docker build` целей `prod` и `web`, запуск без endpoint, `/health` отвечает.
4. После деплоя (по команде человека): открыть страницу, найти трейс `hsd-web` в Tempo, проверить связку лог ↔ трейс, память Alloy-receiver и api.
