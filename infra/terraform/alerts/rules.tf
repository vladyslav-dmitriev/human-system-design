# Правила алертов Grafana (Grafana-managed alerting) на метрики из Prometheus стека Grafana Cloud.
# Часть правил перенесена из старой заготовки kube-prometheus-stack (PrometheusRule api-alerts), которая удалена из репозитория.
# Запрос возвращает число (или ничего), условие после него: op/threshold. Пустой ответ (no_data) для «пропавших»
# метрик считается тревогой (no_data = "Alerting"), для остальных правил нормой (no_data = "OK").

locals {
  c = var.cluster

  rules = {
    api = {
      interval = 60
      items = [
        {
          name      = "ApiDown"
          dashboard = "api-overview"
          summary   = "api не отдаёт метрики: под не работает или недоступен"
          expr      = "max(up{cluster=\"${local.c}\", job=\"app\"})"
          op        = "lt"
          threshold = 1
          for       = "3m"
          severity  = "critical"
          no_data   = "Alerting"
        },
        {
          name      = "ApiHighErrorRate"
          dashboard = "api-overview"
          summary   = "api: доля ответов 5xx выше 5% за 5 минут"
          expr      = "sum(rate(http_requests_total{cluster=\"${local.c}\", status=~\"5..\"}[5m])) / sum(rate(http_requests_total{cluster=\"${local.c}\"}[5m]))"
          op        = "gt"
          threshold = 0.05
          for       = "5m"
          severity  = "critical"
          no_data   = "OK"
        },
        {
          name      = "ApiHighLatencyP95"
          dashboard = "api-overview"
          summary   = "api: p95 времени ответа выше 1 секунды (10 минут)"
          expr      = "histogram_quantile(0.95, sum by (le) (rate(http_request_duration_seconds_bucket{cluster=\"${local.c}\"}[5m])))"
          op        = "gt"
          threshold = 1
          for       = "10m"
          severity  = "warning"
          no_data   = "OK"
        },
      ]
    }

    kubernetes = {
      interval = 60
      items = [
        {
          name      = "PodNotReady"
          dashboard = "server-k8s"
          summary   = "В namespace app есть под, который не готов принимать трафик (5 минут)"
          expr      = "sum(kube_pod_status_ready{cluster=\"${local.c}\", namespace=\"app\", condition=\"false\"})"
          op        = "gt"
          threshold = 0
          for       = "5m"
          severity  = "critical"
          no_data   = "OK"
        },
        {
          name      = "PodRestartingOften"
          dashboard = "server-k8s"
          summary   = "Под в namespace app перезапустился больше 3 раз за 15 минут (CrashLoop)"
          expr      = "max(increase(kube_pod_container_status_restarts_total{cluster=\"${local.c}\", namespace=\"app\"}[15m]))"
          op        = "gt"
          threshold = 3
          for       = "0s"
          severity  = "critical"
          no_data   = "OK"
        },
        {
          name      = "PostgresBackupStale"
          summary   = "Последний успешный бэкап Postgres в R2 был больше 36 часов назад"
          expr      = "time() - max(kube_cronjob_status_last_successful_time{cluster=\"${local.c}\", namespace=\"app\", cronjob=\"postgres-backup\"})"
          op        = "gt"
          threshold = 129600
          for       = "0s"
          severity  = "critical"
          # метрики нет, пока CronJob ни разу не отработал (первые сутки после пересоздания сервера): это не тревога
          no_data = "OK"
        },
        {
          name      = "PodOOMKilled"
          dashboard = "server-k8s"
          summary   = "Контейнер в namespace app убит по памяти (OOMKilled) и перезапустился за последние 10 минут: поднять лимит или искать утечку"
          expr      = "sum(kube_pod_container_status_last_terminated_reason{cluster=\"${local.c}\", namespace=\"app\", reason=\"OOMKilled\"} * on(namespace, pod, container) group_left() (increase(kube_pod_container_status_restarts_total{cluster=\"${local.c}\", namespace=\"app\"}[10m]) > 0))"
          op        = "gt"
          threshold = 0
          for       = "0s"
          severity  = "critical"
          no_data   = "OK"
        },
        {
          name      = "PodMemoryNearLimit"
          dashboard = "server-k8s"
          summary   = "Контейнер в namespace app использует больше 90% своего лимита памяти (10 минут): скоро OOMKilled"
          expr      = "max(max by (namespace, pod, container) (container_memory_working_set_bytes{cluster=\"${local.c}\", namespace=\"app\", container!=\"\", container!=\"POD\"}) / on(namespace, pod, container) max by (namespace, pod, container) (kube_pod_container_resource_limits{cluster=\"${local.c}\", namespace=\"app\", resource=\"memory\"}))"
          op        = "gt"
          threshold = 0.9
          for       = "10m"
          severity  = "warning"
          no_data   = "OK"
        },
        {
          name      = "PostgresVolumeAlmostFull"
          dashboard = "server-k8s"
          summary   = "Том (PVC) в namespace app заполнен больше чем на 85%: база или очередь перестанут писать"
          expr      = "max(kubelet_volume_stats_used_bytes{cluster=\"${local.c}\", namespace=\"app\"} / kubelet_volume_stats_capacity_bytes{cluster=\"${local.c}\", namespace=\"app\"}) * 100"
          op        = "gt"
          threshold = 85
          for       = "10m"
          severity  = "critical"
          no_data   = "OK"
        },
        {
          name      = "MetricsPipelineDown"
          summary   = "Метрики кластера перестали приходить в Grafana Cloud (нет ответа kubelet): Alloy или сеть сломались, остальные алерты слепы"
          expr      = "max(up{cluster=\"${local.c}\", job=\"integrations/kubernetes/kubelet\"})"
          op        = "lt"
          threshold = 1
          for       = "10m"
          severity  = "critical"
          no_data   = "Alerting"
        },
      ]
    }

    # Логи API (Loki): после включения JSON-логов поле level числовое (pino: 50 = error, 60 = fatal).
    logs = {
      interval = 60
      items = [
        {
          name      = "ApiErrorLogsSpike"
          summary   = "api: больше 5 записей уровня error и выше в логах за 5 минут"
          loki      = true
          expr      = "sum(count_over_time({cluster=\"${local.c}\", namespace=\"app\", container=\"api\"} | json | level >= 50 [5m]))"
          op        = "gt"
          threshold = 5
          for       = "0s"
          severity  = "warning"
          no_data   = "OK"
        },
        {
          # web (Next.js) пишет в stdout обычный текст, JSON нет, а штатных строк в логах почти нет (запросы не логируются),
          # поэтому любая строка с Error/Exception/unhandled/uncaught/⨯ - ошибка серверного рендера или server action.
          # Одна ошибка печатается несколькими строками (сообщение, стек "    at ...", ссылка Read more), стек отсекается
          # фильтром, поэтому считается примерно одна строка на ошибку. За 13 дней было 6 ошибок, максимум 2 за 10 минут.
          name      = "WebSsrErrorLogs"
          summary   = "web: больше 3 записей об ошибках серверного рендера (Error, unhandled) в логах за 10 минут"
          loki      = true
          expr      = "sum(count_over_time({cluster=\"${local.c}\", namespace=\"app\", container=\"web\"} |~ \"(Error|Exception|unhandled|uncaught|⨯)\" !~ \"^ +at \" [10m]))"
          op        = "gt"
          threshold = 3
          for       = "0s"
          severity  = "warning"
          no_data   = "OK"
        },
      ]
    }

    # Лимиты Grafana Cloud Free (10 тыс. активных серий, 50 ГБ логов и 50 ГБ трейсов в месяц): метрики использования
    # лежат в источнике grafanacloud-usage (var.usage_datasource_uid), отдельном от grafanacloud-prom. Серии показывают текущее
    # число, логи и трейсы накапливаются с начала расчётного месяца (ГБ) и обнуляются в его начале. Лимиты берём из
    # самих метрик (grafanacloud_org_*_included_*), чтобы не зашивать цифры. Порог 80% оставляет время до превышения.
    limits = {
      interval = 300
      items = [
        {
          name      = "GrafanaCloudSeriesNearLimit"
          dashboard = "grafana-cloud-usage"
          summary   = "Grafana Cloud: активных серий метрик больше 80% лимита Free (10 тыс.): найти и отфильтровать лишние серии, иначе метрики перестанут приниматься"
          usage     = true
          expr      = "sum(grafanacloud_instance_active_series) / sum(grafanacloud_org_metrics_included_series)"
          op        = "gt"
          threshold = 0.8
          for       = "15m"
          severity  = "warning"
          no_data   = "OK"
        },
        {
          name      = "GrafanaCloudLogsNearLimit"
          dashboard = "grafana-cloud-usage"
          summary   = "Grafana Cloud: за этот месяц принято больше 80% лимита логов Free (50 ГБ): снизить LOG_LEVEL или отфильтровать логи в Alloy"
          usage     = true
          expr      = "sum(grafanacloud_org_logs_usage) / sum(grafanacloud_org_logs_included_usage)"
          op        = "gt"
          threshold = 0.8
          for       = "0s"
          severity  = "warning"
          no_data   = "OK"
        },
        {
          name      = "GrafanaCloudTracesNearLimit"
          dashboard = "grafana-cloud-usage"
          summary   = "Grafana Cloud: за этот месяц принято больше 80% лимита трейсов Free (50 ГБ): снизить OTEL_TRACES_SAMPLER_ARG или отфильтровать спаны в Alloy"
          usage     = true
          expr      = "sum(grafanacloud_org_traces_usage) / sum(grafanacloud_org_traces_included_usage)"
          op        = "gt"
          threshold = 0.8
          for       = "0s"
          severity  = "warning"
          no_data   = "OK"
        },
      ]
    }

    # Очереди и RabbitMQ: метрики BullMQ (api, /metrics) и плагина rabbitmq_prometheus (скрейп порта 15692).
    # Счётчики появляются в Prometheus после первого события, поэтому для правил на increase() пустой ответ - норма.
    queues = {
      interval = 60
      items = [
        {
          name      = "RabbitMQDown"
          dashboard = "dependencies"
          summary   = "RabbitMQ не отдаёт метрики: под не работает или недоступен, очереди писем и событий стоят"
          expr      = "max(up{cluster=\"${local.c}\", job=\"rabbitmq\"})"
          op        = "lt"
          threshold = 1
          for       = "3m"
          severity  = "critical"
          no_data   = "Alerting"
        },
        {
          name      = "RabbitMQNoConsumers"
          dashboard = "dependencies"
          summary   = "У RabbitMQ нет ни одного консьюмера: api стартовал без брокера или потерял соединение, письма не уходят"
          expr      = "max(rabbitmq_consumers{cluster=\"${local.c}\", job=\"rabbitmq\"})"
          op        = "lt"
          threshold = 1
          for       = "5m"
          severity  = "critical"
          no_data   = "OK"
        },
        {
          name      = "RabbitMQBacklog"
          dashboard = "dependencies"
          summary   = "В очередях RabbitMQ больше 100 готовых к выдаче сообщений уже 15 минут: консьюмеры не успевают или стоят"
          expr      = "sum(rabbitmq_queue_messages_ready{cluster=\"${local.c}\", job=\"rabbitmq\"})"
          op        = "gt"
          threshold = 100
          for       = "15m"
          severity  = "warning"
          no_data   = "OK"
        },
        {
          name      = "QueueOldestJobTooOld"
          dashboard = "dependencies"
          summary   = "Самая старая задача BullMQ ждёт больше 10 минут: воркер очереди завис или не запущен"
          expr      = "max(bullmq_queue_oldest_waiting_age_seconds{cluster=\"${local.c}\"})"
          op        = "gt"
          threshold = 600
          for       = "5m"
          severity  = "warning"
          no_data   = "OK"
        },
        {
          name      = "QueueJobsExhausted"
          dashboard = "dependencies"
          summary   = "Задача BullMQ исчерпала все повторы и потеряна (письмо, PDF или платёж): нужна ручная проверка"
          expr      = "sum(increase(bullmq_jobs_exhausted_total{cluster=\"${local.c}\"}[10m]))"
          op        = "gt"
          threshold = 0
          for       = "0s"
          severity  = "critical"
          no_data   = "OK"
        },
      ]
    }

    # Бизнес-метрики api: платежи, вебхуки Stripe, письма и SMS. Правило тишины вебхуков включается
    # переменной payments_silence_alert (на проекте без платежей оно бы горело постоянно).
    business = {
      interval = 60
      items = [
        {
          name      = "StripeWebhookEnqueueFailed"
          dashboard = "business"
          summary   = "Вебхук Stripe принят, но не поставлен в очередь: событие оплаты может быть потеряно"
          expr      = "sum(increase(stripe_webhook_events_total{cluster=\"${local.c}\", status=\"enqueue_failed\"}[10m]))"
          op        = "gt"
          threshold = 0
          for       = "0s"
          severity  = "critical"
          no_data   = "OK"
        },
        {
          name      = "StripeWebhookInvalidSignature"
          dashboard = "business"
          summary   = "Больше 5 вебхуков Stripe с неверной подписью за 15 минут: неверный секрет или кто-то подбирает запросы"
          expr      = "sum(increase(stripe_webhook_events_total{cluster=\"${local.c}\", status=\"invalid_signature\"}[15m]))"
          op        = "gt"
          threshold = 5
          for       = "0s"
          severity  = "warning"
          no_data   = "OK"
        },
        {
          name      = "PaymentsFailing"
          dashboard = "business"
          summary   = "Больше 2 неудачных обработок платежа за 30 минут"
          expr      = "sum(increase(payments_total{cluster=\"${local.c}\", status=\"failed\"}[30m]))"
          op        = "gt"
          threshold = 2
          for       = "0s"
          severity  = "warning"
          no_data   = "OK"
        },
        {
          name      = "EmailSendFailing"
          dashboard = "business"
          summary   = "Больше 5 неудачных отправок писем за 30 минут: проблема у провайдера или ключ недействителен"
          expr      = "sum(increase(emails_total{cluster=\"${local.c}\", status=\"failed\"}[30m]))"
          op        = "gt"
          threshold = 5
          for       = "0s"
          severity  = "warning"
          no_data   = "OK"
        },
        {
          name      = "SmsSendFailing"
          dashboard = "business"
          summary   = "Больше 3 неудачных отправок SMS за 30 минут"
          expr      = "sum(increase(sms_total{cluster=\"${local.c}\", status=\"failed\"}[30m]))"
          op        = "gt"
          threshold = 3
          for       = "0s"
          severity  = "warning"
          no_data   = "OK"
        },
        {
          name      = "StripeWebhooksSilent"
          dashboard = "business"
          summary   = "За 7 дней не принято ни одного вебхука Stripe: возможно, сломана доставка или endpoint в Stripe"
          expr      = "sum(increase(stripe_webhook_events_total{cluster=\"${local.c}\", status=\"accepted\"}[7d])) or vector(0)"
          op        = "lt"
          threshold = 1
          for       = "1h"
          severity  = "warning"
          no_data   = "OK"
          silence   = true
        },
      ]
    }

    # Проверки доступности снаружи: Grafana Synthetic Monitoring (проверки hsd-web и hsd-api, 3 европейские точки,
    # раз в 5 минут). Сами проверки созданы в интерфейсе Grafana; метрики probe_* попадают в тот же Prometheus.
    # Усредняем успех по всем точкам за 10 минут: тревога, когда успешно меньше половины запросов.
    uptime = {
      interval = 60
      items = [
        {
          name      = "SiteDown"
          dashboard = "api-overview"
          summary   = "Сайт app.vladyslavdmitriev.com недоступен снаружи (меньше половины проверок успешны за 10 минут)"
          expr      = "avg(avg_over_time(probe_success{job=\"hsd-web\"}[10m]))"
          op        = "lt"
          threshold = 0.5
          for       = "0s"
          severity  = "critical"
          no_data   = "OK"
        },
        {
          name      = "ApiHealthDown"
          dashboard = "api-overview"
          summary   = "/api/health не отвечает снаружи (меньше половины проверок успешны за 10 минут)"
          expr      = "avg(avg_over_time(probe_success{job=\"hsd-api\"}[10m]))"
          op        = "lt"
          threshold = 0.5
          for       = "0s"
          severity  = "critical"
          no_data   = "OK"
        },
        {
          name      = "TlsCertificateExpiresSoon"
          summary   = "TLS-сертификат сайта истекает меньше чем через 14 дней: автопродление cert-manager не сработало"
          expr      = "min(probe_ssl_earliest_cert_expiry{job=\"hsd-web\"}) - time()"
          op        = "lt"
          threshold = 1209600
          for       = "0s"
          severity  = "warning"
          no_data   = "OK"
        },
      ]
    }

    # Метрики узла приходят после включения hostMetrics (node-exporter, PR «infra: scrape node-exporter»)
    node = {
      interval = 60
      items = [
        {
          name      = "NodeDiskAlmostFull"
          dashboard = "server-k8s"
          summary   = "На диске сервера занято больше 85%"
          expr      = "max((1 - node_filesystem_avail_bytes{cluster=\"${local.c}\", mountpoint=\"/\", fstype!~\"tmpfs|overlay\"} / node_filesystem_size_bytes{cluster=\"${local.c}\", mountpoint=\"/\", fstype!~\"tmpfs|overlay\"}) * 100)"
          op        = "gt"
          threshold = 85
          for       = "10m"
          severity  = "critical"
          no_data   = "OK"
        },
        {
          name      = "NodeMemoryHigh"
          dashboard = "server-k8s"
          summary   = "На сервере занято больше 90% памяти (10 минут)"
          expr      = "max((1 - node_memory_MemAvailable_bytes{cluster=\"${local.c}\"} / node_memory_MemTotal_bytes{cluster=\"${local.c}\"}) * 100)"
          op        = "gt"
          threshold = 90
          for       = "10m"
          severity  = "warning"
          no_data   = "OK"
        },
      ]
    }
  }
}

resource "grafana_folder" "hsd" {
  title = "human-system-design (prod)"
}

resource "grafana_rule_group" "g" {
  for_each = local.rules

  name             = each.key
  folder_uid       = grafana_folder.hsd.uid
  interval_seconds = each.value.interval

  dynamic "rule" {
    for_each = each.value.items

    content {
      name      = rule.value.name
      condition = "C"
      for       = rule.value.for

      no_data_state  = rule.value.no_data
      exec_err_state = "Error"
      is_paused      = !var.prod_enabled || (try(rule.value.silence, false) && !var.payments_silence_alert)

      annotations = merge(
        {
          summary     = rule.value.summary
          runbook_url = "https://github.com/vladyslav-dmitriev/human-system-design/blob/main/docs/runbooks.md#${lower(rule.value.name)}"
        },
        # алерты с полем dashboard ведут на свой дашборд (api-overview = Service Health, server-k8s = Server & Kubernetes)
        try(rule.value.dashboard, null) == null ? {} : { dashboard_url = "${var.grafana_url}/d/${rule.value.dashboard}" }
      )
      labels = {
        severity = rule.value.severity
      }

      # A: запрос в Prometheus
      # Источник: Loki для правил по логам, grafanacloud-usage для лимитов Free, иначе Prometheus кластера
      data {
        ref_id         = "A"
        datasource_uid = try(rule.value.loki, false) ? var.loki_datasource_uid : try(rule.value.usage, false) ? var.usage_datasource_uid : var.prometheus_datasource_uid

        relative_time_range {
          from = 600
          to   = 0
        }

        model = try(rule.value.loki, false) ? jsonencode({
          refId         = "A"
          expr          = rule.value.expr
          queryType     = "instant"
          editorMode    = "code"
          intervalMs    = 1000
          maxDataPoints = 43200
          }) : jsonencode({
          refId         = "A"
          expr          = rule.value.expr
          instant       = true
          range         = false
          editorMode    = "code"
          intervalMs    = 1000
          maxDataPoints = 43200
        })
      }

      # B: последнее значение
      data {
        ref_id         = "B"
        datasource_uid = "__expr__"

        relative_time_range {
          from = 0
          to   = 0
        }

        model = jsonencode({
          refId      = "B"
          type       = "reduce"
          datasource = { type = "__expr__", uid = "__expr__" }
          expression = "A"
          reducer    = "last"
          settings   = { mode = "dropNN" }
        })
      }

      # C: сравнение с порогом (условие тревоги)
      data {
        ref_id         = "C"
        datasource_uid = "__expr__"

        relative_time_range {
          from = 0
          to   = 0
        }

        model = jsonencode({
          refId      = "C"
          type       = "threshold"
          datasource = { type = "__expr__", uid = "__expr__" }
          expression = "B"
          conditions = [{
            evaluator = { type = rule.value.op, params = [rule.value.threshold] }
          }]
        })
      }
    }
  }
}
