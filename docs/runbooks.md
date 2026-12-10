# Runbooks по алертам

На эти разделы ссылается аннотация `runbook_url` в правилах `infra/terraform/alerts/rules.tf`. Заголовок раздела совпадает с именем алерта (в нижнем регистре это якорь ссылки), поэтому при переименовании правила переименуйте и раздел.

Общее:

- kubectl на проде работает через SSH на сервере: `ssh deploy@<ip сервера> 'sudo k3s kubectl -n app get pods'`. IP: `terraform output ipv4` в `infra/terraform` (адрес не меняется между `destroy` и `apply`).
- Прод намеренно выключается `terraform destroy`. Если алерты пришли, а прод выключен, значит забыт шаг `terraform apply -var prod_enabled=false` в `infra/terraform/alerts` (см. `infra/terraform/README.md`).
- Дашборд API Overview, Explore (Prometheus `grafanacloud-prom`, Loki `grafanacloud-logs`, Tempo `grafanacloud-traces`) и дашборд «API Logs & Traces» в папке `human-system-design (prod)`.
- Ошибка со свежим релизом: откатить образ (`infra/helm/app/values-prod.yaml`, предыдущий `sha-...` из истории коммитов `chore(deploy)`), ArgoCD выкатит его сам.

## ApiDown

Метрики api (`up{job="app"}`) пропали или равны 0. Сильный сигнал: под не работает или Alloy не скрейпит.

1. `kubectl -n app get pods`: `app-api` Running и Ready? Если нет, `kubectl -n app describe pod <под>` и `kubectl -n app logs <под> --previous`.
2. Под жив, а метрик нет: в Explore посмотреть `up{cluster="hsd-prod"}` по всем job; нет и kubelet, значит смотреть алерт `MetricsPipelineDown`.
3. Типичные причины: OOMKilled (алерт `PodOOMKilled`), сломанный релиз, не применились секреты, Postgres или Redis недоступны при старте.
4. Не удаётся починить за 15 минут: откатить релиз.

## ApiHighErrorRate

Больше 5% ответов api с кодом 5xx за 5 минут.

1. Дашборд API Overview: какие маршруты (`route`) отдают 5xx.
2. Логи: в «API Logs & Traces» или Loki `{cluster="hsd-prod", namespace="app", container="api"} | json | level >= 50`.
3. Трейс запроса: в логе кнопка «Открыть трейс» по `trace_id`, посмотреть спан с ошибкой (БД, Redis, внешний сервис).
4. Типичные причины: недоступна БД или Redis, исчерпаны соединения, ошибка нового релиза, сбой внешнего API (Stripe, SendGrid).

## ApiHighLatencyP95

p95 времени ответа выше 1 секунды 10 минут.

1. API Overview: какой маршрут медленный; Tempo: `{ resource.service.name = "hsd-api" && duration > 1s }`.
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
