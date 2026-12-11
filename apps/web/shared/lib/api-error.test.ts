import { describe, expect, it } from "vitest";
import {
  API_ERROR_CODES,
  apiErrorKey,
  getApiError,
  getApiErrorCode,
} from "./api-error";

const response = (status: number, body?: unknown, rawText?: string) =>
  ({
    status,
    json: () =>
      rawText !== undefined
        ? Promise.reject(new SyntaxError("Unexpected token"))
        : Promise.resolve(body),
  }) as unknown as Response;

describe("getApiErrorCode", () => {
  it.each(API_ERROR_CODES.filter((c) => c !== "RATE_LIMITED"))(
    "берёт известный code из тела: %s",
    async (code) => {
      await expect(getApiErrorCode(response(400, { code }))).resolves.toBe(
        code,
      );
    },
  );

  it("429 всегда RATE_LIMITED, даже если тело другое или не JSON", async () => {
    await expect(
      getApiErrorCode(response(429, { code: "INTERNAL" })),
    ).resolves.toBe("RATE_LIMITED");
    await expect(getApiErrorCode(response(429, undefined, "x"))).resolves.toBe(
      "RATE_LIMITED",
    );
  });

  it("неизвестный code из тела игнорируется (нет подстановки произвольных ключей i18n)", async () => {
    await expect(
      getApiErrorCode(response(500, { code: "__proto__.polluted" })),
    ).resolves.toBe("INTERNAL");
    await expect(getApiErrorCode(response(400, { code: 123 }))).resolves.toBe(
      "INTERNAL",
    );
  });

  it.each([
    [401, "UNAUTHORIZED"],
    [403, "FORBIDDEN"],
    [404, "NOT_FOUND"],
    [409, "CONFLICT"],
    [413, "PAYLOAD_TOO_LARGE"],
    [500, "INTERNAL"],
    [502, "INTERNAL"],
  ])("тело не JSON (прокси, 502): статус %i -> %s", async (status, code) => {
    await expect(
      getApiErrorCode(response(status, undefined, "<html>")),
    ).resolves.toBe(code);
  });

  it("пустое тело и null не роняют", async () => {
    await expect(getApiErrorCode(response(500, null))).resolves.toBe(
      "INTERNAL",
    );
    await expect(getApiErrorCode(response(401, {}))).resolves.toBe(
      "UNAUTHORIZED",
    );
  });

  it("код из тела приоритетнее статуса (409 AUTH_EMAIL_TAKEN)", async () => {
    await expect(
      getApiErrorCode(response(409, { code: "AUTH_EMAIL_TAKEN" })),
    ).resolves.toBe("AUTH_EMAIL_TAKEN");
  });
});

describe("getApiError", () => {
  const traceId = "4bf92f3577b34da6a3ce929d0e0e4736";

  it("берёт traceId из тела 5xx", async () => {
    await expect(
      getApiError(response(500, { code: "INTERNAL", traceId })),
    ).resolves.toEqual({ code: "INTERNAL", traceId });
  });

  it("не берёт traceId у 4xx: пользователю он не нужен", async () => {
    await expect(
      getApiError(response(400, { code: "VALIDATION_FAILED", traceId })),
    ).resolves.toEqual({ code: "VALIDATION_FAILED" });
  });

  it.each([123, "not-a-trace", "<script>", traceId.toUpperCase()])(
    "игнорирует невалидный traceId: %s",
    async (value) => {
      await expect(
        getApiError(response(500, { code: "INTERNAL", traceId: value })),
      ).resolves.toEqual({ code: "INTERNAL" });
    },
  );

  it("без тела: только код", async () => {
    await expect(
      getApiError(response(502, undefined, "<html>")),
    ).resolves.toEqual({ code: "INTERNAL" });
  });
});

describe("apiErrorKey", () => {
  it("строит ключ common.errors.<CODE> относительно корня", () => {
    expect(apiErrorKey("AUTH_INVALID_OTP")).toBe("errors.AUTH_INVALID_OTP");
  });
});
