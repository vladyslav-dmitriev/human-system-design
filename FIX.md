# FIX: известные проблемы, которые ещё не исправлены

Приоритеты: **P1** — безопасность, **P2** — неверное поведение, **P3** — гигиена. Номера строк могут уехать, ищите по имени функции. Исправленный пункт удаляйте из файла.

Полный отчёт тестирования 2026-11-20 (L0–L5, все исходные находки с описанием) лежит в истории: `git show 5fbefd3:FIX.md`. Решения и контракт исправлений — в `docs/fix-plan.md`.

---

## Статус на 2026-11-21

Обновление 2026-12-11: пункт про Dockerfile web и helm-чарт закрыт (фазы 1-2 `docs/k8s-deploy.md`), прод работает на k3s. Остальные открытые пункты ниже проверены по коду и актуальны.

Ветка `cc/qa-fixes`, три волны исправлений:

| Коммит    | Что                                                                                                                                                                                                                                                                               |
| --------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `5306016` | Волна 1: 2FA через одноразовый `loginTicket`, подтверждение почты по подписанному токену, захват аккаунта, IDOR и allowlist в биллинге, формат ошибок, ValidationPipe на dev, загрузки, rate limit, todos в браузере, защита маршрутов, a11y форм, Dockerfile, nginx, compose, CI |
| `25660b5` | Волна 2: вебхуки Stripe и письма через BullMQ, отзыв сессий (`sessionVersion`), `next` 16.4.6, `next-auth` beta.32, `@auth/core` 0.41.3, `@nestjs/*`, тёмная тема, даты и валюты по локали, страница `verify-email`                                                               |
| `25fd44c` | Волна 3 (по reviewer и security): DoS через `file-type`, `otpChallenge`, внутренний секрет web → api, лимиты SMS, 2FA с паролем, logout на сервере, вебхуки без потерь при resend, checkout без побочных эффектов на GET                                                          |

Закрыты все P1 из исходного отчёта, кроме тех, что требуют действий человека (ниже). `pnpm audit --prod`: было 12 critical и 72 high, стало 0 critical и 0 high (21 moderate, 4 low); шаг audit в CI теперь обязательный.

Локально зелёные `typecheck`, `lint` и тесты: api unit 364, api интеграция 274 (38 black-box пропущены без стека), web 259, e2e typecheck.

## В работе (2026-12-17)

Пункты ниже исправлены в открытых PR и ждут ревью и мержа. После мержа пункт удаляется из файла.

| Пункт                                                                                                            | PR   |
| ---------------------------------------------------------------------------------------------------------------- | ---- |
| P1. Playwright (L3) в CI не запускается; P2. Playwright не запускается в CI (первый прогон в CI ещё не завершён) | #143 |
| P2. Повторная покупка разовой фичи не создаёт запись                                                             | #141 |
| P2. Отзыв сессий держится только на Redis                                                                        | #140 |
| P3. CSP: `'unsafe-inline'` в `script-src`                                                                        | #139 |
| P3. Капча не проверяет `action` и `hostname`                                                                     | #136 |
| P3. UX и a11y: skip-link, переводы `metadata` и `not-found`, мобильный сайдбар                                   | #138 |
| P3. Переход api на NestJS 12                                                                                     | #142 |
| P3. Русские тексты исключений api                                                                                | #134 |
| P3. Старый `apps/api/src/prisma/generated`                                                                       | #135 |
| P3. Картинки todo через `next/image`                                                                             | #137 |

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
- В GitHub: включить Dependabot для actions, завести секреты для будущего Playwright-джоба (`E2E_USER_EMAIL`, `E2E_USER_PASSWORD`). Сверить SHA `aquasecurity/trivy-action`.
- Отформатировать `.claude/**` (исключён из prettier, правит только человек), удалить `.playwright-mcp/`.

---

## Не проверено (нужен живой стек)

- **P1. Playwright (L3) в CI не запускается.** Полный набор прошёл на minikube (2026-11-22, 78 из 78, см. `docs/k8s-deploy.md`), но стабильного прогона в CI и на compose нет. Спеки обновлены под новый поток (OTP-шаг, `otpChallenge`, скрытые forgot-password и OAuth, `callbackUrl`, выход после смены email/пароля/2FA, checkout по кнопке) и проходят typecheck, но с `test.fixme` сняты только по коду. Прогнать весь набор на стеке, logout — несколько повторов.
- `nginx -t` для портов 80 и 8080, `docker compose config`, `actionlint`. Сборка prod-образов, `docker-smoke`, `api-e2e` и `helm lint` теперь идут в CI (`ci.yml`, `docker.yml`, `helm.yml`), образы работают в проде.
- Живые интеграции: S3, Twilio (SMS-2FA), Stripe (оплата, вебхуки через очередь), SendGrid/Resend, RabbitMQ. Всё проверено только на моках и fake Redis.
- Black-box тесты api (`API_E2E_URL`) и exploratory (L4) повторно не проходились.
- CORS для `POST /billing/checkout` из браузера (теперь вызывается клиентом с cookie).

---

## Открытые пункты

### P2. Покупка одной и той же разовой фичи второй раз не создаёт запись [волна 3]

- **Где:** `apps/api/src/modules/billing/finance/webhooks/payment.processes.ts` (`handleOneTimePurchase`), `FeatureRepository.hasUserFeature`.
- **Сейчас:** защита от дубля при ретрае проверяет пару `userId` + `priceId`. Повторная легитимная покупка того же one-time продукта новую `UserFeature` не создаст.
- **Нужно:** `paymentIntentId` в `UserFeature` с уникальным индексом (миграция) и проверка по нему; либо продуктово подтвердить, что разовую фичу покупают один раз.
- **Кому:** backend (миграция — с доступом к БД).

### P2. Отзыв сессий держится только на Redis [волна 2]

- **Где:** `apps/api/src/modules/redis/session-version.ts`, `jwt-auth.guard.ts`.
- **Сейчас:** `session-version:<userId>` хранится только в Redis. Redis теперь с AOF и `noeviction`, но при потере данных версии вернутся к 0, и отозванные сессии снова станут валидными. Роль берётся из JWT: понижение роли не отзывает сессию.
- **Нужно:** `tokenVersion` в таблице пользователя (миграция) с кэшем в Redis; отзыв при смене роли.
- **Кому:** backend.

### P3. CSP: `'unsafe-inline'` в `script-src` [L5-security]

- **Сейчас:** полная CSP web в боевом режиме (2026-12-11): `nginx/snippets/csp.inc` и `ingress.headers.webContentSecurityPolicy` в `infra/helm/app`, без `'unsafe-eval'` в проде, отчёты о нарушениях идут в Sentry (`cspReportUri` в `values-prod.yaml`). `'unsafe-inline'` в `script-src` остаётся ради inline-скриптов гидрации Next.
- **Нужно:** nonce из `proxy.ts` (заголовок `x-nonce`, Next ставит его на свои скрипты) и `'strict-dynamic'` вместо `'unsafe-inline'`; все страницы с nonce рендерятся динамически, проверить кэш и время ответа.
- **Кому:** frontend, devops.

### P2. Playwright не запускается в CI [L0, L5-infra]

- **Нужно:** джоб с поднятым стеком (compose), тестовый пользователь из секретов, `SMS_DEV_MOCK=true`, отчёт артефактом.
- **Кому:** devops, qa.

### P3. Капча не проверяет `action` и `hostname` [L5-security]

- **Где:** `apps/api/src/modules/captcha/`.
- **Нужно:** сверять `action` и `hostname` из ответа reCAPTCHA, порог score из конфига; удалить остатки Turnstile.
- **Кому:** backend.

### P3. Мелочи UX и a11y [L5-a11y, волна 2]

- Нет skip-link в корневом layout.
- `metadata` в `app/layout.tsx` и `not-found.tsx` не переведены.
- Мелкий текст в SVG-иллюстрациях лендинга (`widgets/landing/illustrations`).
- Формы на `noValidate`: нативных подсказок нет, только свои ошибки (проверить со скринридером).
- Мобильный сайдбар: проверить на 375px в браузере, при необходимости `Sheet`.
- Неиспользуемый ключ i18n `payment_new_error_save`; `widgets/auth/*` (`auth-button-google`, `auth-form`) нигде не подключены.
- **Кому:** frontend, designer.

### P3. Гигиена инфраструктуры [L5-infra]

- Переход api на NestJS 12 (`@nestjs/core`, `@nestjs/common`, `@nestjs/testing` 12 и т. д.): `@nestjs/testing` 12 требует `@nestjs/core` 12, пакеты Nest 12 частично только ESM (`@nestjs/bullmq` 12), а jest на Node 22 не грузит ESM через `require`. `@nestjs/cli` уже 12 (сборка `nest build` проверена), в нём есть `nest upgrade` для миграции. Предупреждение pnpm про `chokidar@^4` у `@angular-devkit/core` из `@nestjs/schematics` 11 уйдёт вместе с переходом.
- `pnpm audit` (с dev-зависимостями): 10 moderate и 1 low в `glob` 10/13 и `minimatch` 9/10/11 из jest, ts-jest и `@nestjs/cli`; исправлены только в мажорах `glob` 14 и `minimatch` 11.0.10+, override сломает jest. `pnpm audit --prod` чистый.
- Один раз падал `AuthController wrong password → 401` в полном прогоне `api test:e2e` (повторы проходят): похоже на тайминг bcrypt под нагрузкой.
- Изредка падает `internal-auth › is not IP-limited even without the secret (cheap 401, never 429)` в полном прогоне `api test:e2e` (120 запросов подряд в одном тесте; отдельно и в повторах проходит). Замечено 2026-12-17.
- **Кому:** devops, backend, qa.

### P3. Мелочи в коде [исходный FIX.md]

- Тексты части исключений api на русском (например, `ForbiddenException` в `todo.service.ts`). Пользователю они не видны: web показывает текст по полю `code` через `common.errors.*`. Перевести на английский или убрать текст, оставив код.
- `apps/api/src/prisma/generated` — закоммиченный старый клиент, его никто не импортирует. Удалить вместе с ассетом в `apps/api/nest-cli.json` (согласовать с человеком).
- Картинки todo из S3 показываются через `<img>` с `eslint-disable`; для `next/image` нужен хост бакета в `images.remotePatterns`.
- **Кому:** backend, frontend.
