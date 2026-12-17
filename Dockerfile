# syntax=docker/dockerfile:1.7

# Один Dockerfile на все образы монорепо. Контекст сборки: корень репозитория. Этапы:
#   dev        - полный install и Prisma Client; используется docker-compose (target: dev) с bind-mount исходников;
#   build      - nest build + pnpm deploy --prod (только prod-зависимости api);
#   prisma-cli - prisma CLI отдельным деревом для Job миграций в k8s;
#   web-build  - next build (output: "standalone");
#   web        - prod-образ web (docker build --target web .);
#   prod       - prod-образ api (последний этап, target по умолчанию): dist, prod node_modules, prisma schema/миграции.
# Этап prod должен оставаться последним: CI и docker build без --target собирают api.

# node:24-alpine (24.x, нужен >= 24.11.1: require(esm) в jest и синхронные хуки модулей для OpenTelemetry).
# Обновляйте digest вместе с тегом.
ARG NODE_IMAGE=node:24-alpine@sha256:deb5d6677935319519001805859a80efb24b45a7e9e291f574809f3b938eba6f

# Рантайм-образам (web, prod) пакетные менеджеры не нужны: запуск идёт через node, миграции через /opt/prisma.
# npm, встроенный в node-образ, тянет свои зависимости (tar, cross-spawn, brace-expansion...) и даёт основную
# часть находок Trivy, поэтому удаляем его вместе с npx, corepack и yarn. apk upgrade подтягивает исправления
# alpine, вышедшие после сборки базового образа (этапы web и prod).

# --- Этап 1: dev (полный install) ---
FROM ${NODE_IMAGE} AS dev
RUN apk add --no-cache openssl libc6-compat
# Версия pnpm = packageManager в корневом package.json
RUN npm install -g pnpm@9.0.0
WORKDIR /usr/src/app
COPY . .
RUN --mount=type=cache,id=pnpm-store,target=/root/.local/share/pnpm/store \
    pnpm install --frozen-lockfile
# Prisma Client нужен и для build, и для dev-запуска
RUN pnpm --filter api exec prisma generate --schema=./src/prisma/schema.prisma

# --- Этап 2: сборка api и prod-деплой ---
FROM dev AS build
RUN pnpm --filter api build
# Путь точки входа после nest build (prisma.config.ts выносит rootDir на уровень пакета).
# Если backend изменит tsconfig.build.json, поправьте здесь и в CMD.
RUN test -f apps/api/dist/src/main.js
RUN --mount=type=cache,id=pnpm-store,target=/root/.local/share/pnpm/store \
    pnpm --filter api deploy --prod /out
# deploy не копирует dist (он в .gitignore): добавляем явно, из src оставляем только prisma
RUN cp -r apps/api/dist /out/dist && \
    cp -r /out/src/prisma /tmp/prisma && \
    rm -r /out/src && \
    mkdir -p /out/src && mv /tmp/prisma /out/src/prisma && \
    { [ ! -d /out/test ] || rm -r /out/test; }
# Prisma Client в prod-дереве; CLI берём из dev-дерева
RUN cd /out && DATABASE_URL=postgresql://x:x@localhost:5432/x \
    node /usr/src/app/apps/api/node_modules/prisma/build/index.js generate --schema=./src/prisma/schema.prisma

# --- Этап 3: prisma CLI для миграций ---
# В apps/api prisma - devDependency и в prod-дерево не попадает. Job миграций в k8s запускается из prod-образа api
# (/opt/prisma/node_modules/.bin/prisma migrate deploy), поэтому CLI кладём отдельным деревом той же версии,
# что и @prisma/client. Так миграции всегда той же версии, что и код, без отдельного образа.
# npm не видит pnpm.overrides из корня, поэтому переносим их в overrides /opt/prisma/package.json
# (кроме вложенных ключей вида a>b, у npm другой синтаксис). Иначе, например, @prisma/config ставит
# свой жёстко закреплённый effect 3.20.0 с известной уязвимостью.
FROM ${NODE_IMAGE} AS prisma-cli
COPY package.json /tmp/root-package.json
COPY apps/api/package.json /tmp/api-package.json
RUN mkdir -p /opt/prisma && node -e " \
      const root = require('/tmp/root-package.json'); \
      const api = require('/tmp/api-package.json'); \
      const overrides = Object.fromEntries( \
        Object.entries(root.pnpm?.overrides ?? {}).filter(([k]) => !k.includes('>'))); \
      require('fs').writeFileSync('/opt/prisma/package.json', JSON.stringify({ \
        private: true, dependencies: { prisma: api.devDependencies.prisma }, overrides }, null, 2));" && \
    npm install --prefix /opt/prisma --omit=dev --no-audit --no-fund

# --- Этап 4: сборка web ---
# NEXT_PUBLIC_* подставляются в бандл на этапе next build, поэтому это ARG: образ web привязан к окружению
# (хост, публичные ключи), для другого окружения нужна другая сборка. Все NEXT_PUBLIC_* публичны (попадают
# в браузер), секретов здесь быть не должно. NEXTAUTH_SECRET и прочие секреты - только runtime env (Secret в k8s).
FROM dev AS web-build
ARG NEXT_PUBLIC_API_CLIENT_URL
ARG NEXT_PUBLIC_API_SERVER_URL
ARG NEXT_PUBLIC_STRIPE_PUBLIC_KEY
ARG NEXT_PUBLIC_GOOGLE_CAPTCHA_PUBLIC_KEY
ARG NEXT_PUBLIC_GROWTHBOOK_API_HOST
ARG NEXT_PUBLIC_GROWTHBOOK_CLIENT_KEY
# Sentry (docs/sentry.md): DSN публичный. Токен загрузки sourcemaps - секрет, он передаётся не ARG, а
# BuildKit secret (id=sentry_auth_token) и не остаётся ни в слоях, ни в истории образа.
ARG NEXT_PUBLIC_SENTRY_DSN
ARG NEXT_PUBLIC_SENTRY_ENVIRONMENT
ARG SENTRY_ORG
ARG SENTRY_PROJECT
ARG SENTRY_URL
ARG SENTRY_RELEASE
# Grafana Faro (Web Vitals, docs/observability.md): адрес коллектора публичный, без него Faro не подключается
ARG NEXT_PUBLIC_FARO_URL
# Хосты бакета с картинками todo для next/image (через запятую, apps/web/shared/config/remote-images.js)
ARG NEXT_PUBLIC_IMAGE_REMOTE_HOSTS
ENV NEXT_PUBLIC_API_CLIENT_URL=${NEXT_PUBLIC_API_CLIENT_URL} \
    NEXT_PUBLIC_API_SERVER_URL=${NEXT_PUBLIC_API_SERVER_URL} \
    NEXT_PUBLIC_STRIPE_PUBLIC_KEY=${NEXT_PUBLIC_STRIPE_PUBLIC_KEY} \
    NEXT_PUBLIC_GOOGLE_CAPTCHA_PUBLIC_KEY=${NEXT_PUBLIC_GOOGLE_CAPTCHA_PUBLIC_KEY} \
    NEXT_PUBLIC_GROWTHBOOK_API_HOST=${NEXT_PUBLIC_GROWTHBOOK_API_HOST} \
    NEXT_PUBLIC_GROWTHBOOK_CLIENT_KEY=${NEXT_PUBLIC_GROWTHBOOK_CLIENT_KEY} \
    NEXT_PUBLIC_SENTRY_DSN=${NEXT_PUBLIC_SENTRY_DSN} \
    NEXT_PUBLIC_SENTRY_ENVIRONMENT=${NEXT_PUBLIC_SENTRY_ENVIRONMENT} \
    SENTRY_ORG=${SENTRY_ORG} \
    SENTRY_PROJECT=${SENTRY_PROJECT} \
    SENTRY_URL=${SENTRY_URL} \
    SENTRY_RELEASE=${SENTRY_RELEASE} \
    NEXT_PUBLIC_FARO_URL=${NEXT_PUBLIC_FARO_URL} \
    NEXT_PUBLIC_IMAGE_REMOTE_HOSTS=${NEXT_PUBLIC_IMAGE_REMOTE_HOSTS} \
    NEXT_TELEMETRY_DISABLED=1
# Без секрета (локальная сборка, PR) токен пустой: sourcemaps не загружаются, сборка проходит как раньше
RUN --mount=type=secret,id=sentry_auth_token \
    SENTRY_AUTH_TOKEN="$(cat /run/secrets/sentry_auth_token 2>/dev/null || true)" \
    pnpm --filter web build

# --- Этап 5: prod-образ web ---
# outputFileTracingRoot = корень монорепо, поэтому server.js лежит в apps/web/server.js внутри standalone.
FROM ${NODE_IMAGE} AS web
RUN apk upgrade --no-cache && apk add --no-cache tini && \
    rm -rf /usr/local/lib/node_modules/npm /usr/local/lib/node_modules/corepack /opt/yarn-* \
        /usr/local/bin/npm /usr/local/bin/npx /usr/local/bin/corepack /usr/local/bin/yarn /usr/local/bin/yarnpkg
ENV NODE_ENV=production \
    NEXT_TELEMETRY_DISABLED=1 \
    PORT=3000 \
    HOSTNAME=0.0.0.0
WORKDIR /app
COPY --from=web-build --chown=node:node /usr/src/app/apps/web/.next/standalone ./
COPY --from=web-build --chown=node:node /usr/src/app/apps/web/.next/static ./apps/web/.next/static
COPY --from=web-build --chown=node:node /usr/src/app/apps/web/public ./apps/web/public
USER node
EXPOSE 3000
HEALTHCHECK --interval=30s --timeout=5s --start-period=30s --retries=3 \
    CMD node -e "fetch('http://127.0.0.1:'+(process.env.PORT||3000)+'/').then(r=>process.exit(r.status<500?0:1)).catch(()=>process.exit(1))"
ENTRYPOINT ["/sbin/tini", "--"]
CMD ["node", "apps/web/server.js"]

# --- Этап 6: prod-образ api (последний, target по умолчанию) ---
FROM ${NODE_IMAGE} AS prod
RUN apk upgrade --no-cache && apk add --no-cache openssl tini && \
    rm -rf /usr/local/lib/node_modules/npm /usr/local/lib/node_modules/corepack /opt/yarn-* \
        /usr/local/bin/npm /usr/local/bin/npx /usr/local/bin/corepack /usr/local/bin/yarn /usr/local/bin/yarnpkg
ENV NODE_ENV=production
WORKDIR /usr/src/app
COPY --from=prisma-cli /opt/prisma /opt/prisma
COPY --from=build --chown=node:node /out ./
# Релиз для Sentry (docs/sentry.md): sha-<коммит> из CI, как у web. Объявлен после COPY, чтобы не сбрасывать их кэш.
ARG SENTRY_RELEASE
ENV SENTRY_RELEASE=${SENTRY_RELEASE}
USER node
EXPOSE 3001
HEALTHCHECK --interval=30s --timeout=5s --start-period=30s --retries=3 \
    CMD node -e "const p=process.env.SERVER_PORT||3001;fetch('http://127.0.0.1:'+p+'/health').then(r=>process.exit(r.status<500?0:1)).catch(()=>process.exit(1))"
ENTRYPOINT ["/sbin/tini", "--"]
CMD ["node", "dist/src/main.js"]
