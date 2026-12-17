/**
 * Delete component's steps, against an in-memory run table: a used component
 * is refused and nothing is converted; an unused one is checked under the
 * fence and deleted; a save that lands meanwhile sends the check back to the
 * start.
 */
import { describe, expect, it, vi } from "vitest";

import type { HostAddress, RewriteReport } from "../host-rewrite/contract";
import type { DeletionRun, StoredPhase } from "../host-rewrite/fence";

import {
  COMPONENT_DELETE_CONTEXT_KEY,
  planComponentDelete,
  stepComponentDelete,
  type ComponentDeleteDeps,
} from "./job";

const PERSON = { id: "u1" };
const CALLER = {
  caller: { authMethod: "session", identity: async () => ({}) },
  user: PERSON,
} as unknown as ComponentDeleteDeps["caller"];

const page = (id: string): HostAddress => ({
  kind: "collection",
  slug: "pages",
  id,
  path: ["content"],
});

function report(rewritten: HostAddress[] = []): RewriteReport {
  return {
    rewritten,
    unchanged: [],
    left: [],
    caughtByFinalWalk: [],
    finished: true,
  };
}

/** A site with one component, its run table, and what each part was asked. */
function site(options: {
  holders?: HostAddress[];
  partPages?: string[];
  /** Run once, between the check and the move to the delete: a save landing. */
  onCheck?: (runs: Map<string, DeletionRun>) => void;
  /** Run before each move of a run: a save landing just before it. */
  onAdvance?: (runs: Map<string, DeletionRun>, to: StoredPhase) => void;
  /** The pages it reaches, as the host counts them. */
  reach?: number;
  /** The walk in slices, each the hosts it finds; the last is complete. */
  slices?: HostAddress[][];
}) {
  const runs = new Map<string, DeletionRun>();
  let exists = true;
  const rewrite = vi.fn();
  const deleted: unknown[] = [];
  const set = (run: DeletionRun, changes: Partial<DeletionRun>) =>
    runs.set(run.componentId, { ...run, ...changes });
  const deps: ComponentDeleteDeps = {
    componentId: "card",
    components: "components",
    caller: CALLER,
    rewrite: {
      open: async (componentId, _caller, purpose, startAt) => {
        const run: DeletionRun = {
          id: "run-1",
          componentId,
          purpose: purpose ?? "delete",
          startedBy: "user:u1",
          phase: startAt ?? "converting",
          cursor: null,
        };
        runs.set(componentId, run);
        return { opened: true, run };
      },
      plan: async ({ after }) => {
        options.onCheck?.(runs);
        if (options.slices !== undefined) {
          const at = after === null ? 0 : Number(after);
          const last = at >= options.slices.length - 1;
          return {
            report: report(options.slices[at]),
            complete: last,
            next: last ? null : String(at + 1),
          };
        }
        return { report: report(options.holders), complete: true, next: null };
      },
      rewrite,
      progress: vi.fn(),
      counts: vi.fn(),
      leftPage: vi.fn(),
      close: vi.fn(),
    },
    runs: {
      runFor: async componentId => runs.get(componentId) ?? null,
      advance: async (runId, from, to, cursor) => {
        options.onAdvance?.(runs, to);
        const run = [...runs.values()].find(each => each.id === runId);
        if (run?.phase !== from) return false;
        set(run, { phase: to, cursor });
        return true;
      },
      advanceFrom: async (runId, at, to) => {
        const run = [...runs.values()].find(each => each.id === runId);
        if (run?.phase !== at.phase || run.cursor !== at.cursor) return false;
        set(run, { phase: to.phase, cursor: to.cursor });
        return true;
      },
      closeRun: async (runId, at: readonly StoredPhase[]) => {
        const run = [...runs.values()].find(each => each.id === runId);
        if (run === undefined || !at.includes(run.phase)) return false;
        runs.delete(run.componentId);
        return true;
      },
      markDeleted: async (runId, at) => {
        const run = [...runs.values()].find(each => each.id === runId);
        if (run?.phase !== "deleting") return false;
        set(run, { phase: "deleted", cursor: at });
        return true;
      },
    },
    nextly: {
      find: (async (args: { collection: string }) => ({
        items:
          args.collection === "components" && exists
            ? [{ id: "card", title: "Card" }]
            : args.collection === "pages"
              ? [{ id: "1", title: "Home" }]
              : [],
      })) as unknown as ComponentDeleteDeps["nextly"]["find"],
      findByID: vi.fn() as unknown as ComponentDeleteDeps["nextly"]["findByID"],
      delete: (async (args: unknown) => {
        deleted.push(args);
        exists = false;
        return {};
      }) as unknown as ComponentDeleteDeps["nextly"]["delete"],
    },
    asPerson: { overrideAccess: false },
    mayDeleteIt: async () => true,
    now: () => new Date(0),
    pagesCollection: "pages",
    partPages: async () => ({ ids: options.partPages ?? [], complete: true }),
    ...(options.reach === undefined
      ? {}
      : {
          pageReach: async () => ({
            documents: options.reach ?? 0,
            complete: true,
          }),
        }),
  };
  return { deps, runs, rewrite, deleted };
}

/** Step until the delete is no longer checking, at most a few calls. */
async function toTheEnd(deps: ComponentDeleteDeps) {
  for (let n = 0; n < 6; n += 1) {
    const answer = await stepComponentDelete(deps);
    if (answer.item.status !== "preflight") return answer;
  }
  throw new Error("the delete did not finish");
}

describe("Delete component", () => {
  it("refuses a component a page holds, converting nothing and taking the fence down", async () => {
    const { deps, runs, rewrite, deleted } = site({ holders: [page("1")] });

    const answer = await toTheEnd(deps);

    expect(answer.item.status).toBe("used");
    expect(answer.item.plan?.using.named).toEqual([
      expect.objectContaining({ slug: "pages", id: "1", title: "Home" }),
    ]);
    expect(rewrite).not.toHaveBeenCalled();
    expect(deleted).toEqual([]);
    expect(runs.size).toBe(0);
  });

  it("refuses a component a page chose as its own header", async () => {
    const { deps, deleted } = site({ partPages: ["1"] });

    const answer = await toTheEnd(deps);

    expect(answer.item.status).toBe("used");
    expect(deleted).toEqual([]);
  });

  it("answers a dry run of a used component as used, opening no run", async () => {
    const { deps, runs } = site({ holders: [page("1")] });

    const answer = await planComponentDelete(deps, null);

    expect(answer.item.status).toBe("used");
    expect(runs.size).toBe(0);
  });

  it("deletes a component nothing uses, through its own run, and leaves the tombstone", async () => {
    const { deps, runs, rewrite, deleted } = site({});

    const answer = await toTheEnd(deps);

    expect(answer.item.status).toBe("done");
    expect(deleted).toEqual([
      expect.objectContaining({
        collection: "components",
        id: "card",
        context: { [COMPONENT_DELETE_CONTEXT_KEY]: "run-1" },
      }),
    ]);
    expect(runs.get("card")?.phase).toBe("deleted");
    expect(rewrite).not.toHaveBeenCalled();
  });

  it("checks again from the start when a save resets the check, and deletes nothing on the step that missed", async () => {
    let saves = 1;
    const { deps, deleted } = site({
      onCheck: runs => {
        const run = runs.get("card");
        if (saves === 0 || run === undefined) return;
        saves -= 1;
        // A save holding the component, landing while the check reads.
        runs.set("card", { ...run, cursor: "restart:x" });
      },
    });

    const first = await stepComponentDelete(deps);

    expect(first.item.status).toBe("preflight");
    expect(deleted).toEqual([]);
    expect((await toTheEnd(deps)).item.status).toBe("done");
  });

  it("checks again when a save holding the component lands after the check, before the delete", async () => {
    let saves = 1;
    const { deps, deleted } = site({
      onAdvance: (runs, to) => {
        const run = runs.get("card");
        if (to !== "deleting" || saves === 0 || run === undefined) return;
        saves -= 1;
        // A save landing while the run is checked: it sends the run back.
        runs.set("card", { ...run, phase: "converting", cursor: "requeued:x" });
      },
    });

    const first = await stepComponentDelete(deps);

    expect(first.item.status).toBe("preflight");
    expect(deleted).toEqual([]);
    expect((await toTheEnd(deps)).item.status).toBe("done");
  });

  it("says on how many pages a use found by a step reaches", async () => {
    // Found on the second slice, past where a dry run counts the pages.
    const { deps } = site({ slices: [[], [page("1")]], reach: 3 });

    const answer = await toTheEnd(deps);

    expect(answer.item).toMatchObject({
      status: "used",
      pages: { count: 3, complete: true },
    });
  });

  it("checks again, rather than converting, a run left mid-conversion by an earlier version", async () => {
    const { deps, runs, rewrite } = site({ holders: [page("1")] });
    runs.set("card", {
      id: "run-1",
      componentId: "card",
      purpose: "delete",
      startedBy: "user:u1",
      phase: "converting",
      cursor: null,
    });

    const answer = await toTheEnd(deps);

    expect(answer.item.status).toBe("used");
    expect(rewrite).not.toHaveBeenCalled();
    expect(runs.size).toBe(0);
  });
});
