import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const { signOut } = vi.hoisted(() => ({ signOut: vi.fn() }));
vi.mock("next-auth/react", () => ({ signOut }));
const { addBreadcrumb } = vi.hoisted(() => ({ addBreadcrumb: vi.fn() }));
vi.mock("@sentry/nextjs", () => ({ addBreadcrumb }));

import { apiFetch } from "./api-client";

const fetchMock = vi.fn();
const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status });

const assign = vi.fn();

const setLocation = (pathname: string, search = "") =>
  Object.defineProperty(window, "location", {
    configurable: true,
    value: { pathname, search, assign },
  });

describe("apiFetch", () => {
  beforeEach(() => {
    fetchMock.mockReset();
    signOut.mockReset().mockResolvedValue(undefined);
    assign.mockReset();
    addBreadcrumb.mockReset();
    vi.stubGlobal("fetch", fetchMock);
  });
  afterEach(() => vi.unstubAllGlobals());

  it("не трогает успешные ответы", async () => {
    setLocation("/uk/settings");
    fetchMock.mockResolvedValue(json(200, { ok: true }));
    const res = await apiFetch("http://api/x", { method: "GET" });
    expect(await res.json()).toEqual({ ok: true });
    expect(fetchMock).toHaveBeenCalledWith("http://api/x", { method: "GET" });
    expect(signOut).not.toHaveBeenCalled();
  });

  it("401 с другим кодом (неверный пароль) не разлогинивает", async () => {
    setLocation("/uk/settings");
    fetchMock.mockResolvedValue(
      json(401, { code: "AUTH_INVALID_CREDENTIALS" }),
    );
    await apiFetch("http://api/x");
    expect(signOut).not.toHaveBeenCalled();
    expect(assign).not.toHaveBeenCalled();
  });

  it("401 UNAUTHORIZED: signOut и редирект на логин той же локали с callbackUrl", async () => {
    setLocation("/uk/billing", "?tab=cards");
    fetchMock.mockResolvedValue(json(401, { code: "UNAUTHORIZED" }));
    const res = await apiFetch("http://api/x");
    expect(res.status).toBe(401);
    expect(signOut).toHaveBeenCalledWith({ redirect: false });
    expect(assign).toHaveBeenCalledTimes(1);
    expect(assign).toHaveBeenCalledWith(
      "/uk/login?callbackUrl=%2Fbilling%3Ftab%3Dcards&sessionExpired=1",
    );
  });

  it("пишет traceId ошибки 5xx в breadcrumb Sentry и не потребляет тело", async () => {
    const traceId = "4bf92f3577b34da6a3ce929d0e0e4736";
    fetchMock.mockResolvedValue(json(500, { code: "INTERNAL", traceId }));
    const response = await apiFetch("/api/x");
    expect(addBreadcrumb).toHaveBeenCalledWith(
      expect.objectContaining({
        category: "api",
        data: { status: 500, traceId },
      }),
    );
    await expect(response.json()).resolves.toMatchObject({ traceId });
  });

  it("без traceId breadcrumb не пишет", async () => {
    fetchMock.mockResolvedValue(json(502, { code: "INTERNAL" }));
    await apiFetch("/api/x");
    expect(addBreadcrumb).not.toHaveBeenCalled();
  });
});
