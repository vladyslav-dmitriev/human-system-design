import type { Metadata } from "next";
import { getLocale } from "next-intl/server";
import localFont from "next/font/local";
import "../shared/styles/globals.css";

const geistSans = localFont({
  src: "../shared/fonts/GeistVF.woff",
  variable: "--font-geist-sans",
});
const geistMono = localFont({
  src: "../shared/fonts/GeistMonoVF.woff",
  variable: "--font-geist-mono",
});

// Базовый title вне [locale] (404 и global-error). Переведённое описание задаёт app/[locale]/layout.tsx
export const metadata: Metadata = {
  title: "TaskFlow",
};

export default async function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  const locale = await getLocale();

  return (
    <html lang={locale} suppressHydrationWarning>
      <body
        className={`flex flex-col min-h-screen ${geistSans.variable} ${geistMono.variable}`}
      >
        {children}
      </body>
    </html>
  );
}
