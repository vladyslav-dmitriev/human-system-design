import { headers } from "next/headers";
import { NextIntlClientProvider } from "next-intl";
import { getMessages } from "next-intl/server";
import "../../shared/styles/globals.css";

import { Providers } from "@/providers/providers";
import { Toaster } from "@/components/ui/sonner";
import { GoogleCaptchaProvider } from "@/providers/google-captcha-provider";
import { NONCE_HEADER } from "@/shared/lib/csp";
export default async function RootLayout({
  children,
  params,
}: Readonly<{
  children: React.ReactNode;
  params: Promise<{ locale: string }>;
}>) {
  const { locale } = await params;
  // headers() делает рендер динамическим: nonce новый на каждый запрос, статичный HTML его бы не получил
  const [messages, requestHeaders] = await Promise.all([
    getMessages(),
    headers(),
  ]);
  const nonce = requestHeaders.get(NONCE_HEADER) ?? undefined;

  // GoogleCaptchaProvider вызывает useLocale(), поэтому должен быть внутри NextIntlClientProvider
  return (
    <NextIntlClientProvider locale={locale} messages={messages}>
      <GoogleCaptchaProvider
        siteKey={process.env.NEXT_PUBLIC_GOOGLE_CAPTCHA_PUBLIC_KEY!}
      >
        <Providers nonce={nonce}>
          {children}
          <Toaster richColors closeButton />
        </Providers>
      </GoogleCaptchaProvider>
    </NextIntlClientProvider>
  );
}
