"use client";

import React, { createContext, useContext, useEffect, useState } from "react";
import { useTranslations } from "next-intl";
import { useSession } from "next-auth/react";
import { AppSidebar } from "@/widgets/sidebar/sidebar";
import { usePathname } from "@/i18n/navigation";
import { Header } from "../header";
import { MAIN_CONTENT_ID } from "@/shared/ui/skip-link";

const SidebarContext = createContext({
  isOpen: true,
  toggle: () => {},
});

export const useMySidebar = () => useContext(SidebarContext);

const DESKTOP_QUERY = "(min-width: 768px)";

export function SidebarWrapper({ children }: { children: React.ReactNode }) {
  const [isOpen, setIsOpen] = useState(true);
  const [isMobile, setIsMobile] = useState(false);
  const { data: session, status } = useSession();
  const pathname = usePathname();
  const t = useTranslations();

  // На узких экранах сайдбар по умолчанию свёрнут (иначе он съедает 160px из 375)
  // и открывается поверх содержимого, а не сдвигает его
  useEffect(() => {
    const desktop = window.matchMedia(DESKTOP_QUERY);
    const sync = () => setIsMobile(!desktop.matches);

    if (!desktop.matches) {
      // eslint-disable-next-line react-hooks/set-state-in-effect -- значение известно только в браузере
      setIsOpen(false);
    }

    sync();
    desktop.addEventListener("change", sync);

    return () => desktop.removeEventListener("change", sync);
  }, []);

  // На телефоне открытый сайдбар закрывается после перехода по пункту меню
  useEffect(() => {
    if (window.matchMedia(DESKTOP_QUERY).matches) {
      return;
    }

    // eslint-disable-next-line react-hooks/set-state-in-effect -- реакция на смену маршрута
    setIsOpen(false);
  }, [pathname]);

  // Esc закрывает сайдбар, открытый поверх содержимого
  const isOverlay = isMobile && isOpen;

  useEffect(() => {
    if (!isOverlay) {
      return;
    }

    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        setIsOpen(false);
      }
    };

    document.addEventListener("keydown", onKeyDown);

    return () => document.removeEventListener("keydown", onKeyDown);
  }, [isOverlay]);

  const toggle = () => setIsOpen(!isOpen);

  const isLoading = status === "loading";
  const hasNoSession = !session && !isLoading;

  // Если пользователь точно НЕ авторизован (и загрузка завершена),
  // рендерим чистую страницу без сайдбара (например, для страниц Login/Register)
  if (hasNoSession) {
    return (
      <>
        <Header isOpenSidebar={isOpen} onToggleSidebar={toggle} />
        <main
          id={MAIN_CONTENT_ID}
          tabIndex={-1}
          className="flex flex-1 flex-col outline-none"
        >
          {children}
        </main>
      </>
    );
  }

  // Для состояний "loading" и "authenticated" рендерим ИДЕНТИЧНУЮ структуру отступов.
  // Это полностью убирает прыжки UI при гидратации.
  return (
    <SidebarContext.Provider value={{ isOpen, toggle }}>
      <div className="flex min-h-screen w-full bg-background text-foreground overflow-x-hidden antialiased">
        {/* Сайдбар рендерится только когда сессия готова, но место под него зарезервировано */}
        {!isLoading && session && <AppSidebar isOpen={isOpen} />}

        {/* Затемнение под открытым сайдбаром на телефоне: клик по нему закрывает меню */}
        {isOverlay && !isLoading && session && (
          <button
            type="button"
            aria-label={t("menu_collapse")}
            tabIndex={-1}
            onClick={() => setIsOpen(false)}
            className="fixed inset-0 z-[15] bg-black/40 md:hidden"
          />
        )}

        <div
          className={`flex flex-col min-h-screen min-w-0 transition-all duration-300 ease-in-out ${
            isOpen ? "pl-13 md:pl-40" : "pl-13"
          } w-full`}
        >
          <Header isOpenSidebar={isOpen} onToggleSidebar={toggle} />

          <main
            id={MAIN_CONTENT_ID}
            tabIndex={-1}
            className="outline-none flex-1 p-4 sm:p-6 md:p-8 overflow-y-auto max-w-5xl w-full mx-auto"
          >
            {children}
          </main>
        </div>
      </div>
    </SidebarContext.Provider>
  );
}
