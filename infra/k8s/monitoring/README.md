Здесь лежит SealedSecret `grafana-cloud` (namespace monitoring): ID экземпляров Prometheus, Loki и Traces (Tempo) и токен Grafana Cloud.
Токен: Cloud access policy со скоупами `metrics:write`, `logs:write` и `traces:write`.
Создаётся командой `infra/scripts/seal-secrets.sh --grafana` (значения вводятся в терминале, в git попадает только шифртекст).
Если файл уже есть, пересоздайте его с `--force` (добавился ключ `tempo-username` для трейсов, см. `docs/observability.md`).
Файл `grafana-cloud.yaml` подхватывает Application `monitoring`.
