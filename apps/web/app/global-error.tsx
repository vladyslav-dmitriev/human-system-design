"use client";

import { useEffect, useState } from "react";
import * as Sentry from "@sentry/nextjs";
import { defaultLocale, locales } from "@repo/i18n";
import en from "@repo/i18n/messages/en/common.json";
import uk from "@repo/i18n/messages/uk/common.json";
import { Button } from "@/components/ui/button";
import { ROUTE } from "@/constants";
import { ErrorFallback } from "@/shared/ui/ErrorFallback/ErrorFallback";
import "../shared/styles/globals.css";

const MESSAGES = { en: en.errorPage, uk: uk.errorPage };

/** Локаль из первого сегмента URL: провайдера next-intl здесь нет, root layout заменён */
function detectLocale(): keyof typeof MESSAGES {
  const segment = window.location.pathname.split("/")[1] ?? "";

  return (locales as readonly string[]).includes(segment)
    ? (segment as keyof typeof MESSAGES)
    : (defaultLocale as keyof typeof MESSAGES);
}

/**
 * Ошибка в корневом layout (всё, что выше app/[locale]/error.tsx). Заменяет весь документ,
 * поэтому рисует свои <html> и <body>. Тексты берём напрямую из @repo/i18n.
 */
export default function GlobalError({
  error,
  reset,
}: {
  error: Error & { digest?: string };
  reset: () => void;
}) {
  const [locale, setLocale] = useState<keyof typeof MESSAGES>(
    defaultLocale as keyof typeof MESSAGES,
  );
  const t = MESSAGES[locale];

  useEffect(() => {
    Sentry.captureException(error);
  }, [error]);

  useEffect(() => {
    setLocale(detectLocale());
  }, []);

  return (
    <html lang={locale}>
      <body className="flex flex-col min-h-screen">
        <ErrorFallback
          title={t.title}
          description={t.description}
          errorId={
            error.digest ? t.errorId.replace("{id}", error.digest) : undefined
          }
          actions={
            <>
              <Button onClick={reset}>{t.retry}</Button>
              <Button variant="outline" asChild>
                <a href={ROUTE.HOME}>{t.home}</a>
              </Button>
            </>
          }
        />
      </body>
    </html>
  );
}
