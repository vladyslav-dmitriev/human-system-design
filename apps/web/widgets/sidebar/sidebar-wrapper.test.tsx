import "@testing-library/jest-dom";
import { act, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const nav = vi.hoisted(() => ({ pathname: "/todos" }));

vi.mock("next-auth/react", () => ({
  useSession: () => ({
    data: { user: { email: "a@example.test" } },
    status: "authenticated",
  }),
}));
vi.mock("@/i18n/navigation", () => ({ usePathname: () => nav.pathname }));
vi.mock("next-intl", () => ({ useTranslations: () => (k: string) => k }));
vi.mock("@/widgets/sidebar/sidebar", () => ({
  AppSidebar: ({ isOpen }: { isOpen: boolean }) => (
    <aside data-testid="sidebar" data-open={String(isOpen)} />
  ),
}));
vi.mock("../header", () => ({
  Header: ({ onToggleSidebar }: { onToggleSidebar(): void }) => (
    <button type="button" onClick={onToggleSidebar}>
      toggle
    </button>
  ),
}));

import { SidebarWrapper } from "./sidebar-wrapper";

const setViewport = (desktop: boolean) => {
  window.matchMedia = vi.fn().mockImplementation((query: string) => ({
    matches: desktop,
    media: query,
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
  })) as never;
};

const isOpen = () => screen.getByTestId("sidebar").dataset.open === "true";
const overlay = () => screen.queryByRole("button", { name: "menu_collapse" });

describe("SidebarWrapper", () => {
  beforeEach(() => {
    nav.pathname = "/todos";
  });

  afterEach(() => vi.restoreAllMocks());

  it("renders a single main landmark that the skip link targets", () => {
    setViewport(true);
    render(<SidebarWrapper>content</SidebarWrapper>);

    const main = screen.getByRole("main");

    expect(main).toHaveAttribute("id", "main-content");
    expect(main).toHaveAttribute("tabindex", "-1");
    expect(main).toHaveTextContent("content");
  });

  describe("desktop", () => {
    it("starts open and has no overlay", () => {
      setViewport(true);
      render(<SidebarWrapper>content</SidebarWrapper>);

      expect(isOpen()).toBe(true);
      expect(overlay()).not.toBeInTheDocument();
    });

    it("stays open after navigation", () => {
      setViewport(true);
      const { rerender } = render(<SidebarWrapper>content</SidebarWrapper>);

      nav.pathname = "/billing";
      rerender(<SidebarWrapper>content</SidebarWrapper>);

      expect(isOpen()).toBe(true);
    });
  });

  describe("mobile (375px)", () => {
    const openOnMobile = () => {
      setViewport(false);
      const view = render(<SidebarWrapper>content</SidebarWrapper>);

      expect(isOpen()).toBe(false);
      fireEvent.click(screen.getByRole("button", { name: "toggle" }));
      expect(isOpen()).toBe(true);

      return view;
    };

    it("starts collapsed and shows an overlay when opened", () => {
      openOnMobile();

      expect(overlay()).toBeInTheDocument();
    });

    it("closes on overlay click", () => {
      openOnMobile();

      fireEvent.click(overlay()!);

      expect(isOpen()).toBe(false);
      expect(overlay()).not.toBeInTheDocument();
    });

    it("closes on Escape", () => {
      openOnMobile();

      act(() => {
        fireEvent.keyDown(document, { key: "Escape" });
      });

      expect(isOpen()).toBe(false);
    });

    it("closes after navigating to another page", () => {
      const { rerender } = openOnMobile();

      nav.pathname = "/billing";
      rerender(<SidebarWrapper>content</SidebarWrapper>);

      expect(isOpen()).toBe(false);
    });
  });
});
