/**
 * A published page's named query that fails, whatever failed: in production, a render Next.js
 * keeps for later visitors (a build, a page drawn again once due) fails, naming the query, the list
 * and the page, rather than keep the list empty; a render drawn for one visit, and one outside
 * production, draws the empty state. A read that succeeded with nothing to show, its rows hidden
 * from visitors or none at all, draws the empty state everywhere.
 *
 * Driven through the real named-query host and nextly's own rule, inside Next.js's own record of
 * the render. The host's cache and its day are left out: they are Next.js's cache, which refuses
 * a record of a render a test makes up, and what is under test is the answer to the failure.
 */
import { createRequire } from "node:module";

import {
  defineNamedQuery,
  param,
  type ListNamedQuery,
  type NamedQueryDefinition,
} from "@nextlyhq/blocks-engine";
import { afterEach, describe, expect, it, vi } from "vitest";

import { readNamedList } from "./blocks/named-read";
import {
  createQueryBudget,
  createStandaloneContext,
  type NamedQueryFailureCode,
  type NamedQueryHost,
} from "./context";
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
  more: Partial<Parameters<typeof defineNamedQuery>[0]> = {}
): NamedQueryDefinition =>
  defineNamedQuery({
    name: "promotions.current",
    label: "Current promotions",
    reads: { collections: ["promotions"] },
    rows: { key: "id", fields: [{ name: "id", type: "text" }] },
    run,
    ...more,
  });

/** The error a host's frame refuses a trusted Direct API call inside a run with. */
const trustedReadRefused = () =>
  Object.assign(new Error("A named query may not call the Direct API."), {
    logContext: { reason: "named-query-trusted-read" },
  });

/** How a list's read is asked, beside its query. */
interface Asked {
  readonly name?: string;
  /** The values a list asks with, typed as a list stores them. */
  readonly params?: ListNamedQuery["params"];
  readonly counted?: boolean;
  readonly reads?: number;
}

/** Every way a run fails, each with a query and how it is asked that meets it. */
const FAILURES: readonly (readonly [
  NamedQueryFailureCode,
  NamedQueryDefinition,
  Asked,
])[] = [
  [
    "unknown",
    promotions(() => Promise.resolve({ rows: [] })),
    { name: "gone" },
  ],
  [
    "params",
    promotions(() => Promise.resolve({ rows: [] }), {
      params: {
        city: param.choice({
          label: "City",
          required: true,
          options: [{ value: "lahore", label: "Lahore" }],
        }),
      },
    }),
    {},
  ],
  [
    "undeclared-read",
    promotions(async ({ reader }) => ({
      rows: (await reader.find({ collection: "secrets" })).items,
    })),
    {},
  ],
  ["trusted-read", promotions(() => Promise.reject(trustedReadRefused())), {}],
  [
    "budget",
    promotions(async ({ reader }) => ({
      rows: (await reader.find({ collection: "promotions" })).items,
    })),
    { reads: 0 },
  ],
  [
    "timeout",
    promotions(() => new Promise(() => undefined), { timeoutMs: 20 }),
    {},
  ],
  [
    "bad-rows",
    promotions(() => Promise.resolve({ rows: [{ id: "a" }, { id: "a" }] })),
    {},
  ],
  [
    "uncounted",
    promotions(() => Promise.resolve({ rows: [{ id: "a" }] })),
    { counted: true },
  ],
  ["threw", promotions(() => Promise.reject(new Error("connection lost"))), {}],
];

/** The list's read, as the page's render makes it, inside a render Next.js names `type`. */
async function readIn(
  type: string,
  definition: NamedQueryDefinition,
  asked: Asked = {},
  fieldsOf?: NamedQueryHost["fieldsOf"],
  failedRuns?: "fail-kept-render" | "draw-empty"
) {
  vi.spyOn(console, "warn").mockImplementation(() => {});
  const budget = createQueryBudget(asked.reads ?? 50);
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
    failedRuns,
  });
  return await workUnitAsyncStorage.run(
    { type },
    async () =>
      await readNamedList(
        { name: asked.name ?? definition.name, params: asked.params ?? {} },
        { limit: 10, offset: 0 },
        {
          ...createStandaloneContext({ queries: budget }),
          namedQueries: {
            ...host,
            today: () => Promise.resolve("2026-12-21"),
            ...(fieldsOf === undefined ? {} : { fieldsOf }),
          },
        },
        "promotions",
        asked.counted === undefined ? {} : { counted: asked.counted }
      )
  );
}

/** The same query asked of a collection's entries, which visitors may or may not read. */
const entries = (run: NamedQueryDefinition["run"]) =>
  defineNamedQuery({
    name: "promotions.current",
    label: "Current promotions",
    reads: { collections: ["promotions"] },
    rows: { collection: "promotions" },
    run,
  });

describe("a published page's named query that fails", () => {
  // A list kept empty in place of its rows is the harm, whatever failed.
  it.each(FAILURES)(
    "fails a production render kept for later visitors: %s",
    async (code, definition, asked) => {
      vi.stubEnv("NODE_ENV", "production");
      const read = readIn("prerender", definition, asked);
      await expect(read).rejects.toMatchObject({
        code: "SERVICE_UNAVAILABLE",
        logMessage: expect.stringContaining(
          `in list "promotions" on "pages" page "offers" failed: ${code}`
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
    const [, definition, asked] = FAILURES[5];
    await expect(readIn("prerender", definition, asked)).rejects.toMatchObject({
      code: "SERVICE_UNAVAILABLE",
    });
  });

  it.each(FAILURES)(
    "draws the empty state in a render drawn for one visit: %s",
    async (code, definition, asked) => {
      vi.stubEnv("NODE_ENV", "production");
      const outcome = await readIn("request", definition, asked);
      expect(outcome).toMatchObject({ items: [], failed: true });
      expect(outcome.failure?.code).toBe(code);
    }
  );

  it.each(FAILURES)(
    "draws the empty state outside production: %s",
    async (code, definition, asked) => {
      vi.stubEnv("NODE_ENV", "development");
      const outcome = await readIn("prerender", definition, asked);
      expect(outcome.failure?.code).toBe(code);
    }
  );
});

// The site frame's header and footer: a page written in code is never taken down by a list.
describe("a named query that fails in the header or footer around a page written in code", () => {
  it.each(FAILURES)(
    "draws the empty state in a production render kept for later visitors: %s",
    async (code, definition, asked) => {
      vi.stubEnv("NODE_ENV", "production");
      const outcome = await readIn(
        "prerender",
        definition,
        asked,
        undefined,
        "draw-empty"
      );
      expect(outcome).toMatchObject({ items: [], failed: true });
      expect(outcome.failure?.code).toBe(code);
    }
  );
});

// Next.js's own control flow, thrown by a query's run, is no failure of the query.
describe("a named query whose run meets Next.js's own control flow", () => {
  it.each([["fail-kept-render"], ["draw-empty"]] as const)(
    "leaves it to Next.js, whatever a failed run does (%s)",
    async failedRuns => {
      vi.stubEnv("NODE_ENV", "production");
      const bailOut = Object.assign(new Error("Dynamic server usage"), {
        digest: "DYNAMIC_SERVER_USAGE",
      });
      await expect(
        readIn(
          "prerender",
          promotions(() => Promise.reject(bailOut)),
          {},
          undefined,
          failedRuns
        )
      ).rejects.toBe(bailOut);
    }
  );
});

// A read that succeeded is no failure: what it legitimately gives is drawn, nothing included.
describe("a published page's named query that has no rows to show", () => {
  it("draws the empty state, in a kept render, for rows visitors may not read", async () => {
    vi.stubEnv("NODE_ENV", "production");
    const run = vi.fn<NamedQueryDefinition["run"]>(() =>
      Promise.resolve({ rows: [] })
    );
    const outcome = await readIn("prerender", entries(run), {}, () =>
      Promise.resolve(undefined)
    );
    expect(outcome).toMatchObject({ items: [], failed: true });
    expect(outcome.failure?.code).toBe("rows-hidden");
    expect(run).not.toHaveBeenCalled();
  });

  it("draws the empty state, in a kept render, for a run with no rows", async () => {
    vi.stubEnv("NODE_ENV", "production");
    const outcome = await readIn(
      "prerender",
      promotions(() => Promise.resolve({ rows: [] }))
    );
    expect(outcome).toMatchObject({ items: [], failed: false });
  });
});
