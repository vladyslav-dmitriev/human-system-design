# Куда приходят алерты: письмо на alert_email (почта Grafana Cloud, отдельный SMTP не нужен).
resource "grafana_contact_point" "email" {
  name = "email-owner"

  email {
    addresses               = [var.alert_email]
    single_email            = true
    disable_resolve_message = false
  }
}

# Второй канал для critical: сообщение в Telegram. Токен бота и chat_id вводит человек (TF_VAR_*), в git их нет.
resource "grafana_contact_point" "telegram" {
  name = "telegram-owner"

  telegram {
    token                   = var.telegram_bot_token
    chat_id                 = var.telegram_chat_id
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

# Корневая политика: все алерты уходят на email, critical ещё и в Telegram. Группируем по папке и severity: одна авария (сайт недоступен) даёт одно письмо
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

  # Critical: письмо и Telegram. Корневой контакт получает алерт, только если ни один дочерний маршрут не совпал, поэтому
  # письмо для critical задаём явным маршрутом с continue = true, а следом идёт маршрут в Telegram. Оба стоят после маршрута
  # Synthetic Monitoring: он совпал первым и не продолжает, так что встроенные проверки (у них тоже может быть severity = critical)
  # остаются только на email. Правила на паузе при prod_enabled = false ничего не шлют, mute timing нужен на случай «хвостов» уже
  # сработавших алертов и повторов.
  policy {
    matcher {
      label = "severity"
      match = "="
      value = "critical"
    }
    contact_point   = grafana_contact_point.email.name
    group_by        = ["grafana_folder", "severity"]
    repeat_interval = "12h"
    continue        = true
  }

  policy {
    matcher {
      label = "severity"
      match = "="
      value = "critical"
    }
    contact_point   = grafana_contact_point.telegram.name
    group_by        = ["grafana_folder", "severity"]
    repeat_interval = "12h"
    mute_timings    = var.prod_enabled ? [] : [grafana_mute_timing.prod_off.name]
  }
}
