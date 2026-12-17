"use client";

import { SessionProvider } from "next-auth/react";
import { ThemeProvider } from "next-themes";

import { GBProvider } from "./growth-book-provider";

type ProvidersProps = {
  children: React.ReactNode;
  /** nonce CSP для inline-скрипта next-themes (без него скрипт темы блокируется) */
  nonce?: string;
};

export function Providers({ children, nonce }: ProvidersProps) {
  return (
    <ThemeProvider
      attribute="class"
      defaultTheme="system"
      enableSystem
      nonce={nonce}
    >
      <SessionProvider>
        <GBProvider>{children}</GBProvider>
      </SessionProvider>
    </ThemeProvider>
  );
}
