/**
 * Лёгкая проверка живости для readiness-пробы kubelet (infra/helm/app/templates/web.yaml).
 * Лежит под /api/, поэтому proxy.ts (next-intl, auth) её не трогает, а ingress отдаёт /api/ сервису api:
 * снаружи путь недоступен. Спаны этого пути отбрасывает Alloy (infra/helm/monitoring/values.yaml).
 */
export const dynamic = "force-dynamic";

export function GET() {
  return new Response("ok", {
    status: 200,
    headers: { "Cache-Control": "no-store" },
  });
}
