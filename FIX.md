# FIX: известные проблемы, которые ещё не исправлены

Приоритеты: **P1** — безопасность, **P2** — неверное поведение, **P3** — гигиена. Номера строк могут уехать, ищите по имени функции. Исправленный пункт удаляйте из файла.

Полный отчёт тестирования 2026-11-20 (L0–L5, все исходные находки с описанием) лежит в истории: `git show 5fbefd3:FIX.md`. Решения и контракт исправлений — в `docs/fix-plan.md`.

---

## Статус на 2026-11-21

Обновление 2026-12-17: закрыты и удалены из файла CSP с nonce, капча (action, hostname, порог), skip-link, переводы metadata и 404, мобильный сайдбар, NestJS 12 (api на Node 24), английские тексты исключений, старый `prisma/generated`, картинки todo через `next/image`, `tokenVersion` в БД, `paymentIntentId` у разовых фич. Playwright-джоб добавлен (`.github/workflows/e2e.yml`), но его полный прогон ещё ни разу не завершился (см. «Не проверено»).

Обновление 2026-12-11: пункт про Dockerfile web и helm-чарт закрыт (фазы 1-2 `docs/k8s-deploy.md`), прод работает на k3s. Остальные открытые пункты ниже проверены по коду и актуальны.

Ветка `cc/qa-fixes`, три волны исправлений:

| Коммит    | Что                                                                                                                                                                                                                                                                               |
| --------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `5306016` | Волна 1: 2FA через одноразовый `loginTicket`, подтверждение почты по подписанному токену, захват аккаунта, IDOR и allowlist в биллинге, формат ошибок, ValidationPipe на dev, загрузки, rate limit, todos в браузере, защита маршрутов, a11y форм, Dockerfile, nginx, compose, CI |
| `25660b5` | Волна 2: вебхуки Stripe и письма через BullMQ, отзыв сессий (`sessionVersion`), `next` 16.4.6, `next-auth` beta.32, `@auth/core` 0.41.3, `@nestjs/*`, тёмная тема, даты и валюты по локали, страница `verify-email`                                                               |
| `25fd44c` | Волна 3 (по reviewer и security): DoS через `file-type`, `otpChallenge`, внутренний секрет web → api, лимиты SMS, 2FA с паролем, logout на сервере, вебхуки без потерь при resend, checkout без побочных эффектов на GET                                                          |

Закрыты все P1 из исходного отчёта, кроме тех, что требуют действий человека (ниже). `pnpm audit --prod`: было 12 critical и 72 high, стало 0 critical и 0 high (21 moderate, 4 low); шаг audit в CI теперь обязательный.

Локально зелёные `typecheck`, `lint` и тесты: api unit 364, api интеграция 274 (38 black-box пропущены без стека), web 259, e2e typecheck.

---

## Нужно человеку

- **P1. Сменить пароль e2e-аккаунта** из старого `packages/e2e/tests/auth.setup.ts` и **пароль Postgres** из старого `infra/helm/values/prod/postgresql.yaml`: оба остаются в истории git. Решить, переписывать ли историю.
- **Секреты и переменные** (новые с волн 1–3, образцы в `apps/api/.env.example` и `apps/web/.env.example`):
  - `INTERNAL_API_SECRET` (≥ 32 символа) — одинаковый в `apps/api/.env` и `apps/web/.env`; без него в production api отклоняет `validate`, вход не работает;
  - api: `EMAIL_FROM` (обязателен в production), `EMAIL_PROVIDER`, `EMAIL_VERIFICATION_SECRET`, `RABBITMQ_URL` (теперь обязателен), `SMS_DEV_MOCK=true` только для dev и e2e с 2FA (код `123456`), `SMS_DAILY_LIMIT`;
  - web: `AUTH_COOKIE_DOMAIN` (пусто — cookie только для текущего хоста);
  - k8s Secret `postgres-credentials` (ключи `password`, `postgres-password`) в namespace `database`; те же переменные api и web в окружении деплоя.
- **Docker** (демон отвечал I/O error, диск был заполнен): освободить место, перезапустить Docker Desktop, затем `docker builder prune`, пересобрать образы (compose теперь собирает api с `target: dev`), `docker compose up -d --force-recreate nginx redis`, проверить `docker compose exec nginx nginx -t`.
- **Удалить тестовые данные из dev-БД**: пользователи `qa-e2e-%@example.test` и `qa-explore-*`, их задачи, тестовый клиент Stripe.
- **Перед первым платежом** вызвать `POST /api/billing/products/sync` под ADMIN: цены проверяются по таблице `Product`, пока она пустая, любая покупка получает `400`.
- В GitHub: включить Dependabot для actions, по желанию секрет `E2E_STRIPE_SECRET_KEY` (тестовый ключ Stripe) и переменную `E2E_STRIPE_PUBLIC_KEY`, чтобы в Playwright-джобе (`e2e.yml`) шли спеки оплаты. Сверить SHA `aquasecurity/trivy-action`.
- Отформатировать `.claude/**` (исключён из prettier, правит только человек), удалить `.playwright-mcp/`.

---

## Не проверено (нужен живой стек)

- **Playwright в CI** (`.github/workflows/e2e.yml`, 2026-12-17): джоб добавлен, оба первых прогона отменены вручную до конца. Запустить вручную (Actions → E2E (Playwright) → Run workflow) и разобрать отчёт из артефакта.
- `nginx -t` для портов 80 и 8080, `docker compose config`, `actionlint`. Сборка prod-образов, `docker-smoke`, `api-e2e` и `helm lint` теперь идут в CI (`ci.yml`, `docker.yml`, `helm.yml`), образы работают в проде.
- Живые интеграции: S3, Twilio (SMS-2FA), Stripe (оплата, вебхуки через очередь), SendGrid/Resend, RabbitMQ. Всё проверено только на моках и fake Redis.
- Black-box тесты api (`API_E2E_URL`) и exploratory (L4) повторно не проходились.
- CORS для `POST /billing/checkout` из браузера (теперь вызывается клиентом с cookie).

---

## Открытые пункты

### P3. Мелочи UX и a11y [L5-a11y, волна 2]

- Мелкий текст в SVG-иллюстрациях лендинга (`widgets/landing/illustrations`).
- Формы на `noValidate`: нативных подсказок нет, только свои ошибки (проверить со скринридером).
- Неиспользуемый ключ i18n `payment_new_error_save`; `widgets/auth/*` (`auth-button-google`, `auth-form`) нигде не подключены.
- **Кому:** frontend, designer.

### P3. Гигиена инфраструктуры [L5-infra]

- `pnpm audit` (с dev-зависимостями): 10 moderate и 1 low в `glob` 10/13 и `minimatch` 9/10/11 из jest, ts-jest и `@nestjs/cli`; исправлены только в мажорах `glob` 14 и `minimatch` 11.0.10+, override сломает jest. `pnpm audit --prod` чистый.
- Один раз падал `AuthController wrong password → 401` в полном прогоне `api test:e2e` (повторы проходят): похоже на тайминг bcrypt под нагрузкой.
- Изредка падает `internal-auth › is not IP-limited even without the secret (cheap 401, never 429)` в полном прогоне `api test:e2e` (120 запросов подряд в одном тесте; отдельно и в повторах проходит). Замечено 2026-12-17.
- **Кому:** devops, backend, qa.
