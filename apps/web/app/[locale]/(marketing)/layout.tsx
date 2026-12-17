import { LandingFooter, LandingNav } from "@/widgets/landing";
import { MAIN_CONTENT_ID } from "@/shared/ui/skip-link";

export default function MarketingLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    <div className="flex min-h-screen w-full flex-col bg-background font-[family-name:var(--font-geist-sans)] text-foreground antialiased">
      <LandingNav />
      <main id={MAIN_CONTENT_ID} tabIndex={-1} className="flex-1 outline-none">
        {children}
      </main>
      <LandingFooter />
    </div>
  );
}
