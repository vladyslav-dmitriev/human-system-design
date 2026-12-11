import { useTranslations } from "next-intl";
import { useCallback } from "react";

import { apiErrorKey, type ApiError } from "../lib/api-error";

/**
 * Текст ошибки API для пользователя. У 5xx добавляет код ошибки (traceId),
 * чтобы по обращению в поддержку найти запрос в Grafana (docs/observability.md).
 */
export const useApiErrorMessage = () => {
  const t = useTranslations();

  return useCallback(
    ({ code, traceId }: ApiError) => {
      const message = t(apiErrorKey(code));
      return traceId
        ? `${message}. ${t("errorReference", { id: traceId })}`
        : message;
    },
    [t],
  );
};
