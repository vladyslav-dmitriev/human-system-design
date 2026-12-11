"use client";

import { useEffect } from "react";
import * as Sentry from "@sentry/nextjs";
import { useTranslations } from "next-intl";
import { Button } from "@/components/ui/button";
import { ROUTE } from "@/constants";
import { Link } from "@/i18n/navigation";
import { ErrorFallback } from "@/shared/ui/ErrorFallback/ErrorFallback";

/** Ошибка внутри страницы (в рамках layout локали): показываем карточку и отправляем в Sentry */
export default function LocaleError({
  error,
  reset,
}: {
  error: Error & { digest?: string };
  reset: () => void;
}) {
  const t = useTranslations("errorPage");

  useEffect(() => {
    Sentry.captureException(error);
  }, [error]);

  return (
    <ErrorFallback
      title={t("title")}
      description={t("description")}
      errorId={error.digest ? t("errorId", { id: error.digest }) : undefined}
      actions={
        <>
          <Button onClick={reset}>{t("retry")}</Button>
          <Button variant="outline" asChild>
            <Link href={ROUTE.HOME}>{t("home")}</Link>
          </Button>
        </>
      }
    />
  );
}
