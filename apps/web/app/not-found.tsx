import type { Metadata } from "next";
import Link from "next/link";
import { getTranslations } from "next-intl/server";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { ROUTE } from "@/constants";
import { MAIN_CONTENT_ID } from "@/shared/ui/skip-link";

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations("notFoundPage");

  return { title: `${t("metaTitle")} | TaskFlow` };
}

export default async function NotFoundPage() {
  const t = await getTranslations("notFoundPage");

  return (
    <main
      id={MAIN_CONTENT_ID}
      tabIndex={-1}
      className="flex items-center justify-center p-6 m-auto w-full outline-none"
    >
      <Card className="w-full max-w-md text-center shadow-lg">
        <CardContent className="flex flex-col items-center gap-4 py-10">
          <p className="text-7xl font-bold tracking-tight" aria-hidden="true">
            404
          </p>

          <h1 className="text-base font-medium">{t("title")}</h1>

          <p className="text-sm text-muted-foreground max-w-[300px]">
            {t("description")}
          </p>

          <div className="flex gap-3 mt-4">
            <Button asChild>
              <Link href={ROUTE.HOME}>{t("home")}</Link>
            </Button>
          </div>
        </CardContent>
      </Card>
    </main>
  );
}
