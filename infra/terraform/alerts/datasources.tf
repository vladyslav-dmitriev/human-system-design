# Собственные источники данных Loki и Tempo со связкой «лог ↔ трейс».
# Встроенные grafanacloud-logs и grafanacloud-traces provisioned и в интерфейсе не редактируются, поэтому derived field и
# trace to logs настраиваем на своих копиях. UID заданы явно (hsd-logs, hsd-traces), чтобы источники ссылались друг на друга
# без циклической зависимости в Terraform.
#
# Что получается:
#   - в логе API (JSON от pino) поле trace_id становится ссылкой, которая открывает трейс в Tempo;
#   - в трейсе кнопка «Logs for this trace» открывает логи подов app с этим trace_id;
#   - точка exemplar на панели задержки API (метка trace_id у бакета гистограммы) открывает трейс.
#   - у того же trace_id в логе есть ссылка «Найти в Sentry»: поиск проблем Sentry по тегу trace_id (docs/sentry.md).
#     Обратная ссылка, из события Sentry в Grafana, лежит в самом событии (контекст grafana).
#
# Доступ на чтение: Cloud access policy со скоупами metrics:read, logs:read и traces:read (токен в TF_VAR_cloud_read_token, только в окружении
# вашего терминала). Токен попадает в state (приватный бакет R2) в зашифрованном для Grafana виде secure_json_data.

resource "grafana_data_source" "loki" {
  type = "loki"
  name = "hsd-logs"
  uid  = "hsd-logs"
  url  = var.loki_url

  basic_auth_enabled  = true
  basic_auth_username = var.loki_user

  json_data_encoded = jsonencode({
    derivedFields = [
      {
        name            = "trace_id"
        matcherRegex    = "\"trace_id\":\"(\\w+)\""
        url             = "$${__value.raw}"
        datasourceUid   = "hsd-traces"
        urlDisplayLabel = "Открыть трейс"
      },
      {
        name            = "sentry"
        matcherRegex    = "\"trace_id\":\"(\\w+)\""
        url             = "${var.sentry_org_url}/issues/?project=-1&statsPeriod=14d&query=trace_id%3A$${__value.raw}"
        urlDisplayLabel = "Найти в Sentry"
      }
    ]
  })

  secure_json_data_encoded = jsonencode({
    basicAuthPassword = var.cloud_read_token
  })
}

resource "grafana_data_source" "tempo" {
  type = "tempo"
  name = "hsd-traces"
  uid  = "hsd-traces"
  url  = var.tempo_url

  basic_auth_enabled  = true
  basic_auth_username = var.tempo_user

  json_data_encoded = jsonencode({
    tracesToLogsV2 = {
      datasourceUid      = "hsd-logs"
      spanStartTimeShift = "-5m"
      spanEndTimeShift   = "5m"
      filterByTraceID    = false
      filterBySpanID     = false
      customQuery        = true
      query              = "{cluster=\"${var.cluster}\", namespace=\"app\"} |= \"$${__trace.traceId}\""
    }
  })

  secure_json_data_encoded = jsonencode({
    basicAuthPassword = var.cloud_read_token
  })
}

# Копия встроенного Prometheus (адрес и логин берём у него) с exemplars: в Prometheus стека метка trace_id у exemplar
# не связана с нашим Tempo, а встроенный источник в интерфейсе не редактируется. Используется панелями задержки,
# остальные панели и правила остаются на grafanacloud-prom.
data "grafana_data_source" "prometheus" {
  uid = var.prometheus_datasource_uid
}

resource "grafana_data_source" "prometheus" {
  type = "prometheus"
  name = "hsd-metrics"
  uid  = "hsd-metrics"
  url  = data.grafana_data_source.prometheus.url

  basic_auth_enabled  = true
  basic_auth_username = data.grafana_data_source.prometheus.basic_auth_username

  json_data_encoded = jsonencode({
    httpMethod = "POST"
    exemplarTraceIdDestinations = [
      {
        name          = "trace_id"
        datasourceUid = grafana_data_source.tempo.uid
      }
    ]
  })

  secure_json_data_encoded = jsonencode({
    basicAuthPassword = var.cloud_read_token
  })
}
