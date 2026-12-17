# human-system-design

Монорепо на Turborepo + pnpm: веб-приложение (Next.js), backend (NestJS), e2e-тесты и инфраструктура (Docker, Kubernetes, Terraform). Весь код на TypeScript. Прод работает на одном сервере Hetzner (k3s) по адресу `https://app.vladyslavdmitriev.com`.

## Структура

| Путь                                                   | Что это                                                                   |
| ------------------------------------------------------ | ------------------------------------------------------------------------- |
| `apps/web`                                             | Клиент: Next 16, React 19, next-auth 5, next-intl, Tailwind 4, Stripe     |
| `apps/api`                                             | Backend: NestJS 11, Prisma 7 (Postgres), BullMQ, RabbitMQ, Redis, Swagger |
| `packages/e2e`                                         | Playwright-тесты                                                          |
| `packages/ui`, `packages/i18n`                         | Общие компоненты и переводы (синхронизация через Crowdin)                 |
| `packages/eslint-config`, `packages/typescript-config` | Общие конфиги                                                             |
| `infra/helm`, `infra/argocd`, `infra/k8s`              | Helm-чарты (`app`, `deps`, `monitoring`), приложения ArgoCD, манифесты    |
| `infra/terraform`                                      | Сервер, DNS и файрвол (корни `.`, `ip`) и алерты Grafana (`alerts`)       |
| `infra/scripts`                                        | Локальный minikube, bootstrap сервера, шифрование секретов                |
| `docs`                                                 | Планы, решения и runbooks (список ниже)                                   |

Подробнее про слои `apps/web`, модули `apps/api`, правила для агентов и пайплайн новых фич: [CLAUDE.md](CLAUDE.md).

## Три режима запуска

Требуется Node `>=24.11.1` (версия в `.nvmrc`, например `nvm install && nvm use`) и pnpm 9. Один раз: `pnpm install`.

### 1. Разработка (docker compose, hot reload)

```bash
docker compose up -d              # api, web (исходники смонтированы, hot reload), postgres, redis, rabbitmq, nginx
```

Сайт открывается на `http://myapp.local` (строка `127.0.0.1 myapp.local` в `/etc/hosts`). Без Docker приложения можно запускать на хосте: `pnpm --filter web dev` (порт 3000) и `pnpm --filter api start:dev`, зависимости при этом поднимаются из compose.

Переменные: скопируйте `apps/api/.env.example` в `apps/api/.env` и `apps/web/.env.example` в `apps/web/.env`, подставьте свои значения. Вспомогательные сервисы (pgadmin, бэкап томов) запускаются профилем `tools`: `docker compose --profile tools up -d`.

### 2. Проверка деплоя локально (minikube)

Тот же Helm-чарт, что и на сервере, на `https://myapp.local`.

```bash
pnpm k8s:up        # сборка образов, кластер, Traefik, секреты, helm install
pnpm k8s:proxy     # доступ на 127.0.0.1:80/443 без sudo
pnpm k8s:check     # проверка маршрутов, закрытых путей и NetworkPolicy
pnpm k8s:down      # удалить кластер (данные БД пропадут)
```

Требования к ключам, mkcert и e2e на minikube: [docs/k8s-deploy.md](docs/k8s-deploy.md), фаза 3.

### 3. Прод (k3s на Hetzner)

Мерж в `main` сам выкатывается на сервер: CI собирает образы, открывает PR с новым тегом в `infra/helm/app/values-prod.yaml`, ArgoCD синхронизирует кластер. Руками на сервере ничего менять не нужно, ручные правки откатываются к git.

Сервер, DNS и ArgoCD создаёт Terraform из `infra/terraform` (сервер одноразовый: `terraform destroy` и `apply` возвращают рабочий кластер, бэкап Postgres лежит в Cloudflare R2). Секреты в git хранятся только зашифрованными (Sealed Secrets).

> `terraform apply` и `terraform destroy` запускает только человек, в своём терминале, токены вводятся там же и не попадают в git и в чат. `destroy` удаляет данные: сначала внеплановый бэкап (порядок в [docs/k8s-deploy.md](docs/k8s-deploy.md)).

## Проверки

```bash
pnpm lint
pnpm typecheck
pnpm --filter web test:run        # vitest
pnpm --filter api test            # jest
pnpm test:e2e                     # Playwright, нужен поднятый стек
pnpm format                       # prettier
```

Перед PR прогоните `typecheck`, `lint` и тесты затронутого пакета. CI дополнительно проверяет Docker-образы, Helm, Terraform (`fmt` и `validate`), CodeQL и зависимости.

## Документация

- [docs/k8s-deploy.md](docs/k8s-deploy.md): Kubernetes, Terraform, ArgoCD, секреты, бэкапы, CI → деплой.
- [docs/observability.md](docs/observability.md): трейсы, JSON-логи, метрики, алерты и дашборды в Grafana Cloud.
- [docs/sentry.md](docs/sentry.md): ошибки браузера и сервера web в Sentry, ручные шаги включения.
- [docs/runbooks.md](docs/runbooks.md): что делать при каждом алерте.
- [docs/fix-plan.md](docs/fix-plan.md) и [FIX.md](FIX.md): план исправлений (выполнен) и список известных проблем.
- [infra/terraform/README.md](infra/terraform/README.md), [infra/terraform/alerts/README.md](infra/terraform/alerts/README.md): работа с Terraform.
