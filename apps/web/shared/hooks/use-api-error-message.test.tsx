import { renderHook } from "@testing-library/react";
import { NextIntlClientProvider } from "next-intl";
import type { ReactNode } from "react";
import { describe, expect, it } from "vitest";

import { useApiErrorMessage } from "./use-api-error-message";

const messages = {
  errorReference: "Error code: {id}",
  errors: { INTERNAL: "Something went wrong", NOT_FOUND: "Not found" },
};

const wrapper = ({ children }: { children: ReactNode }) => (
  <NextIntlClientProvider locale="en" messages={messages}>
    {children}
  </NextIntlClientProvider>
);

describe("useApiErrorMessage", () => {
  it("переводит код ошибки", () => {
    const { result } = renderHook(() => useApiErrorMessage(), { wrapper });
    expect(result.current({ code: "NOT_FOUND" })).toBe("Not found");
  });

  it("добавляет код ошибки (traceId) к 5xx", () => {
    const { result } = renderHook(() => useApiErrorMessage(), { wrapper });
    expect(
      result.current({
        code: "INTERNAL",
        traceId: "4bf92f3577b34da6a3ce929d0e0e4736",
      }),
    ).toBe(
      "Something went wrong. Error code: 4bf92f3577b34da6a3ce929d0e0e4736",
    );
  });
});
