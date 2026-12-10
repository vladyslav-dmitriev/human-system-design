# Алерты Grafana (Terraform)

Правила алертов и получатель писем для стека Grafana Cloud. Отдельный корень Terraform со своим state (`prod/alerts.tfstate` в бакете R2): алерты можно менять, не трогая сервер.

Что здесь:

- `rules.tf`: папка и группы правил (`api`, `kubernetes`, `logs`, `queues`, `business`, `uptime`, `node`, всего 27 правил, плюс проверки Synthetic Monitoring; у каждого аннотации `runbook_url` на `docs/runbooks.md`, у api-правил ещё `dashboard_url`; правило по логам читает Loki). Запрос в Prometheus, затем `reduce last` и порог. Часть правил перенесена из старой заготовки kube-prometheus-stack (удалена).
- `dashboards.tf` и `dashboards/api-overview.json`: дашборд «API Overview» (запросы, 5xx, p95, Redis, БД, память Node.js).
- `dashboards/dependencies.json` и `dashboards/business.json`: дашборды «Dependencies: очереди и RabbitMQ» (BullMQ, RabbitMQ) и «Business: платежи, регистрации, письма» (счётчики api). Данные приходят после выката метрик из PR «метрики очередей»; бизнес-счётчики появляются после первого события. Правило `StripeWebhooksSilent` включается `-var payments_silence_alert=true`.
- `dashboards/api-logs-traces.json`: дашборд «API Logs & Traces» (ошибки в JSON-логах из Loki, поиск трейсов в Tempo). Источники `grafanacloud-logs` и `grafanacloud-traces` (стандартные uid Grafana Cloud, при другом uid поправьте JSON); данные появляются после включения трейсинга и JSON-логов, см. `docs/observability.md`.
- `datasources.tf`: собственные источники `hsd-logs` (Loki, derived field: `trace_id` в JSON-логе открывает трейс) и `hsd-traces` (Tempo, кнопка «Logs for this trace» ищет логи подов `app` по trace id). Встроенные `grafanacloud-*` в интерфейсе не редактируются, поэтому связка живёт на своих копиях. Нужен токен на чтение (см. ниже).
- `contact.tf`: контакт `email-owner` (письмо на `alert_email`) и корневая политика уведомлений (группировка по папке и `severity`, повтор `critical` раз в 12 часов; вложенные маршруты: `warning` и встроенные проверки Synthetic Monitoring повторяются раз в сутки). Прод включается и выключается `terraform apply`/`destroy`, поэтому есть переменная `prod_enabled`: `terraform apply -var prod_enabled=false` после `destroy` ставит правила на паузу (`is_paused`) и глушит письма встроенных проверок Synthetic Monitoring (mute timing `prod-off`); `terraform apply` после подъёма прода и готовности подов возвращает всё обратно. Без этого пока прод выключен, приходят письма `ApiDown`, `SiteDown` и `ApiHealthDown` каждые 12 часов.

Правила: `ApiDown`, `ApiHighErrorRate`, `ApiHighLatencyP95`, `PodNotReady`, `PodRestartingOften`, `PostgresBackupStale`, `SiteDown`, `ApiHealthDown`, `TlsCertificateExpiresSoon`, `NodeDiskAlmostFull`, `NodeMemoryHigh`.

Правила группы `uptime` читают метрики Grafana Synthetic Monitoring (`probe_success`, `probe_ssl_earliest_cert_expiry`). Сами проверки (HTTP, 3 точки Frankfurt/London/Paris, раз в 5 минут, около 52 тыс. запусков в месяц из 100 тыс. бесплатных) созданы в интерфейсе Grafana: Testing & synthetics -> Synthetics: `hsd-web` (`https://app.vladyslavdmitriev.com/en`) и `hsd-api` (`https://app.vladyslavdmitriev.com/api/health`). Если их удалить или переименовать job, правила замолчат (`no_data = OK`).

## Применение (в вашем терминале)

1. В Grafana: Administration -> Users and access -> Service accounts -> Add service account (роль Admin), Add token. Токен покажут один раз.
2. Подготовьте файлы (оба в .gitignore):
   ```bash
   cd infra/terraform/alerts
   cp backend.hcl.example backend.hcl        # подставьте endpoint R2 как в ../backend.hcl, ключ уже prod/alerts.tfstate
   cp terraform.tfvars.example terraform.tfvars   # впишите alert_email
   ```
3. Токен на чтение для `datasources.tf`: Grafana Cloud -> Access Policies -> Create access policy (скоупы `logs:read` и `traces:read`) -> Add token. Он нужен Grafana, чтобы ходить в Loki и Tempo стека.
4. Токены только в окружении этого окна терминала:
   ```bash
   export GRAFANA_AUTH=glsa_...              # токен service account
   export TF_VAR_cloud_read_token=glc_...    # токен чтения logs:read и traces:read
   export AWS_ACCESS_KEY_ID=...              # ключи R2 (state), как для остальных корней
   export AWS_SECRET_ACCESS_KEY=...
   terraform init -backend-config=backend.hcl
   terraform plan
   terraform apply
   ```
