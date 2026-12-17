import { afterEach, describe, expect, it, vi } from "vitest";

import { isOptimizableImage, todoImageRemotePatterns } from "./remote-images";

describe("remote todo images", () => {
  afterEach(() => vi.unstubAllEnvs());

  it("allows AWS S3 todo images without configuration", () => {
    expect(
      isOptimizableImage(
        "https://bucket.s3.eu-central-1.amazonaws.com/todos/a.png",
      ),
    ).toBe(true);
  });

  it("allows hosts from NEXT_PUBLIC_IMAGE_REMOTE_HOSTS, case-insensitively", () => {
    vi.stubEnv(
      "NEXT_PUBLIC_IMAGE_REMOTE_HOSTS",
      " files.example.com , cdn.example.org",
    );

    expect(isOptimizableImage("https://FILES.example.com/todos/a.webp")).toBe(
      true,
    );
    expect(isOptimizableImage("https://cdn.example.org/todos/b.jpg")).toBe(
      true,
    );
    expect(todoImageRemotePatterns()).toEqual(
      expect.arrayContaining([
        {
          protocol: "https",
          hostname: "files.example.com",
          pathname: "/todos/**",
        },
        {
          protocol: "https",
          hostname: "cdn.example.org",
          pathname: "/todos/**",
        },
      ]),
    );
  });

  it.each([
    ["unknown host", "https://evil.example.net/todos/a.png"],
    ["http", "http://bucket.s3.amazonaws.com/todos/a.png"],
    ["outside /todos/", "https://bucket.s3.amazonaws.com/invoices/a.pdf"],
    ["host suffix trick", "https://amazonaws.com.evil.net/todos/a.png"],
    ["blob preview", "blob:https://app.example.com/1234"],
    ["not a URL", "not a url"],
  ])("does not optimize: %s", (_case, url) => {
    expect(isOptimizableImage(url)).toBe(false);
  });

  it("keeps remotePatterns and isOptimizableImage in sync for the default host", () => {
    expect(todoImageRemotePatterns()).toEqual([
      {
        protocol: "https",
        hostname: "**.amazonaws.com",
        pathname: "/todos/**",
      },
    ]);
  });
});
