/**
 * A published page's named query that fails where the next render may well succeed (its time up,
 * a read that threw): in production, a render Next.js keeps for later visitors (a build, a page
 * drawn again once due) fails, naming the query and the page, rather than keep the list empty; a
 * render drawn for one visit draws the empty state, which no later visitor is served.
 *
 * Driven through the real named-query host and nextly's own rule, inside Next.js's own record of
 * the render. The host's cache and its day are left out: they are Next.js's cache, which refuses
 * a record of a render a test makes up, and what is under test is the answer to the failure.
 */
import { createRequire } from "node:module";

import {
  defineNamedQuery,
  type NamedQueryDefinition,
} from "@nextlyhq/blocks-engine";
import { afterEach, describe, expect, it, vi } from "vitest";

import { readNamedList } from "./blocks/named-read";
import { createQueryBudget, createStandaloneContext } from "./context";
import { namedQueryHostFor } from "./next-named-queries";

/** Next.js's record of the render under way, as its server code sets it. */
const { workUnitAsyncStorage } = createRequire(import.meta.url)(
  "next/dist/server/app-render/work-unit-async-storage.external.js"
) as { workUnitAsyncStorage: { run<T>(store: unknown, run: () => T): T } };

afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

/** A query over promotions whose run is `run`. */
const promotions = (
  run: NamedQueryDefinition["run"],
  timeoutMs?: number
): NamedQueryDefinition =>
  defineNamedQuery({
    name: "promotions.current",
    label: "Current promotions",
    reads: { collections: ["promotions"] },
    rows: { key: "id", fields: [{ name: "id", type: "text" }] },
    ...(timeoutMs === undefined ? {} : { timeoutMs }),
    run,
  });

const RUNS = [
  [
    "out of time",
    promotions(() => new Promise(() => undefined), 20),
    "timeout",
  ],
  [
    "that threw",
    promotions(() => Promise.reject(new Error("connection lost"))),
    "threw",
  ],
] as const;

/** The list's read, as the page's render makes it, inside a render Next.js names `type`. */
async function readIn(type: string, definition: NamedQueryDefinition) {
  vi.spyOn(console, "warn").mockImplementation(() => {});
  const budget = createQueryBudget(50);
  const {
    cache: _cache,
    today: _today,
    ...host
  } = namedQueryHostFor({
    config: {
      collections: ["pages"],
      field: "content",
      nextly: {} as never,
      timeZone: "UTC",
      namedQueries: {
        definitionOf: name =>
          name === definition.name ? definition : undefined,
      },
    },
    locale: undefined,
    window: undefined,
    budget,
    context: { collection: "pages", slug: "offers" } as never,
  });
  return await workUnitAsyncStorage.run(
    { type },
    async () =>
      await readNamedList(
        { name: definition.name, params: {} },
        { limit: 10, offset: 0 },
        {
          ...createStandaloneContext({ queries: budget }),
          namedQueries: { ...host, today: () => Promise.resolve("2026-12-21") },
        },
        "promotions"
      )
  );
}

describe("a published page's named query that fails for now", () => {
  it.each(RUNS)(
    "fails a production render kept for later visitors, for a run %s",
    async (_how, definition, code) => {
      vi.stubEnv("NODE_ENV", "production");
      const read = readIn("prerender", definition);
      await expect(read).rejects.toMatchObject({
        code: "SERVICE_UNAVAILABLE",
        logMessage: expect.stringContaining(
          `"promotions.current" in list "promotions" on "pages" page "offers" failed: ${code}`
        ) as unknown,
      });
      await expect(read).rejects.toMatchObject({
        logMessage: expect.stringContaining(
          "so the page is not rendered"
        ) as unknown,
      });
    }
  );

  it("fails `next build`'s prerender, whatever NODE_ENV the build kept", async () => {
    vi.stubEnv("NODE_ENV", "test");
    vi.stubEnv("NEXT_PHASE", "phase-production-build");
    await expect(readIn("prerender", RUNS[0][1])).rejects.toMatchObject({
      code: "SERVICE_UNAVAILABLE",
    });
  });

  it.each(RUNS)(
    "draws the empty state in a render drawn for one visit, for a run %s",
    async (_how, definition, code) => {
      vi.stubEnv("NODE_ENV", "production");
      const outcome = await readIn("request", definition);
      expect(outcome).toMatchObject({ items: [], failed: true });
      expect(outcome.failure?.code).toBe(code);
    }
  );

  it("draws the empty state, in a kept render, for a failure every render meets", async () => {
    vi.stubEnv("NODE_ENV", "production");
    const outcome = await readIn(
      "prerender",
      promotions(() => Promise.resolve({ rows: [{ id: "a" }, { id: "a" }] }))
    );
    expect(outcome).toMatchObject({ items: [], failed: true });
    expect(outcome.failure?.code).toBe("bad-rows");
  });

  it("draws the empty state outside production", async () => {
    vi.stubEnv("NODE_ENV", "development");
    const outcome = await readIn("prerender", RUNS[1][1]);
    expect(outcome.failure?.code).toBe("threw");
  });
});
