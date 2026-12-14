/**
 * Every public catch-all page this site serves says it may wait for its page
 * (`instant = false`) when Cache Components is on, and says nothing when it is
 * off, where Next.js refuses the export.
 *
 * Each page module is loaded as Next.js runs it, with the value Next.js
 * inlines for Cache Components stubbed, so a page that stops exporting it, or
 * exports it with Cache Components off, fails here rather than as a 500 on a
 * fresh deploy (`e2e/tests/production/fresh-database-first-start.spec.ts`).
 */
import { afterEach, describe, expect, it, vi } from "vitest";

/** The public catch-all pages: each renders with no boundary above it. */
const PAGES = {
  "/[[...slug]]": () => import("../app/(frontend)/[[...slug]]/page"),
  "/site/[[...slug]]": () => import("../app/(frontend)/site/[[...slug]]/page"),
  "/blocks/[[...slug]]": () => import("../app/blocks/[[...slug]]/page"),
} as const;

/** The page's `instant` export, loaded afresh under `cacheComponents`. */
async function instantOf(
  page: keyof typeof PAGES,
  cacheComponents: string
): Promise<unknown> {
  vi.resetModules();
  vi.stubEnv("__NEXT_CACHE_COMPONENTS", cacheComponents);
  const loaded: Record<string, unknown> = await PAGES[page]();
  // The page module itself, not a stand-in: its default export is the page.
  expect(typeof loaded.default).toBe("function");
  return loaded.instant;
}

/**
 * A page module loads the route, the page builder and Nextly's runtime, so
 * the first load in a run is slow on a busy machine.
 */
const LOAD_TIMEOUT_MS = 60_000;

afterEach(() => {
  vi.unstubAllEnvs();
});

describe.each(Object.keys(PAGES) as Array<keyof typeof PAGES>)(
  "the public page %s",
  page => {
    it(
      "may wait for its page with Cache Components on",
      async () => {
        expect(await instantOf(page, "true")).toBe(false);
      },
      LOAD_TIMEOUT_MS
    );

    it(
      "exports no instant with Cache Components off",
      async () => {
        expect(await instantOf(page, "false")).toBeUndefined();
      },
      LOAD_TIMEOUT_MS
    );
  }
);
