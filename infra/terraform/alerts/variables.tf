variable "grafana_url" {
  description = "Адрес стека Grafana Cloud."
  type        = string
  default     = "https://playfullion1717.grafana.net"
}

variable "alert_email" {
  description = "Почта, на которую приходят алерты. Не коммитим: задайте в terraform.tfvars (он в .gitignore)."
  type        = string
}

variable "prometheus_datasource_uid" {
  description = "UID источника данных Prometheus стека Grafana Cloud."
  type        = string
  default     = "grafanacloud-prom"
}

variable "cluster" {
  description = "Значение метки cluster, которое Alloy ставит на все метрики (cluster.name в infra/helm/monitoring/values.yaml)."
  type        = string
  default     = "hsd-prod"
}

variable "cloud_read_token" {
  description = "Токен Grafana Cloud со скоупами metrics:read, logs:read и traces:read для собственных источников Prometheus, Loki и Tempo (datasources.tf). Не коммитим: TF_VAR_cloud_read_token в окружении терминала."
  type        = string
  sensitive   = true
}

variable "sentry_org_url" {
  description = "Адрес организации Sentry (docs/sentry.md): из лога со trace_id открывается поиск проблем по этому трейсу."
  type        = string
  default     = "https://demoproject-co.sentry.io"
}

variable "loki_url" {
  description = "Публичный адрес Loki стека Grafana Cloud."
  type        = string
  default     = "https://logs-prod-042.grafana.net"
}

variable "loki_user" {
  description = "ID экземпляра Loki (логин basic auth)."
  type        = string
  default     = "1646339"
}

variable "tempo_url" {
  description = "Публичный адрес Tempo стека Grafana Cloud (с суффиксом /tempo)."
  type        = string
  default     = "https://tempo-prod-30-prod-us-east-3.grafana.net/tempo"
}

variable "tempo_user" {
  description = "ID экземпляра Traces (логин basic auth)."
  type        = string
  default     = "1640640"
}

variable "prod_enabled" {
  description = "Поднят ли прод. false на время, пока прод выключен (terraform destroy в infra/terraform): правила ставятся на паузу, письма от встроенных проверок Synthetic Monitoring глушатся. true после terraform apply прода, когда поды уже Ready."
  type        = bool
  default     = true
}

variable "loki_datasource_uid" {
  description = "UID встроенного источника Loki Grafana Cloud для правил по логам."
  type        = string
  default     = "grafanacloud-logs"
}

variable "payments_silence_alert" {
  description = "Включить правило StripeWebhooksSilent (нет вебхуков Stripe 7 дней). Включайте, когда платежи идут регулярно."
  type        = bool
  default     = false
}

variable "telegram_bot_token" {
  description = "Токен Telegram-бота (BotFather) для critical-алертов. Не коммитим: TF_VAR_telegram_bot_token в окружении терминала (read -rs)."
  type        = string
  sensitive   = true
}

variable "telegram_chat_id" {
  description = "ID чата Telegram, куда бот шлёт critical-алерты (число, у групп с минусом). Не коммитим: TF_VAR_telegram_chat_id в окружении терминала."
  type        = string
}

variable "usage_datasource_uid" {
  description = "UID встроенного источника grafanacloud-usage (метрики grafanacloud_* об использовании лимитов Free) для правил группы limits."
  type        = string
  default     = "grafanacloud-usage"
}
