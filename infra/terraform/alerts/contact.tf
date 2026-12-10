# Куда приходят алерты: письмо на alert_email (почта Grafana Cloud, отдельный SMTP не нужен).
resource "grafana_contact_point" "email" {
  name = "email-owner"

  email {
    addresses               = [var.alert_email]
    single_email            = true
    disable_resolve_message = false
  }
}

# Пока прод выключен (prod_enabled = false), письма от встроенных проверок Synthetic Monitoring глушим целый день:
# сами проверки продолжают падать, потому что сайта нет. Наши правила в это время стоят на паузе (is_paused в rules.tf).
resource "grafana_mute_timing" "prod_off" {
  name = "prod-off"

  intervals {
    times {
      start = "00:00"
      end   = "24:00"
    }
  }
}

# Корневая политика: все алерты уходят на email. Группируем по папке и severity: одна авария (сайт недоступен) даёт одно письмо
# со списком сработавших правил, а не по письму на каждое. Раньше группировали по alertname и повторяли раз в 4 часа:
# с 27.11 по 10.12 (прод не отдавал метрики) пришло около 280 писем от четырёх правил.
resource "grafana_notification_policy" "root" {
  contact_point   = grafana_contact_point.email.name
  group_by        = ["grafana_folder", "severity"]
  group_wait      = "30s"
  group_interval  = "5m"
  repeat_interval = "12h"

  # Встроенные правила Synthetic Monitoring (ProbeFailedExecutionsTooHigh) дублируют SiteDown и ApiHealthDown и живут вне Terraform:
  # оставляем их, но напоминаем раз в сутки и группируем по имени и проверке.
  policy {
    matcher {
      label = "__grafana_origin"
      match = "="
      value = "plugin/grafana-synthetic-monitoring-app"
    }
    contact_point   = grafana_contact_point.email.name
    group_by        = ["alertname", "job"]
    repeat_interval = "24h"
    mute_timings    = var.prod_enabled ? [] : [grafana_mute_timing.prod_off.name]
  }

  # Предупреждения (warning) не требуют реакции ночью: напоминаем раз в сутки.
  policy {
    matcher {
      label = "severity"
      match = "="
      value = "warning"
    }
    contact_point   = grafana_contact_point.email.name
    group_by        = ["grafana_folder", "severity"]
    repeat_interval = "24h"
  }
}
