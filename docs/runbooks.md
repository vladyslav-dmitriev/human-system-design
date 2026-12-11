# Runbooks по алертам

На эти разделы ссылается аннотация `runbook_url` в правилах `infra/terraform/alerts/rules.tf`. Заголовок раздела совпадает с именем алерта (в нижнем регистре это якорь ссылки), поэтому при переименовании правила переименуйте и раздел.

Общее:

- kubectl на проде работает через SSH на сервере: `ssh deploy@<ip сервера> 'sudo k3s kubectl -n app get pods'`. IP: `terraform output ipv4` в `infra/terraform` (адрес не меняется между `destroy` и `apply`).
- Алерты `critical` дублируются в Telegram (контакт `telegram-owner`), `warning` приходят только письмом. Если в Telegram тихо, а письма идут: проверьте токен и chat_id (Grafana -> Alerting -> Contact points -> `telegram-owner` -> Test) и что боту писали первым сообщением.
- Прод намеренно выключается `terraform destroy`. Если алерты пришли, а прод выключен, значит забыт шаг `terraform apply -var prod_enabled=false` в `infra/terraform/alerts` (см. `infra/terraform/README.md`).
- Дашборд Service Health (RED), Explore (Prometheus `grafanacloud-prom`, Loki `grafanacloud-logs`, Tempo `grafanacloud-traces`) и дашборд «API Logs & Traces» в папке `human-system-design (prod)`.
- Ошибка со свежим релизом: откатить образ (`infra/helm/app/values-prod.yaml`, предыдущий `sha-...` из истории коммитов `chore(deploy)`), ArgoCD выкатит его сам.

## ApiDown

Метрики api (`up{job="app"}`) пропали или равны 0. Сильный сигнал: под не работает или Alloy не скрейпит.

1. `kubectl -n app get pods`: `app-api` Running и Ready? Если нет, `kubectl -n app describe pod <под>` и `kubectl -n app logs <под> --previous`.
2. Под жив, а метрик нет: в Explore посмотреть `up{cluster="hsd-prod"}` по всем job; нет и kubelet, значит смотреть алерт `MetricsPipelineDown`.
3. Типичные причины: OOMKilled (алерт `PodOOMKilled`), сломанный релиз, не применились секреты, Postgres или Redis недоступны при старте.
4. Не удаётся починить за 15 минут: откатить релиз.

## ApiHighErrorRate

Больше 5% ответов api с кодом 5xx за 5 минут.

1. Дашборд Service Health (RED): какие маршруты (`route`) отдают 5xx.
2. Логи: в «API Logs & Traces» или Loki `{cluster="hsd-prod", namespace="app", container="api"} | json | level >= 50`.
3. Трейс запроса: в логе кнопка «Открыть трейс» по `trace_id`, посмотреть спан с ошибкой (БД, Redis, внешний сервис).
4. Типичные причины: недоступна БД или Redis, исчерпаны соединения, ошибка нового релиза, сбой внешнего API (Stripe, SendGrid).

## ApiHighLatencyP95

p95 времени ответа выше 1 секунды 10 минут.

1. Service Health (RED): какой маршрут медленный; Tempo: `{ resource.service.name = "hsd-api" && duration > 1s }`.
2. В трейсе найти самый длинный спан (SQL, внешний HTTP, Redis).
3. Причины: тяжёлый запрос без индекса, нехватка CPU или памяти на сервере (`NodeMemoryHigh`), холодный старт после выката.

## PodNotReady

Под в namespace `app` пять минут не готов принимать трафик.

1. `kubectl -n app get pods`, `kubectl -n app describe pod <под>`: причина в событиях (readiness probe, образ, ресурсы).
2. Постоянно перезапускается: см. `PodRestartingOften`.
3. Свежий выкат: откатить релиз.

## PodRestartingOften

Контейнер в `app` перезапустился больше 3 раз за 15 минут (CrashLoop).

1. `kubectl -n app logs <под> --previous`: последние строки перед падением.
2. `kubectl -n app describe pod <под>`: `Last State` и `Reason` (OOMKilled, Error).
3. Причины: ошибка конфигурации или секрета, недоступная зависимость, нехватка памяти. Если OOMKilled, см. `PodOOMKilled`.

## PostgresBackupStale

Последний успешный бэкап Postgres в R2 был больше 36 часов назад.

1. `kubectl -n app get cronjob postgres-backup` и `kubectl -n app get jobs`: последний job успешен?
2. Логи job: `kubectl -n app logs job/<имя job>` (чаще всего ключи R2 или нет места).
3. Выполнить бэкап вручную: `kubectl -n app create job --from=cronjob/postgres-backup backup-manual`.
4. Если сервер только что пересоздан и CronJob ещё ни разу не работал, алерт ложный и пройдёт после первого запуска.

## SiteDown

Меньше половины проверок Synthetic Monitoring для `hsd-web` успешны за 10 минут.

1. Открыть `https://app.vladyslavdmitriev.com` самому. Не открывается: `kubectl -n app get pods`, Traefik (на k3s в `kube-system`: `kubectl -n kube-system get pods | grep traefik`), сертификат и DNS.
2. Открывается, а проверки падают: смотреть вкладку Synthetic Monitoring (какая точка и код ответа).
3. Причины: упал web или ingress, истёк сертификат (`TlsCertificateExpiresSoon`), A-запись домена не указывает на сервер после `apply`.

## ApiHealthDown

`/api/health` не отвечает снаружи (меньше половины проверок успешны за 10 минут).

1. `curl -i https://app.vladyslavdmitriev.com/api/health`.
2. Если 502 или 503: api не готов, см. `ApiDown` и `PodNotReady`.
3. Если `SiteDown` не сработал, а этот сработал: проблема в api или в маршруте `/api` на ingress.

## TlsCertificateExpiresSoon

Сертификат сайта истекает меньше чем через 14 дней: не сработало автопродление cert-manager.

1. `kubectl get certificate -A`, `kubectl describe certificate <имя> -n app`: причина в событиях.
2. `kubectl -n cert-manager logs deploy/cert-manager --tail=100`: чаще всего не проходит HTTP-01 (DNS не на сервер, режим Cloudflare «Proxied» вместо «DNS only», порт 80 закрыт).
3. После исправления продление запускается само.

## NodeDiskAlmostFull

Диск сервера заполнен больше чем на 85%.

1. `ssh deploy@<ip> 'df -h /; sudo du -xh /var/lib/rancher --max-depth=2 | sort -h | tail'`.
2. Типичные причины: образы контейнеров, логи, том Postgres (см. `PostgresVolumeAlmostFull`).
3. Очистка образов: `sudo k3s crictl rmi --prune`.

## NodeMemoryHigh

На сервере занято больше 90% памяти больше 10 минут (на сервере 4 ГБ).

1. `ssh deploy@<ip> 'free -h; sudo k3s kubectl top pods -A --sort-by=memory | head'`.
2. Кто больше всего: Alloy, api, rabbitmq, postgres. Если растёт api или Alloy, возможна утечка; перезапуск пода как временная мера.
3. Не помогает: поднять тип сервера или снизить нагрузку (`OTEL_TRACES_SAMPLER_ARG`, `LOG_LEVEL`).

## PodOOMKilled

Контейнер в `app` убит по памяти и перезапустился за последние 10 минут.

1. `kubectl -n app describe pod <под>`: в `Last State` причина `OOMKilled`, видно, какой контейнер.
2. Сравнить использование с лимитом: Explore, `container_memory_working_set_bytes{namespace="app"}` и лимит в `infra/helm/app/values-prod.yaml` (`api.resources.limits.memory`, сейчас 512 Mi).
3. Всплеск после включения трейсов: снизить `OTEL_TRACES_SAMPLER_ARG`. Утечка: смотреть, растёт ли память линейно между перезапусками.
4. Поднять лимит можно, если на узле есть запас (`NodeMemoryHigh`).

## PodMemoryNearLimit

Контейнер в `app` использует больше 90% лимита памяти больше 10 минут: предвестник `PodOOMKilled`.

1. Определить контейнер: Explore, запрос из правила без `max(...)`.
2. Решить заранее: поднять лимит или найти причину роста (трейсы, большой ответ, утечка). Срочных действий не требует, но не оставляйте надолго.

## PostgresVolumeAlmostFull

Том (PVC) в `app` заполнен больше чем на 85%.

1. `kubectl -n app get pvc` и Explore: `kubelet_volume_stats_used_bytes{namespace="app"}`, какой именно том (postgres, redis, rabbitmq).
2. Postgres: размер таблиц (`\dt+` в psql), старые данные, раздувшиеся индексы; `VACUUM` по необходимости.
3. Увеличить том (`infra/helm/deps`, размер PVC) только если правка поддерживается классом хранилища; иначе перенос через бэкап: `PostgresBackupStale` не должен быть активен.

## MetricsPipelineDown

Метрики кластера не приходят в Grafana Cloud больше 10 минут (нет `up` у kubelet). Остальные алерты в это время слепы.

1. `kubectl -n monitoring get pods`: поды Alloy (`monitoring-alloy-metrics`, `-logs`, `-receiver`) Running?
2. `kubectl -n monitoring logs <под alloy-metrics> --tail=100`: ошибки отправки (401 и 403 означают проблему токена, `seal-secrets.sh --grafana`; 429 лимиты Free).
3. Нехватка памяти на узле (`NodeMemoryHigh`) тоже останавливает Alloy.
4. Если прод только что поднят, дождитесь готовности подов (до 10 минут), алерт пройдёт сам.

## ApiErrorLogsSpike

В логах api больше 5 записей уровня error и выше (pino, `level >= 50`) за 5 минут.

1. Открыть «API Logs & Traces» или Loki: `{cluster="hsd-prod", namespace="app", container="api"} | json | level >= 50`.
2. Сгруппировать по сообщению: `sum by (msg) (count_over_time({cluster="hsd-prod", namespace="app", container="api"} | json | level >= 50 [15m]))`.
3. По `trace_id` из записи открыть трейс и найти причину. Единичные ошибки клиента (4xx) сюда не попадают, это уровень 40.
4. Если ошибок много, а `ApiHighErrorRate` не сработал, речь про фоновые задачи (очереди, письма, платежи): смотреть `context` в записи.

## WebSsrErrorLogs

В логах web (Next.js, контейнер `web`) больше 3 строк об ошибках (`Error`, `Exception`, `unhandled`, `uncaught`, `⨯`) за 10 минут. Web пишет обычный текст (не JSON) и штатных строк почти не пишет, поэтому любая такая строка значит ошибку серверного рендера, server action или необработанное исключение. Один сбой печатает несколько строк (сообщение, стек `    at ...`, `Read more`); стек в запрос не попадает, так что считается примерно одна строка на ошибку.

1. Посмотреть строки: Loki `{cluster="hsd-prod", namespace="app", container="web"} |~ "(Error|Exception|unhandled|uncaught|⨯)" !~ "^ +at "` или панель «Ошибки серверного рендера web» на дашборде «API Logs & Traces». Полный текст со стеком: `kubectl -n app logs deploy/app-web --since=15m`.
2. `Failed to find Server Action` / `Server Reference ID did not match`: страница в браузере осталась от старого релиза и вызывает server action, которого в новом образе уже нет. Бывает единичными строками сразу после выката и проходит само после обновления страницы; если идёт без выката, проверить, что у web нет двух разных версий образа (`kubectl -n app get pods -o wide`).
3. Ошибки при каждом запросе страницы: трейс `hsd-web` с ошибкой в Tempo (`{ resource.service.name = "hsd-web" && status = error }`), чаще всего недоступен api (`ApiDown`, `ApiHighErrorRate`) или упал серверный компонент после релиза. После свежего релиза откатить образ.
4. `SiteDown` и `PodRestartingOften` одновременно: web падает целиком, смотреть `kubectl -n app logs deploy/app-web --previous`.

## RabbitMQ

Дашборд «Dependencies: очереди и RabbitMQ» в папке `human-system-design (prod)`. Метрики RabbitMQ приходят скрейпом порта 15692 (job `rabbitmq`).

## RabbitMQDown

Метрики RabbitMQ (`up{job="rabbitmq"}`) пропали или равны 0 больше 3 минут.

1. `kubectl -n app get pod rabbitmq-0` и `kubectl -n app logs rabbitmq-0 --previous`.
2. CrashLoopBackOff с `Cookie file /var/lib/rabbitmq/.erlang.cookie must be accessible by owner only`: права cookie; исправляет init-контейнер `fix-cookie-perms` в `infra/helm/deps/templates/rabbitmq.yaml`. Если он есть и под всё равно падает, удалить под (`kubectl -n app delete pod rabbitmq-0`), данные на PVC сохранятся.
3. OOMKilled: смотреть `PodOOMKilled` и память процесса на дашборде Dependencies (лимит пода 512 Mi). Диск: `PostgresVolumeAlmostFull` покажет и том RabbitMQ.
4. api переподключается к брокеру сам (повторы с паузой 5 до 30 секунд, после этого в логах «RabbitMQ восстановлен…», проверено на проде 2026-12-11). Если через минуту после Ready брокера консьюмеров всё нет (`rabbitmq_consumers` = 0, см. `RabbitMQNoConsumers`), перезапустить api: `kubectl -n app rollout restart deployment/app-api`.

## RabbitMQNoConsumers

В RabbitMQ нет ни одного консьюмера больше 5 минут (`rabbitmq_consumers` = 0), хотя сам брокер жив. Письма и события из очередей не обрабатываются.

1. Логи api: `kubectl -n app logs deploy/app-api | grep -i rabbit`. Строки «Связь с RabbitMQ потеряна» и «не удалось подключиться (попытка N)» значат, что api ждёт брокер и повторяет подключение сам; «RabbitMQ восстановлен…» значит, что консьюмеры снова зарегистрированы.
2. Попыток нет, а консьюмеров нет: перезапустить api, `kubectl -n app rollout restart deployment/app-api`. После этого в логах должно быть «Консьюмер запущен для ...».
3. Консьюмеры были и пропали без рестарта api: смотреть обрыв соединения в логах RabbitMQ и подключения на дашборде Dependencies.

## RabbitMQBacklog

В очередях RabbitMQ больше 100 готовых сообщений 15 минут.

1. Дашборд Dependencies: растут ли `ready` и `unacked`, сколько консьюмеров.
2. Консьюмеров нет: `RabbitMQNoConsumers`. Консьюмеры есть, а очередь растёт: обработчик письма зависает или медленно работает, смотреть логи api (`context` EmailConsumer) и ответы провайдера (`EmailSendFailing`).
3. Разовый всплеск после рассылки проходит сам; если очередь не убывает, перезапустить api.

## QueueOldestJobTooOld

Самая старая ожидающая задача BullMQ (`email-queue`, `pdf-queue`, `payment-queue`) ждёт больше 10 минут.

1. Дашборд Dependencies: какая очередь (метка `queue`), сколько `active` и `waiting`.
2. Логи api с `context` процессора этой очереди: воркер упал или завис на внешнем вызове (Stripe, SendGrid, генерация PDF).
3. Redis: `kubectl -n app get pod redis-0`, очередь живёт в Redis. Если Redis перезапускался, воркеры могли потерять соединение: `kubectl -n app rollout restart deployment/app-api`.
4. `payment-queue`: задержка платежей, действовать сразу.

## QueueJobsExhausted

Задача BullMQ исчерпала все повторы (`bullmq_jobs_exhausted_total` вырос). Задача потеряна, нужна ручная проверка.

1. Какая очередь: дашборд Dependencies, панель про `exhausted`.
2. Причина: Loki `{cluster="hsd-prod", namespace="app", container="api"} | json | level >= 50`, искать запись про последнюю попытку (`context` процессора).
3. `payment-queue`: найти событие Stripe в панели Stripe (Developers → Events), сверить, обработан ли платёж, при необходимости переотправить событие из Stripe. `email-queue`: письмо не доставлено, проверить провайдера. `pdf-queue`: повторить генерацию вручную.
4. Первое срабатывание после рестарта api может не попасть в `increase()`: счётчик создаётся при первом событии. Если алерт не сработал, а потеря видна в логах, это оно.

## StripeWebhookEnqueueFailed

Вебхук Stripe принят, но не поставлен в очередь (`status="enqueue_failed"`): событие оплаты может быть потеряно, а Stripe ретраит только при ответе не 2xx.

1. Логи api по `stripe` и `enqueue` (уровень error): Redis недоступен? `kubectl -n app get pod redis-0`.
2. В Stripe (Developers → Webhooks → endpoint) найти неудачную доставку и переотправить событие после починки.
3. Сверить платежи пользователей за период сбоя с Stripe вручную.

## StripeWebhookInvalidSignature

Больше 5 вебхуков Stripe с неверной подписью за 15 минут.

1. Секрет `STRIPE_WEBHOOK_SECRET` не совпадает с endpoint в Stripe (после смены секрета или пересоздания endpoint): сверить значение в SealedSecret `app` с «Signing secret» в Stripe.
2. Подписи в порядке, а запросы приходят: кто-то шлёт запросы на endpoint вебхука, ограничить по IP или оставить как есть (отклоняются, платежи не затронуты).

## PaymentsFailing

Больше 2 неудачных обработок платежа за 30 минут (`payments_total{status="failed"}`).

1. Дашборд Business: тип платежа и кто падает, в логах api запись с `context` обработчика платежей.
2. Типичные причины: БД недоступна, пользователь не найден по `customer`, ошибка в нового релизе. Проверить, не растёт ли `ApiHighErrorRate`.
3. Сверить в Stripe, прошёл ли платёж, и довести подписку вручную при необходимости.

## EmailSendFailing

Больше 5 неудачных отправок писем за 30 минут.

1. Дашборд Business: какой провайдер (`sendgrid` или `resend`) и статус.
2. Логи api с ответом провайдера: недействительный ключ (`SENDGRID_API_KEY`), исчерпан лимит, домен отправителя не подтверждён.
3. Статус самого провайдера на его странице статуса. Письма в `email-queue` повторяются сами; если повторы исчерпаны, будет `QueueJobsExhausted`.

## SmsSendFailing

Больше 3 неудачных отправок SMS за 30 минут.

1. Дашборд Business: панель SMS по провайдеру и статусу (`failed` и `rate_limited`).
2. Логи api с ответом провайдера SMS: ключ, баланс, неверный формат номера.
3. Проверить баланс и статус провайдера.

## StripeWebhooksSilent

За 7 дней не принято ни одного вебхука Stripe. Правило выключено по умолчанию и включается переменной `payments_silence_alert = true` в `infra/terraform/alerts`, когда платежи идут регулярно.

1. В Stripe (Developers → Webhooks) проверить, что endpoint активен и доставки не отключены из-за ошибок.
2. Адрес endpoint совпадает с продом (`terraform output` / ingress), сертификат валиден (`TlsCertificateExpiresSoon`).
3. Если платежей не было по делу (тихая неделя), снизить окно или выключить правило.

## Лимиты Grafana Cloud Free

Три алерта группы `limits` срабатывают при 80% лимитов тарифа Free и берут данные из встроенного источника `grafanacloud-usage`; лимиты читаются из самих метрик (`grafanacloud_org_*_included_*`). Дашборд «Grafana Cloud: лимиты Free» в папке `human-system-design (prod)`. После превышения лимита Grafana Cloud начинает отбрасывать данные (или переводит на платный план), поэтому реагировать надо до 100%.

## GrafanaCloudSeriesNearLimit

Активных серий метрик больше 80% лимита (8 тыс. из 10 тыс.) 15 минут. Показатель текущий, а не накопительный: после удаления лишних серий он падает сам через несколько минут.

1. Что выросло: Explore (`grafanacloud-prom`), `topk(10, count by (__name__) ({cluster="hsd-prod"}))` и `topk(10, count by (job) ({cluster="hsd-prod"}))`. Раздел «Cardinality management» в Grafana Cloud даёт то же по интерфейсу.
2. Типичные причины: новые метрики приложения с неограниченной меткой (id, путь с параметрами), подключённый скрейп с сотнями серий (RabbitMQ, node-exporter), массовые перезапуски подов (у каждого пода свои серии).
3. Отфильтровать лишнее в `infra/helm/monitoring/values.yaml` (`metricsTuning.excludeMetrics` у нужной фичи, образец: `erlang_vm_.*` у `annotationAutodiscovery`) или убрать метку в коде api. Старые серии перестают считаться активными примерно через 20-30 минут после того, как данные прекратили приходить.
4. Жёсткий лимит приёма на стороне Grafana Cloud выше (15 тыс. на стек), но на Free сверх 10 тыс. начинается платное использование.

## GrafanaCloudLogsNearLimit

За текущий расчётный месяц принято больше 80% лимита логов (40 ГБ из 50 ГБ). Накопительный показатель: сам не падает до начала следующего месяца.

1. Что льёт: Explore (`grafanacloud-logs`), `sum by (namespace, container) (bytes_over_time({cluster="hsd-prod"}[1h]))`, затем строки самого шумного контейнера. Скорость приёма сейчас: панель «Приём логов и трейсов» на дашборде лимитов.
2. Частые виновники: повторяющаяся ошибка в цикле (см. `ApiErrorLogsSpike`, `WebSsrErrorLogs`), `LOG_LEVEL=debug` в проде, access-логи проб и `/metrics`.
3. Снизить `LOG_LEVEL` (`infra/helm/app/values-prod.yaml`), добавить `stage.drop` для шумных строк в `podLogsViaLoki.extraLogProcessingStages` в `infra/helm/monitoring/values.yaml`. Хранение 14 дней, поэтому удаление уже принятого ничего не вернёт.
4. Если логи нужны и объём вырос по делу, обсудить платный план: сверх лимита Free логи тарифицируются.

## GrafanaCloudTracesNearLimit

За текущий расчётный месяц принято больше 80% лимита трейсов (40 ГБ из 50 ГБ). Накопительный показатель, обнуляется в начале месяца.

1. Скорость приёма: панель «Приём логов и трейсов» на дашборде лимитов; что именно льётся: Explore (`grafanacloud-traces`), поиск `{ resource.service.name = "hsd-web" }` и `hsd-api`, сортировка по числу спанов.
2. Снизить долю сэмплирования: `OTEL_TRACES_SAMPLER_ARG` (сейчас `"1.0"`, то есть 100%) в `config.api` и `config.web` в `infra/helm/app/values-prod.yaml`, например `"0.2"`.
3. Отбросить шум в Alloy `alloy-receiver`: в `infra/helm/monitoring/values.yaml` у `applicationObservability.traces.filters.span` уже убраны спаны readiness-пробы `GET /`; по тому же образцу добавить фильтры (условия OTTL) для других шумных спанов.
