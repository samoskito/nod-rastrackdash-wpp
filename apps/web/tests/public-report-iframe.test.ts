import { readFileSync } from "node:fs";
import { afterEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
// @ts-expect-error -- Next's compiled path-to-regexp has no type declarations
import { pathToRegexp } from "next/dist/compiled/path-to-regexp";
// @ts-expect-error -- next.config.mjs is plain JS without type declarations
import nextConfig from "../next.config.mjs";
import { middleware } from "../src/middleware";

const TOKEN = `rpl_${"a".repeat(43)}`;

vi.mock("next/headers", () => ({
  headers: async () => new Headers(),
  cookies: async () => {
    throw new Error("the public report must never read cookies");
  },
}));

vi.mock("next/navigation", () => ({
  redirect: (url: string) => {
    throw Object.assign(new Error("NEXT_REDIRECT"), { url });
  },
}));

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

type HeaderRule = {
  source: string;
  headers: { key: string; value: string }[];
};

type Header = { key: string; value: string };

/**
 * Headers a path would receive: Next applies every matching `headers()` rule
 * and matches `source` with path-to-regexp, which is what is used here too.
 */
async function headersFor(path: string): Promise<Header[]> {
  const rules = (await nextConfig.headers?.()) as HeaderRule[];

  return rules
    .filter((rule) => pathToRegexp(rule.source).test(path))
    .flatMap((rule) => rule.headers);
}

const value = (list: Header[], key: string) =>
  list.filter((h) => h.key.toLowerCase() === key.toLowerCase()).map((h) => h.value);

describe("public report link: iframe headers", () => {
  it("frees /r/ for iframes, without referrer, indexing or cache", async () => {
    for (const path of [
      `/r/${TOKEN}`,
      `/r/${TOKEN}/relatorios`,
      `/r/${TOKEN}/leads`,
      `/r/${TOKEN}/thumb/123`,
      "/r/x",
      "/r",
    ]) {
      const list = await headersFor(path);

      expect(value(list, "content-security-policy"), path).toEqual([
        "frame-ancestors *",
      ]);
      expect(value(list, "x-frame-options"), path).toEqual([]);
      expect(value(list, "referrer-policy"), path).toEqual(["no-referrer"]);
      expect(value(list, "x-robots-tag"), path).toEqual(["noindex, nofollow"]);
      expect(value(list, "cache-control"), path).toEqual(["no-store"]);
    }
  });

  it("does not touch the headers of the logged app routes", async () => {
    for (const path of [
      "/",
      "/login",
      "/settings",
      "/relatorios",
      "/overview",
      "/leads",
      "/reports",
      "/reports/r",
      "/rx/a",
    ]) {
      expect(await headersFor(path), path).toEqual([]);
    }
  });

  it("keeps /r/ outside the session middleware", () => {
    const response = middleware(
      new NextRequest(`https://app.example.com/r/${TOKEN}`),
    );

    expect(response.headers.get("location")).toBeNull();
  });
});

describe("public report link: unlock without cookies", () => {
  it("sends the password to the API and returns the ticket in the URL", async () => {
    const fetchMock = vi.fn(
      async () =>
        new Response(JSON.stringify({ ticket: "body.sig", expiresAt: "x" }), {
          status: 200,
        }),
    );
    vi.stubGlobal("fetch", fetchMock);
    const { unlockReportLink } = await import(
      "../src/app/(public)/r/[token]/actions"
    );
    const form = new FormData();
    form.set("password", "segredo");

    await expect(unlockReportLink(TOKEN, {}, form)).rejects.toMatchObject({
      url: `/r/${TOKEN}?k=body.sig`,
    });

    const call = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    const sent = new Headers(call[1].headers);

    expect(sent.get("authorization")).toBe(`Bearer ${TOKEN}`);
    expect(sent.get("cookie")).toBeNull();
    expect(call[1].credentials).toBeUndefined();
  });

  it("sends the ticket as a header (never a cookie) on later reads", async () => {
    const fetchMock = vi.fn(async () => new Response("{}", { status: 200 }));
    vi.stubGlobal("fetch", fetchMock);
    const { publicReportFetch } = await import("../src/lib/public-report-api");

    await publicReportFetch({ token: TOKEN, ticket: "body.sig" }, "/context");

    const call = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    const sent = new Headers(call[1].headers);

    expect(sent.get("x-report-ticket")).toBe("body.sig");
    expect(sent.get("cookie")).toBeNull();
  });

  it("mostra o rodapé da marca em qualquer largura", () => {
    const css = readFileSync(
      new URL("../src/styles/public-report.css", import.meta.url),
      "utf8",
    ).replace(/\r\n/g, "\n");

    expect(css).toContain(
      ".public-report-shell .content-footer {\n  display: block;",
    );
  });
});
