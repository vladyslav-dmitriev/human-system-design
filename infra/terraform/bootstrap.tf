# Первая установка ArgoCD на новый сервер: `terraform apply` сам вызывает infra/scripts/server-bootstrap.sh.
# Дальше ArgoCD сам разворачивает всё остальное из git (Sealed Secrets, cert-manager, приложение, мониторинг).
#
# Команда выполняется НА ВАШЕМ КОМПЬЮТЕРЕ (local-exec), а не на сервере. Поэтому скрипт видит ваш SSH-ключ
# и ключ Sealed Secrets в ~/.config/human-system-design/. Из CI или чужой машины это не заработает.
#
# Запускается только когда создаётся (или пересоздаётся) сервер: triggers_replace следит за id сервера.
# Если bootstrap упал, ресурс помечается как неудавшийся, и следующий `terraform apply` повторит только его.
# Скрипт идемпотентный: повторный запуск безопасен.
#
# Отключить: auto_bootstrap = false в terraform.tfvars или `terraform apply -var auto_bootstrap=false`.
resource "terraform_data" "bootstrap" {
  count = var.auto_bootstrap ? 1 : 0

  triggers_replace = [hcloud_server.main.id]

  provisioner "local-exec" {
    # Сервер только что создан, поэтому прежний ключ хоста с тем же постоянным IP точно устарел:
    # без его удаления ssh остановится с «REMOTE HOST IDENTIFICATION HAS CHANGED».
    # Новый ключ скрипт примет сам (StrictHostKeyChecking=accept-new).
    command = <<-EOT
      ssh-keygen -R "${hcloud_server.main.ipv4_address}" >/dev/null 2>&1 || true
      "${path.module}/../scripts/server-bootstrap.sh" "${hcloud_server.main.ipv4_address}"
    EOT

    environment = {
      SSH_USER = var.admin_user
    }
  }

  # DNS уже создан к моменту выпуска сертификатов: Let's Encrypt (HTTP-01) идёт на app.<домен>
  depends_on = [cloudflare_dns_record.host]
}
