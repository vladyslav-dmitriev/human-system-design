# Дашборд «API Overview»: запросы в секунду, доля 5xx, p95 по маршрутам, кэш Redis, запросы к БД, память Node.js.
# Перенесён из старой заготовки kube-prometheus-stack; источник данных теперь Prometheus Grafana Cloud.
resource "grafana_dashboard" "api_overview" {
  folder      = grafana_folder.hsd.uid
  config_json = file("${path.module}/dashboards/api-overview.json")
  overwrite   = true
}

# Дашборд «API Logs & Traces»: ошибки в логах (Loki, JSON-логи pino) и поиск трейсов (Tempo, TraceQL).
# Источники hsd-logs и hsd-traces создаёт datasources.tf (со связкой лог ↔ трейс), поэтому дашборд зависит от них.
resource "grafana_dashboard" "api_logs_traces" {
  folder      = grafana_folder.hsd.uid
  config_json = file("${path.module}/dashboards/api-logs-traces.json")
  overwrite   = true

  depends_on = [grafana_data_source.loki, grafana_data_source.tempo]
}

# Дашборд «Dependencies»: очереди BullMQ и RabbitMQ (глубина, возраст задач, консьюмеры, память).
resource "grafana_dashboard" "dependencies" {
  folder      = grafana_folder.hsd.uid
  config_json = file("${path.module}/dashboards/dependencies.json")
  overwrite   = true
}

# Дашборд «Business»: регистрации, платежи, вебхуки Stripe, письма и SMS.
resource "grafana_dashboard" "business" {
  folder      = grafana_folder.hsd.uid
  config_json = file("${path.module}/dashboards/business.json")
  overwrite   = true
}
