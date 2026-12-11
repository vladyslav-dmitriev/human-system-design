# Дашборд «Service Health (RED)» (uid остался api-overview, на него ведут ссылки алертов): доступность, RPS, доля 5xx,
# p50/p95/p99, медленные и ошибочные маршруты, трейсы web, кэш Redis, запросы к БД, память Node.js.
# Источники: Prometheus Grafana Cloud, Loki и Tempo (hsd-logs, hsd-traces из datasources.tf); панели задержки на hsd-metrics (exemplars).
resource "grafana_dashboard" "api_overview" {
  folder      = grafana_folder.hsd.uid
  config_json = file("${path.module}/dashboards/api-overview.json")
  overwrite   = true

  depends_on = [grafana_data_source.loki, grafana_data_source.tempo, grafana_data_source.prometheus]
}

# Дашборд «Server & Kubernetes (USE)»: память, CPU, диск и сеть сервера, память и CPU подов против лимитов, рестарты и OOMKilled.
resource "grafana_dashboard" "server_k8s" {
  folder      = grafana_folder.hsd.uid
  config_json = file("${path.module}/dashboards/server-k8s.json")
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

# Дашборд «Grafana Cloud: лимиты Free»: активные серии, логи и трейсы за месяц против лимитов тарифа.
# Источник grafanacloud-usage встроенный, метрики grafanacloud_* появляются в нём сами.
resource "grafana_dashboard" "grafana_cloud_usage" {
  folder      = grafana_folder.hsd.uid
  config_json = file("${path.module}/dashboards/grafana-usage.json")
  overwrite   = true
}
