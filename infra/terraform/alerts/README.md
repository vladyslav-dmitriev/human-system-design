# Алерты Grafana (Terraform)

Правила алертов и получатель писем для стека Grafana Cloud. Отдельный корень Terraform со своим state (`prod/alerts.tfstate` в бакете R2): алерты можно менять, не трогая сервер.

Что здесь:

- `rules.tf`: папка и группы правил (`api`, `kubernetes`, `logs`, `limits`, `queues`, `business`, `uptime`, `node`, всего 31 правило, плюс проверки Synthetic Monitoring; у каждого аннотации `runbook_url` на `docs/runbooks.md`, у части ещё `dashboard_url`; правила по логам (`loki = true`) читают Loki, правила `limits` (`usage = true`) читают встроенный источник `grafanacloud-usage`, `var.usage_datasource_uid`). Запрос в Prometheus, затем `reduce last` и порог. Часть правил перенесена из старой заготовки kube-prometheus-stack (удалена).
- `dashboards.tf` и `dashboards/api-overview.json`: дашборд «Service Health (RED)» (uid `api-overview`: доступность, RPS, 5xx, p50/p95/p99, медленные маршруты, трейсы web, Redis, БД, память Node.js); `dashboards/server-k8s.json`: «Server & Kubernetes (USE)» (память, CPU, диск и сеть сервера, поды против лимитов, рестарты и OOMKilled).
- `dashboards/dependencies.json` и `dashboards/business.json`: дашборды «Dependencies: очереди и RabbitMQ» (BullMQ, RabbitMQ) и «Business: платежи, регистрации, письма» (счётчики api). Данные приходят после выката метрик из PR «метрики очередей»; бизнес-счётчики появляются после первого события. Правило `StripeWebhooksSilent` включается `-var payments_silence_alert=true`.
- `dashboards/grafana-usage.json`: дашборд «Grafana Cloud: лимиты Free» (активные серии, логи и трейсы за месяц против лимитов, скорость приёма). Алерты `GrafanaCloudSeriesNearLimit`, `GrafanaCloudLogsNearLimit`, `GrafanaCloudTracesNearLimit` срабатывают на 80% лимитов Free.
- `dashboards/api-logs-traces.json`: дашборд «API Logs & Traces» (ошибки в JSON-логах из Loki, поиск трейсов в Tempo). Источники `grafanacloud-logs` и `grafanacloud-traces` (стандартные uid Grafana Cloud, при другом uid поправьте JSON); данные появляются после включения трейсинга и JSON-логов, см. `docs/observability.md`.
- `datasources.tf`: собственные источники `hsd-logs` (Loki, derived field: `trace_id` в JSON-логе открывает трейс) и `hsd-traces` (Tempo, кнопка «Logs for this trace» ищет логи подов `app` по trace id). Встроенные `grafanacloud-*` в интерфейсе не редактируются, поэтому связка живёт на своих копиях. Нужен токен на чтение (см. ниже).
- `contact.tf`: контакты `email-owner` (письмо на `alert_email`) и `telegram-owner` (бот Telegram) и корневая политика уведомлений (группировка по папке и `severity`, повтор `critical` раз в 12 часов; вложенные маршруты: `warning` и встроенные проверки Synthetic Monitoring только на email и повторяются раз в сутки, `critical` уходит и на email, и в Telegram). Прод включается и выключается `terraform apply`/`destroy`, поэтому есть переменная `prod_enabled`: `terraform apply -var prod_enabled=false` после `destroy` ставит правила на паузу (`is_paused`) и глушит письма встроенных проверок Synthetic Monitoring (mute timing `prod-off`); `terraform apply` после подъёма прода и готовности подов возвращает всё обратно. Без этого пока прод выключен, приходят письма `ApiDown`, `SiteDown` и `ApiHealthDown` каждые 12 часов.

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
3. Токен на чтение для `datasources.tf`: Grafana Cloud -> Access Policies -> Create access policy (скоупы `metrics:read`, `logs:read` и `traces:read`) -> Add token. Он нужен Grafana, чтобы ходить в Prometheus, Loki и Tempo стека (свои источники `hsd-metrics`, `hsd-logs`, `hsd-traces`). Если политика уже есть без `metrics:read`, добавьте скоуп в неё: токен останется прежним.
4. Токены только в окружении этого окна терминала:
   ```bash
   export GRAFANA_AUTH=glsa_...              # токен service account
   export TF_VAR_cloud_read_token=glc_...    # токен чтения metrics:read, logs:read и traces:read
   read -rs TF_VAR_telegram_bot_token && export TF_VAR_telegram_bot_token   # токен бота (ввод скрыт)
   read -r TF_VAR_telegram_chat_id && export TF_VAR_telegram_chat_id        # chat_id
   export AWS_ACCESS_KEY_ID=...              # ключи R2 (state), как для остальных корней
   export AWS_SECRET_ACCESS_KEY=...
   terraform init -backend-config=backend.hcl
   terraform plan
   terraform apply
   ```

## Telegram для critical-алертов

Алерты с `severity = critical` приходят и письмом, и сообщением в Telegram (`warning` и встроенные проверки Synthetic Monitoring только письмом). Бота и чат создаёт человек, токен и chat_id в git не попадают.

1. В Telegram откройте @BotFather, команда `/newbot`, задайте имя и username. BotFather выдаст токен вида `123456:ABC...`.
2. Напишите своему боту любое сообщение (для группы: добавьте бота в группу и напишите в ней). Без этого бот не может писать первым.
3. Узнайте chat_id: откройте в браузере `https://api.telegram.org/bot<токен>/getUpdates` и найдите `"chat":{"id":...}`. Для личного чата это положительное число, для группы отрицательное (`-100...`). Не вставляйте токен в чаты, тикеты и PR.
4. Передайте переменные только в своём терминале (в историю они не попадут):
   ```bash
   read -rs TF_VAR_telegram_bot_token && export TF_VAR_telegram_bot_token
   read -r TF_VAR_telegram_chat_id && export TF_VAR_telegram_chat_id
   ```
5. `terraform plan` (ожидается: создаётся contact point `telegram-owner`, меняется notification policy), затем `terraform apply`.
6. Проверка: Grafana -> Alerting -> Contact points -> `telegram-owner` -> Test. Сообщение должно прийти в чат.

Маршрут Telegram глушится mute timing `prod-off` при `prod_enabled = false`, как и проверки Synthetic Monitoring. Если токен скомпрометирован, перевыпустите его в BotFather (`/revoke`) и повторите `apply` с новым значением.
