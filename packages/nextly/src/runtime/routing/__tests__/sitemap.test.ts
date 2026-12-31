/**
 * `nextlySitemap`: the provider's entries in Next's sitemap shape, on local
 * and production; on staging, not found, by Next.js's own not-found error
 * (which a route answers with a 404), before the provider is asked, cached or
 * not, decided when the sitemap is asked for rather than when the helper was
 * made.
 */
import { createRequire } from "node:module";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { nextlySitemap, type NextlySitemapOptions } from "../sitemap";

const require = createRequire(import.meta.url);
const { isHTTPAccessFallbackError, getAccessFallbackHTTPStatus } =
  require("next/dist/client/components/http-access-fallback/http-access-fallback") as {
    isHTTPAccessFallbackError: (error: unknown) => boolean;
    getAccessFallbackHTTPStatus: (error: unknown) => number;
  };

/** The deploy's environment, as `NEXTLY_ENV` or a host's signal says it. */
function environment(variables: { NEXTLY_ENV?: string; VERCEL_ENV?: string }) {
  vi.stubEnv("NEXTLY_ENV", variables.NEXTLY_ENV);
  vi.stubEnv("VERCEL_ENV", variables.VERCEL_ENV);
  vi.stubEnv("DATABASE_URL", undefined);
}

/** The HTTP status Next.js answers `answer`'s rejection with, or none where it resolved. */
async function statusOf(answer: Promise<unknown>): Promise<number | null> {
  try {
    await answer;
    return null;
  } catch (error) {
    if (!isHTTPAccessFallbackError(error)) throw error;
    return getAccessFallbackHTTPStatus(error);
  }
}

afterEach(() => {
  vi.unstubAllEnvs();
});

describe("nextlySitemap on production", () => {
  beforeEach(() => environment({ NEXTLY_ENV: "production" }));

  it("maps the provider's entries to Next's sitemap shape", async () => {
    const sitemap = nextlySitemap({
      entries: () => [
        {
          url: "https://x.com/a",
          lastModified: "2026-01-02T00:00:00.000Z",
          changeFrequency: "daily",
          priority: 0.8,
          alternates: { languages: { en: "https://x.com/en/a" } },
        },
        { url: "https://x.com/b" },
      ],
    });

    expect(await sitemap()).toEqual([
      {
        url: "https://x.com/a",
        lastModified: "2026-01-02T00:00:00.000Z",
        changeFrequency: "daily",
        priority: 0.8,
        alternates: { languages: { en: "https://x.com/en/a" } },
      },
      { url: "https://x.com/b" },
    ]);
  });

  it("awaits an async provider and drops entries without a url", async () => {
    const sitemap = nextlySitemap({
      entries: async () => [
        { url: "https://x.com/a" },
        { url: "" },
        { url: "https://x.com/c" },
      ],
    });

    expect((await sitemap()).map(e => e.url)).toEqual([
      "https://x.com/a",
      "https://x.com/c",
    ]);
  });
});

/** The sitemap made each way: uncached, and cached with tags. */
const MADE: { name: string; options: Pick<NextlySitemapOptions, "tags"> }[] = [
  { name: "uncached", options: {} },
  { name: "cached with tags", options: { tags: ["posts"] } },
];

describe.each([
  { name: "staging", variables: { NEXTLY_ENV: "staging" } },
  { name: "a Vercel preview", variables: { VERCEL_ENV: "preview" } },
])("nextlySitemap on $name", ({ variables }) => {
  it.each(MADE)(
    "answers not found, $name, without asking the provider",
    async ({ options }) => {
      environment(variables);
      const entries = vi.fn(() => [{ url: "https://x.com/a" }]);

      expect(await statusOf(nextlySitemap({ ...options, entries })())).toBe(
        404
      );
      expect(entries).not.toHaveBeenCalled();
    }
  );
});

describe("nextlySitemap on local", () => {
  it.each(MADE)("is served, $name", async ({ options }) => {
    environment({ NEXTLY_ENV: "local" });

    expect(
      await nextlySitemap({
        ...options,
        entries: () => [{ url: "https://x.com/a" }],
      })()
    ).toEqual([{ url: "https://x.com/a" }]);
  });
});

describe("nextlySitemap's environment", () => {
  it("is the server's when the sitemap is asked for, not the one it was made under", async () => {
    environment({ NEXTLY_ENV: "production" });
    const sitemap = nextlySitemap({
      tags: ["posts"],
      entries: () => [{ url: "https://x.com/a" }],
    });

    environment({ NEXTLY_ENV: "staging" });
    expect(await statusOf(sitemap())).toBe(404);

    environment({ NEXTLY_ENV: "production" });
    expect(await sitemap()).toEqual([{ url: "https://x.com/a" }]);
  });
});
