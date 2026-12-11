import * as Sentry from "@sentry/nextjs";
import { signOut } from "next-auth/react";

import { getPathLocale, normalizePath } from "./normalize-path";
import { getApiError, getApiErrorCode } from "./api-error";
import { SESSION_EXPIRED_PARAM } from "../../constants";
import { buildLoginHref } from "../utils/guards";

let redirecting = false;

/**
 * Сессия отозвана api (`401 UNAUTHORIZED`, например после смены пароля):
 * завершаем сессию next-auth и ведём на логин той же локали с callbackUrl.
 */
export async function expireSession() {
  if (typeof window === "undefined" || redirecting) return;
  redirecting = true;

  try {
    await signOut({ redirect: false });
  } catch {
    // cookie всё равно сбросит proxy на странице логина (sessionExpired)
  }

  const { pathname, search } = window.location;
  const locale = getPathLocale(pathname);
  const prefix = locale ? `/${locale}` : "";
  const login = buildLoginHref(normalizePath(pathname), search);

  window.location.assign(`${prefix}${login}&${SESSION_EXPIRED_PARAM}=1`);
}

/**
 * `fetch` для запросов браузера к api: на `401 UNAUTHORIZED` выходит из сессии
 * и редиректит на логин, у 5xx пишет traceId в breadcrumb Sentry.
 * Ответ возвращается как есть (тело не потреблено).
 */
export async function apiFetch(
  input: RequestInfo | URL,
  init?: RequestInit,
): Promise<Response> {
  const response = await fetch(input, init);

  if (response.status === 401) {
    const code = await getApiErrorCode(response.clone());
    if (code === "UNAUTHORIZED") await expireSession();
  }

  // traceId ошибки 5xx попадает в контекст следующего события Sentry: по нему запрос ищется в Grafana
  if (response.status >= 500) {
    const { traceId } = await getApiError(response.clone());
    if (traceId) {
      Sentry.addBreadcrumb({
        category: "api",
        level: "error",
        message: `API ${response.status}`,
        data: { status: response.status, traceId },
      });
    }
  }

  return response;
}
