/**
 * The check a component delete makes: every document the walk finds holding
 * the component is a use, and so is every page that chose it as its own
 * header or footer. A use stops the delete; nothing is ever planned to be
 * converted.
 */
import { describe, expect, it } from "vitest";

import type {
  HostAddress,
  LeftHost,
  RewriteReport,
} from "../host-rewrite/contract";
import type { PlanSlice } from "../host-rewrite/service";

import { judge, type JudgeDeps } from "./judge";

const page = (id: string): HostAddress => ({
  kind: "collection",
  slug: "pages",
  id,
  path: ["content"],
});

/** A walk's slice that found these hosts, and whether it was the last. */
function slice(
  found: {
    rewritten?: HostAddress[];
    left?: LeftHost[];
  },
  complete = true
): PlanSlice {
  const report: RewriteReport = {
    rewritten: found.rewritten ?? [],
    unchanged: [],
    left: found.left ?? [],
    caughtByFinalWalk: [],
    finished: complete,
  };
  return { report, complete, next: complete ? null : "cursor-2" };
}

/** Rows a person may read, by collection, as the naming reads them. */
const TITLES: Record<string, Record<string, string>> = {
  pages: { "1": "Home", "2": "About", "3": "Pricing" },
  components: { c9: "Hero band" },
};

function depsFor(
  walk: PlanSlice,
  extra: Partial<JudgeDeps> = {}
): { deps: JudgeDeps; asked: { plannedWrites?: boolean }[] } {
  const asked: { plannedWrites?: boolean }[] = [];
  const deps: JudgeDeps = {
    componentId: "card",
    caller: { caller: null, user: null },
    rewrite: {
      plan: async args => {
        asked.push({
          ...(args.plannedWrites === undefined
            ? {}
            : { plannedWrites: args.plannedWrites }),
        });
        return walk;
      },
    },
    nextly: {
      find: (async (args: {
        collection: string;
        where?: { id?: { in?: string[] } };
      }) => {
        const rows = TITLES[args.collection] ?? {};
        const ids = args.where?.id?.in ?? [];
        return {
          items: ids
            .filter(id => rows[id] !== undefined)
            .map(id => ({ id, title: rows[id] })),
        };
      }) as unknown as JudgeDeps["nextly"]["find"],
    },
    asPerson: { overrideAccess: false },
    now: () => new Date(0),
    ...extra,
  };
  return { deps, asked };
}

describe("judging where a component is used", () => {
  it("names each document holding a copy as a use, and stops the delete", async () => {
    const { deps, asked } = depsFor(
      slice({
        rewritten: [page("1")],
        // A copy the walk could not convert is a copy all the same.
        left: [
          { host: page("2"), reason: "pending-draft" },
          {
            host: {
              kind: "collection",
              slug: "components",
              id: "c9",
              path: ["content"],
            },
            reason: "refused",
          },
        ],
      })
    );

    const judged = await judge(deps, null);

    expect(judged.blocked).toBe(true);
    expect(judged.plan.using.named.map(document => document.title)).toEqual([
      "Home",
      "About",
      "Hero band",
    ]);
    expect(judged.left).toEqual([]);
    // Nothing is planned as a write: the walk reports no bodies.
    expect(asked).toEqual([{}]);
  });

  it("names each page that chose it as its own header or footer as a use", async () => {
    const { deps } = depsFor(slice({}), {
      partPages: async () => ({ ids: ["3"], complete: true }),
      pagesCollection: "pages",
    });

    const judged = await judge(deps, null);

    expect(judged.blocked).toBe(true);
    expect(judged.plan.using.named).toEqual([
      { kind: "collection", slug: "pages", id: "3", title: "Pricing" },
    ]);
  });

  it("asks which pages chose it only on the first slice", async () => {
    let askedParts = 0;
    const { deps } = depsFor(slice({}, false), {
      partPages: async () => {
        askedParts += 1;
        return { ids: [], complete: true };
      },
      pagesCollection: "pages",
    });

    await judge(deps, null);
    await judge(deps, "cursor-1");

    expect(askedParts).toBe(1);
  });

  it("stops on a part read that could not finish, as doubt", async () => {
    const { deps } = depsFor(slice({}), {
      partPages: async () => ({ ids: [], complete: false }),
      pagesCollection: "pages",
    });

    const judged = await judge(deps, null);

    expect(judged.blocked).toBe(true);
    expect(judged.left.map(left => left.reason)).toEqual(["unreadable"]);
  });

  it("stops on the site's default and on a document it can't read, without calling them uses", async () => {
    const { deps } = depsFor(
      slice({
        left: [
          {
            host: { kind: "single", slug: "settings", path: ["defaultHeader"] },
            reason: "site-default",
          },
          { host: page("2"), reason: "unreadable" },
        ],
      })
    );

    const judged = await judge(deps, null);

    expect(judged.blocked).toBe(true);
    expect(judged.plan.using.named).toEqual([]);
    expect(judged.left.map(left => left.reason)).toEqual([
      "site-default",
      "unreadable",
    ]);
  });

  it("answers the page count on the first slice where the host counts it", async () => {
    const { deps } = depsFor(slice({}, false), {
      pageReach: async () => ({ documents: 40, complete: true }),
    });

    expect((await judge(deps, null)).pages).toEqual({
      count: 40,
      complete: true,
    });
    expect((await judge(deps, "cursor-1")).pages).toBeUndefined();
  });

  it("finds nothing for a component nobody uses", async () => {
    const { deps } = depsFor(slice({}), {
      partPages: async () => ({ ids: [], complete: true }),
      pagesCollection: "pages",
    });

    const judged = await judge(deps, null);

    expect(judged.blocked).toBe(false);
    expect(judged.plan).toMatchObject({
      complete: true,
      using: { named: [], unreadable: 0, more: 0 },
    });
  });
});
