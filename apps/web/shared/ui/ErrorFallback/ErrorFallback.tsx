import type { ReactNode } from "react";
import { Card, CardContent } from "@/components/ui/card";

type ErrorFallbackProps = {
  title: string;
  description: string;
  /** Идентификатор ошибки (digest Next.js): по нему ищут запись в логах сервера */
  errorId?: string;
  /** Кнопки: повторить и перейти на главную */
  actions: ReactNode;
};

/** Общая карточка для error.tsx и global-error.tsx; сам не знает про i18n и роутинг */
export function ErrorFallback({
  title,
  description,
  errorId,
  actions,
}: ErrorFallbackProps) {
  return (
    <div className="flex items-center justify-center p-6 m-auto w-full">
      <Card className="w-full max-w-md text-center shadow-lg">
        <CardContent className="flex flex-col items-center gap-4 py-10">
          <h1 className="text-2xl font-semibold tracking-tight">{title}</h1>
          <p className="text-sm text-muted-foreground">{description}</p>
          {errorId ? (
            <p className="text-xs text-muted-foreground">{errorId}</p>
          ) : null}
          <div className="flex gap-3 mt-4">{actions}</div>
        </CardContent>
      </Card>
    </div>
  );
}
