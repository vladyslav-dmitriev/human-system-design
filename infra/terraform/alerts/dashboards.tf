# Дашборд «API Overview»: запросы в секунду, доля 5xx, p95 по маршрутам, кэш Redis, запросы к БД, память Node.js.
# Перенесён из старой заготовки kube-prometheus-stack; источник данных теперь Prometheus Grafana Cloud.
resource "grafana_dashboard" "api_overview" {
  folder      = grafana_folder.hsd.uid
  config_json = file("${path.module}/dashboards/api-overview.json")
  overwrite   = true
}

# Дашборд «API Logs & Traces»: ошибки в логах (Loki, JSON-логи pino) и поиск трейсов (Tempo, TraceQL).
# UID источников данных стандартные для Grafana Cloud (grafanacloud-logs, grafanacloud-traces): если у стека другие, поправьте в JSON.
resource "grafana_dashboard" "api_logs_traces" {
  folder      = grafana_folder.hsd.uid
  config_json = file("${path.module}/dashboards/api-logs-traces.json")
  overwrite   = true
}
