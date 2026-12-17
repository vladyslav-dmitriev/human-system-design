import type { Metadata } from "next";
import { NextIntlClientProvider } from "next-intl";
import { getMessages, getTranslations } from "next-intl/server";
import "../../shared/styles/globals.css";

import { Providers } from "@/providers/providers";
import { Toaster } from "@/components/ui/sonner";
import { GoogleCaptchaProvider } from "@/providers/google-captcha-provider";
import { SkipLink } from "@/shared/ui/skip-link";

export async function generateMetadata({
  params,
}: {
  params: Promise<{ locale: string }>;
}): Promise<Metadata> {
  const { locale } = await params;
  const t = await getTranslations({ locale });

  // Страницы со своим title (login, create-account, лендинг) его перекрывают
  return { title: "TaskFlow", description: t("meta.description") };
}

export default async function RootLayout({
  children,
  params,
}: Readonly<{
  children: React.ReactNode;
  params: Promise<{ locale: string }>;
}>) {
  const { locale } = await params;
  const messages = await getMessages();

  // GoogleCaptchaProvider вызывает useLocale(), поэтому должен быть внутри NextIntlClientProvider
  return (
    <NextIntlClientProvider locale={locale} messages={messages}>
      <SkipLink />
      <GoogleCaptchaProvider
        siteKey={process.env.NEXT_PUBLIC_GOOGLE_CAPTCHA_PUBLIC_KEY!}
      >
        <Providers>
          {children}
          <Toaster richColors closeButton />
        </Providers>
      </GoogleCaptchaProvider>
    </NextIntlClientProvider>
  );
}
