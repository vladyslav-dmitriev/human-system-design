/**
 * Ошибки Nest API: тело `{ statusCode, message, error, code, traceId? }`.
 * Код переводится в ключ `common.errors.<CODE>`; неизвестный код → `INTERNAL`.
 * Список кодов совпадает с `apps/api/src/common/errors/error-code.ts`.
 */
export const API_ERROR_CODES = [
  "AUTH_INVALID_CREDENTIALS",
  "AUTH_EMAIL_TAKEN",
  "AUTH_INVALID_OTP",
  "AUTH_TICKET_INVALID",
  "USER_INVALID_PASSWORD",
  "USER_EMAIL_TAKEN",
  "USER_INVALID_OTP",
  "EMAIL_TOKEN_INVALID",
  "UNAUTHORIZED",
  "CONFLICT",
  "PAYLOAD_TOO_LARGE",
  "VALIDATION_FAILED",
  "RATE_LIMITED",
  "NOT_FOUND",
  "FORBIDDEN",
  "INTERNAL",
] as const;

export type ApiErrorCode = (typeof API_ERROR_CODES)[number];

const isApiErrorCode = (value: unknown): value is ApiErrorCode =>
  typeof value === "string" &&
  (API_ERROR_CODES as readonly string[]).includes(value);

export type ApiError = {
  code: ApiErrorCode;
  /** ID трейса запроса (OpenTelemetry), только для 5xx: по нему ищем запрос в Grafana */
  traceId?: string;
};

const TRACE_ID = /^[0-9a-f]{32}$/;

const codeFromStatus = (status: number): ApiErrorCode => {
  if (status === 401) return "UNAUTHORIZED";
  if (status === 403) return "FORBIDDEN";
  if (status === 409) return "CONFLICT";
  if (status === 413) return "PAYLOAD_TOO_LARGE";
  if (status === 404) return "NOT_FOUND";
  return "INTERNAL";
};

/** Код ошибки и traceId из ответа API; тело может быть пустым или не JSON */
export const getApiError = async (response: Response): Promise<ApiError> => {
  if (response.status === 429) return { code: "RATE_LIMITED" };
  let body: unknown;
  try {
    body = await response.json();
  } catch {
    // тело не JSON
  }
  const fields = body && typeof body === "object" ? body : {};
  const code =
    "code" in fields && isApiErrorCode(fields.code)
      ? fields.code
      : codeFromStatus(response.status);
  const traceId =
    response.status >= 500 &&
    "traceId" in fields &&
    typeof fields.traceId === "string" &&
    TRACE_ID.test(fields.traceId)
      ? fields.traceId
      : undefined;
  return traceId ? { code, traceId } : { code };
};

/** Код ошибки из ответа API; тело может быть пустым или не JSON */
export const getApiErrorCode = async (
  response: Response,
): Promise<ApiErrorCode> => (await getApiError(response)).code;

/** Ключ i18n для `useTranslations("common")` */
export const apiErrorKey = (code: ApiErrorCode) => `errors.${code}` as const;
