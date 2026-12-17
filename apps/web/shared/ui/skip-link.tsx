import { getTranslations } from "next-intl/server";

/** id основного содержимого страницы: на него ведёт SkipLink. На странице ровно один такой элемент. */
export const MAIN_CONTENT_ID = "main-content";

/**
 * Первая ссылка в документе: с клавиатуры (Tab) или скринридером можно сразу перейти
 * к содержимому, минуя шапку и сайдбар. Видна только в фокусе.
 */
export async function SkipLink() {
  const t = await getTranslations();

  return (
    <a
      href={`#${MAIN_CONTENT_ID}`}
      className="sr-only focus:not-sr-only focus:fixed focus:left-4 focus:top-4 focus:z-[100] focus:rounded-md focus:bg-background focus:px-4 focus:py-2 focus:text-sm focus:font-medium focus:text-foreground focus:shadow-lg focus:outline-none focus:ring-2 focus:ring-ring"
    >
      {t("skip_to_content")}
    </a>
  );
}
