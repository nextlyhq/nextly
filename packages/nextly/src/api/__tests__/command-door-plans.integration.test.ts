/**
 * Plans through the command door on every configured dialect: several
 * operations sent in one call (`{ plan: [...] }`), asked about as one, and
 * approved once, over a real collection, real CLI credentials, the site's own
 * approval requests and its Activity log, and the door's real limits.
 *
 * - A plan of four from an agent pass at Full on the live site, two of them
 *   critical, is held as ONE request holding all four in order, answered 202:
 *   nothing runs, each operation gets one held Activity row naming the
 *   request, and once approved all four run, each once.
 * - One operation the AI access level refuses (Drafts, a change) refuses the
 *   whole plan, its place only in the error's data: nothing runs and no
 *   request is held, and that operation gets its refused row.
 * - A plan that needs no page runs now, in order, and stops at the operation
 *   that fails, keeping what ran before it; the ones after it never run.
 * - A dry run answers each plan, the combined summary and what a run would do,
 *   and changes nothing: no run, no request, no Activity row.
 * - The same plan sent again while it waits is the same request; the same
 *   operations in another order are another.
 * - An operation whose target the earlier one changes ends the approved
 *   request out of date part-way, the earlier change kept.
 * - Two operations whose plans write the same entry are refused up front,
 *   naming both places; a dry run of them answers that it would be refused.
 * - An operation on the caller's own approval requests is refused in any plan,
 *   naming its place only in the error's data: an approved plan's run has no
 *   sign-in to reach them through.
 * - A plan that runs now binds each operation to the plan it was planned on:
 *   one whose target an earlier operation changed is refused, not run.
 * - A plan that would run now is refused past `INLINE_PLAN_ITEMS` operations
 *   (its dry run says so); a held one of as many runs in the background once
 *   approved, each operation once.
 * - A plan of N operations counts N calls against the credential's limit.
 *
 * What separates a correct door from a plausible broken one: a request per
 * operation (four ids, four Inbox items), a run of the operations that alone
 * would run before the page decides, a combine that lets the plan go on past a
 * refused operation (the draft would be written), a stop that skips the failing
 * operation and runs the next, a dry run that holds or writes, a dedupe that
 * ignores order, a held plan whose approval fails before its first operation
 * (the mixed plan would answer 202), a run not bound to its plan (the second
 * operation would run on the changed entry), a cap on every plan rather than
 * on one that runs now (the held plan of six would be refused), and a limit
 * that counts a plan as one call (the seventh call would be admitted).
 */
process.env.NEXTLY_SECRET =
  process.env.NEXTLY_SECRET ??
  "test-secret-must-be-at-least-32-characters-long!!";

import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import { z } from "zod";

import {
  createCliCredentialService,
  type CliCredentialService,
} from "../../auth/cli-credentials/service";
import { cliCredentialStore } from "../../auth/cli-credentials/store";
import { requireApiKeyAuth } from "../../auth/middleware";
import {
  account,
  makeSuperAdmin,
  minute,
} from "../../cli/__tests__/helpers/local-people";
import {
  ApprovalRequests,
  INLINE_PLAN_ITEMS,
} from "../../domains/agent-access/approvals/approval-requests";
import {
  approvalLongRuns,
  approvalRunKind,
} from "../../domains/agent-access/approvals/approval-run-kind";
import {
  runApproved,
  type ApprovedRunDeps,
} from "../../domains/agent-access/approvals/run-approved";
import type { AIAccessLevel } from "../../domains/ai/ai-contract";
import { forgetAILock, recordAILock } from "../../domains/ai/ai-switch";
import { AI_ACCESS_META_KEY } from "../../domains/command-door/ai-access-level";
import { heldRunEffects } from "../../domains/data/held-effects/end-held-run";
import {
  createDataRunJob,
  DATA_RUN_JOB_SLUG,
} from "../../domains/data/runs/data-run-job";
import { DataRuns } from "../../domains/data/runs/data-runs";
import { RunKindRegistry } from "../../domains/data/runs/run-kinds";
import { JobRegistry } from "../../domains/jobs/job-registry";
import { JobsRepository } from "../../domains/jobs/jobs-repository";
import { runJobsPass } from "../../domains/jobs/jobs-runner";
import { createAgentChangeLimit } from "../../domains/agent-access/limits/agent-changes";
import { createCommandDoorLimits } from "../../domains/limits/command-door-limits";
import {
  createDatabaseLimitStore,
  type DatabaseLimitStore,
} from "../../domains/limits/database-limit-store";
import { createMemoryLimitStore } from "../../domains/limits/memory-limit-store";
import { MetaService } from "../../domains/meta/services/meta-service";
import { NextlyError } from "../../errors/nextly-error";
import { writeOperation } from "../../operations/__tests__/fixtures";
import {
  FIXTURE_COLLECTIONS,
  FIXTURE_POSTS,
} from "../../operations/__tests__/local-door-fixtures";
import type {
  OperationContext,
  OperationDefinition,
  OperationRunContext,
  RiskLevel,
} from "../../operations/definition";
import { APPROVALS_OPERATIONS } from "../../operations/core/approvals";
import { assembleOperationList } from "../../operations/list";
import { OPERATION_RUN_ACTIVITY_COLLECTION } from "../../operations/run/activity";
import { rateLimitClient } from "../../plugins/routes/route-options";
import {
  createTestNextly,
  getConfiguredTestDialects,
  type TestNextly,
} from "../../plugins/test-nextly";
import { APPROVAL_REQUESTS_TABLE } from "../../schemas/approval-requests/table-name";
import { consoleLogger } from "../../shared/types";
import { approvedRunDepsOn } from "../approvals/live";
import { createCommandDoor } from "../command-door/route";
import { siteActorFor } from "../command-door/site-actor";
import { commandDoorSiteReads } from "../command-door/site-state";

const SITE = "http://localhost";
const SECRET = process.env.NEXTLY_SECRET ?? "";

interface Answer {
  status: number;
  body: Record<string, unknown>;
}

/** An answer's error, as the door's envelope carries it. */
function errorOf(answer: Answer) {
  return answer.body.error as
    | { code: string; message: string; data?: Record<string, unknown> }
    | undefined;
}

/** An `activity_log` row as read back: the columns these tests compare. */
interface ActivityRow {
  id: string;
  entryId: string | null;
  collection: string;
  metadata: unknown;
}

function factsOf(row: ActivityRow): Record<string, unknown> {
  return typeof row.metadata === "string"
    ? (JSON.parse(row.metadata) as Record<string, unknown>)
    : ((row.metadata as Record<string, unknown> | null) ?? {});
}

/** The Direct API the run path hands an operation's code. */
function nextlyOf(context: OperationContext) {
  if (context.site === null) throw new Error("no site handle");
  return context.site.nextly;
}

/**
 * A change to one post's state at `level`, as `verb`: its plan reads the
 * entry, names it and its version (so two of them on one entry are compared),
 * and counts one post; its run writes the state.
 */
function stateChange(verb: string, level: RiskLevel, state: string) {
  return writeOperation({
    id: `${FIXTURE_POSTS}.${verb}`,
    command: [FIXTURE_POSTS, verb],
    level,
    input: z.object({ id: z.string() }),
    output: z.object({ state: z.unknown() }),
    examples: [{ summary: `${verb} a post`, input: { id: "1" } }],
    permission: { kind: "permission", name: `update-${FIXTURE_POSTS}` },
    plan: async (context: OperationContext, input: unknown) => {
      const { id } = input as { id: string };
      const entry = (await nextlyOf(context).findByID({
        collection: FIXTURE_POSTS,
        id,
      })) as Record<string, unknown>;
      const action = verb.charAt(0).toUpperCase() + verb.slice(1);
      return {
        steps: [`${action} "${String(entry.title)}"`],
        triggers: [],
        target: { id, state: entry.state ?? null },
        version: { collection: FIXTURE_POSTS, id, rev: String(entry._rev) },
        removesForGood: false,
        summary: { action, count: 1, unit: { one: "post", other: "posts" } },
      };
    },
    run: vi.fn(async (context: OperationRunContext, input: unknown) => {
      const updated = await nextlyOf(context).update({
        collection: FIXTURE_POSTS,
        id: (input as { id: string }).id,
        data: { state },
      });
      return { state: (updated.item as { state?: unknown }).state ?? null };
    }),
  });
}

/** Critical: waits for the approval page on the live site, even at Full. */
const star = stateChange("star", "critical", "starred");
/** A change: runs at Full, refused at Drafts. */
const pin = stateChange("pin", "change", "pinned");
/** A draft: runs at Drafts. */
const note = stateChange("note", "draft", "noted");

/**
 * A change that puts a post back to draft, whose plan reads the post's state
 * but names no version: an earlier operation of the same plan can change what
 * it read without the two being compared up front.
 */
const unstar = writeOperation({
  id: `${FIXTURE_POSTS}.unstar`,
  command: [FIXTURE_POSTS, "unstar"],
  level: "change",
  input: z.object({ id: z.string() }),
  output: z.object({ state: z.unknown() }),
  examples: [{ summary: "Unstar a post", input: { id: "1" } }],
  permission: { kind: "permission", name: `update-${FIXTURE_POSTS}` },
  plan: async (context: OperationContext, input: unknown) => {
    const { id } = input as { id: string };
    const entry = (await nextlyOf(context).findByID({
      collection: FIXTURE_POSTS,
      id,
    })) as Record<string, unknown>;
    return {
      steps: [`Unstar "${String(entry.title)}"`],
      triggers: [],
      target: { id, state: entry.state ?? null },
      removesForGood: false,
    };
  },
  run: vi.fn(async (context: OperationRunContext, input: unknown) => {
    const updated = await nextlyOf(context).update({
      collection: FIXTURE_POSTS,
      id: (input as { id: string }).id,
      data: { state: "draft" },
    });
    return { state: (updated.item as { state?: unknown }).state ?? null };
  }),
});

/** A change whose run always fails, after a plan that reads nothing. */
const jam = writeOperation({
  id: `${FIXTURE_POSTS}.jam`,
  command: [FIXTURE_POSTS, "jam"],
  level: "change",
  input: z.object({}),
  output: z.object({}),
  examples: [{ summary: "Jam", input: {} }],
  permission: { kind: "permission", name: `update-${FIXTURE_POSTS}` },
  plan: () =>
    Promise.resolve({
      steps: ["Jam"],
      triggers: [],
      target: {},
      removesForGood: false,
    }),
  run: vi.fn(() =>
    Promise.reject(NextlyError.conflict({ message: "Jammed." }))
  ),
});

/** A read: it has no place in a plan. */
const peek: OperationDefinition = writeOperation({
  id: `${FIXTURE_POSTS}.peek`,
  command: [FIXTURE_POSTS, "peek"],
  level: "read",
  input: z.object({}),
  output: z.object({}),
  examples: [{ summary: "Peek", input: {} }],
  permission: { kind: "permission", name: `read-${FIXTURE_POSTS}` },
  dryRun: false,
  plan: undefined,
  run: vi.fn(() => Promise.resolve({})),
});

/** A run of `id` that changes as many posts as its input says, and touches none. */
const countedRun = (verb: string, level: RiskLevel) =>
  writeOperation({
    id: `${FIXTURE_POSTS}.${verb}`,
    command: [FIXTURE_POSTS, verb],
    level,
    input: z.object({ items: z.number(), mark: z.string() }),
    output: z.object({}),
    examples: [{ summary: verb, input: { items: 2, mark: "a" } }],
    permission: { kind: "permission", name: `update-${FIXTURE_POSTS}` },
    plan: (_context: OperationContext, input: unknown) => {
      const { items, mark } = input as { items: number; mark: string };
      return Promise.resolve({
        steps: [verb],
        triggers: [],
        // Told apart by its mark, so two asked for alike are one request.
        target: { mark },
        removesForGood: false,
        summary: {
          action: verb,
          count: items,
          unit: { one: "post", other: "posts" },
        },
      });
    },
    run: vi.fn(() => Promise.resolve({})),
  });

/** Runs at Full. */
const sweep = countedRun("sweep", "change");
/**
 * Runs at Full, on what is found changed each time it is planned: one bound to
 * an earlier plan of it is refused before it begins.
 */
const sway: OperationDefinition = (() => {
  const steady = countedRun("sway", "change");
  let planned = 0;
  return {
    ...steady,
    plan: async (context, input) => {
      const plan = await steady.plan?.(context, input);
      if (plan === undefined) throw new Error("sway makes a plan");
      planned += 1;
      return { ...plan, target: { planned } };
    },
  };
})();
/** Waits for the approval page. */
const launch = countedRun("launch", "critical");

/** Core's own: takes back one of the caller's approval requests, at the draft level. */
const withdraw = (() => {
  const found = APPROVALS_OPERATIONS.find(op => op.id === "approvals.reject");
  if (found === undefined) throw new Error("approvals.reject is not listed");
  return found;
})();

/** One operation of a plan, as the body names it. */
const item = (op: { id: string }, input?: unknown) => ({
  operation: op.id,
  ...(input === undefined ? {} : { input }),
});

for (const dialect of getConfiguredTestDialects()) {
  describe(`plans through the command door — ${dialect}`, () => {
    let changesStore: DatabaseLimitStore | undefined;
    let t: TestNextly;
    let meta: MetaService;
    let credentials: CliCredentialService;
    let requests: ApprovalRequests;
    let deps: ApprovedRunDeps;
    /** The site's jobs, which run a long approved plan's data run. */
    let jobs: JobRegistry;
    let door: (req: Request, params: readonly string[]) => Promise<Response>;
    const tokens: Record<string, string> = {};

    async function storeLevel(level: AIAccessLevel): Promise<void> {
      await meta.upsert(AI_ACCESS_META_KEY, {
        changeId: `test-${level}-${Math.random()}`,
        level,
        changedAt: new Date().toISOString(),
        changedBy: null,
        via: "settings",
      });
    }

    async function send(body: unknown, token: string): Promise<Answer> {
      const response = await door(
        new Request(`${SITE}/api/command`, {
          method: "POST",
          headers: {
            authorization: `Bearer ${token}`,
            "content-type": "application/json",
            "nextly-protocol-version": "1",
          },
          body: JSON.stringify(body),
        }),
        ["command"]
      );
      return {
        status: response.status,
        body: (await response.json()) as Record<string, unknown>,
      };
    }

    /** A new post, as a draft, and its id. */
    async function post(title: string): Promise<string> {
      const made = await t.nextly.create({
        collection: FIXTURE_POSTS,
        data: { title, state: "draft" },
      });
      return String((made.item as { id: unknown }).id);
    }

    async function stateOf(id: string): Promise<unknown> {
      const entry = (await t.nextly.findByID({
        collection: FIXTURE_POSTS,
        id,
      })) as Record<string, unknown>;
      return entry.state;
    }

    async function runRows(): Promise<ActivityRow[]> {
      return (await t.adapter.select<ActivityRow>("activity_log")).filter(
        row => row.collection === OPERATION_RUN_ACTIVITY_COLLECTION
      );
    }

    /**
     * The run rows written since `before` was read, by id: a read with no
     * order is not in insertion order on every dialect.
     */
    async function rowsSince(before: readonly ActivityRow[]) {
      const seen = new Set(before.map(row => row.id));
      return (await runRows()).filter(row => !seen.has(row.id));
    }

    async function requestCount(): Promise<number> {
      return (await t.adapter.select(APPROVAL_REQUESTS_TABLE, {})).length;
    }

    /** A sign-in for `who` kept as `as`, and an agent pass made from it as `<as>-pass`. */
    async function signIn(who: string, as: string): Promise<void> {
      const made = await credentials.signIn({ userId: who, machine: null });
      if (!made.ok) throw new Error(`sign-in refused: ${made.reason}`);
      tokens[as] = made.accessToken;
      const verified = await credentials.verify(made.accessToken, "command");
      if (!verified.ok) throw new Error("sign-in unverified");
      const issued = await credentials.issueAgentPass({
        from: verified.credential,
        agentName: "Build agent",
        machine: null,
      });
      if (!issued.ok) throw new Error(`pass refused: ${issued.reason}`);
      tokens[`${as}-pass`] = issued.accessToken;
    }

    const approve = (id: string) =>
      requests.decide(id, { approve: true, by: "ada", via: "browser" });

    beforeAll(async () => {
      recordAILock({ environment: {} });
      t = await createTestNextly({ dialect, collections: FIXTURE_COLLECTIONS });
      meta = new MetaService(t.adapter, consoleLogger);
      await account(t, "ada", "Ada", minute(1));
      await makeSuperAdmin(t, "ada");
      credentials = createCliCredentialService({
        store: cliCredentialStore(t.adapter),
        secret: SECRET,
      });
      await signIn("ada", "ada");
      await signIn("ada", "limits");

      const list = await assembleOperationList({
        core: [
          star,
          pin,
          note,
          unstar,
          jam,
          peek,
          withdraw,
          sweep,
          sway,
          launch,
        ],
      });
      const kinds = new RunKindRegistry();
      const dataRuns = new DataRuns({
        adapter: t.adapter,
        kinds,
        heldEffects: heldRunEffects,
      });
      requests = new ApprovalRequests({
        db: t.adapter,
        notices: () => t.getService("noticesService"),
        credentials: cliCredentialStore(t.adapter),
        longRuns: () => approvalLongRuns(() => dataRuns),
      });
      const environment = () => Promise.resolve("production" as const);
      deps = {
        ...approvedRunDepsOn({
          adapter: t.adapter,
          meta,
          operations: () => Promise.resolve(list),
          actorFor: siteActorFor(t.adapter),
          siteState: { environment },
          runs: () => dataRuns,
        }),
        requests,
        longRuns: () => approvalLongRuns(() => dataRuns),
      };
      kinds.register(approvalRunKind(() => Promise.resolve(deps)));
      jobs = new JobRegistry();
      jobs.register(
        createDataRunJob({
          db: () => t.adapter,
          kinds,
          heldEffects: heldRunEffects,
        })
      );
      // One limit store for the whole file, as a site keeps one: every call
      // below counts against it.
      const limits = createCommandDoorLimits({
        store: createMemoryLimitStore(),
        secret: SECRET,
        singleInstance: true,
        transactions: { transactionOpenInFlow: () => false },
        clientAddress: () => "203.0.113.9",
        clientOf: rateLimitClient,
      });
      // What agents change is counted in the site's own database, as a site counts it.
      changesStore = createDatabaseLimitStore({
        adapter: t.adapter,
        generation: "gen-plans",
        sweepIntervalMs: false,
      });
      const changes = createAgentChangeLimit({
        store: changesStore,
        secret: SECRET,
        singleInstance: false,
        transactions: t.adapter,
        clientAddress: () => null,
        clientOf: rateLimitClient,
      });
      door = createCommandDoor(() =>
        Promise.resolve({
          meta,
          credentials,
          apiKeys: requireApiKeyAuth,
          limits,
          changes,
          phoneSignInAllowed: () => true,
          operations: () => Promise.resolve(list),
          actorFor: siteActorFor(t.adapter),
          siteState: { ...commandDoorSiteReads, environment },
          runs: () => dataRuns,
          approvals: () => requests,
        })
      );
    }, 180_000);

    afterAll(async () => {
      await changesStore?.close();
      await t?.destroy();
      forgetAILock();
    });

    beforeEach(async () => {
      recordAILock({ environment: {} });
      vi.clearAllMocks();
      await storeLevel("full");
    });

    afterEach(() => {
      forgetAILock();
    });

    it("holds a plan of four as one request, approved once, and runs each of the four once, one held row each naming the request", async () => {
      const [a, b, c, d] = await Promise.all(
        ["Held one", "Held two", "Held three", "Held four"].map(post)
      );
      const rowsBefore = await runRows();
      const requestsBefore = await requestCount();

      const answer = await send(
        {
          plan: [
            item(star, { id: a }),
            item(pin, { id: b }),
            item(star, { id: c }),
            item(pin, { id: d }),
          ],
        },
        tokens["ada-pass"]
      );

      expect(answer.status).toBe(202);
      expect(answer.body).toMatchObject({ status: "held", exitCode: 5 });
      const approval = answer.body.approval as { id: string; summary: string };
      expect(approval.summary).toBe("Star 2 posts, pin 2 posts");
      expect(await requestCount()).toBe(requestsBefore + 1);
      const stored = await requests.get(approval.id);
      expect(stored?.items.map(held => [held.operation, held.input])).toEqual([
        [star.id, { id: a }],
        [pin.id, { id: b }],
        [star.id, { id: c }],
        [pin.id, { id: d }],
      ]);
      // The two changes that alone would have run wait with the rest.
      expect(pin.run).not.toHaveBeenCalled();
      expect(star.run).not.toHaveBeenCalled();
      for (const id of [a, b, c, d]) expect(await stateOf(id)).toBe("draft");

      const held = (await rowsSince(rowsBefore)).map(factsOf);
      expect(held).toHaveLength(4);
      // Each row names the plan the request holds, not one made again.
      expect(held.map(facts => facts.plan).sort()).toEqual(
        stored?.items.map(each => each.planId).sort()
      );
      for (const facts of held) {
        expect(facts).toMatchObject({
          outcome: "held",
          request: approval.id,
        });
      }

      expect((await approve(approval.id)).decided).toBe(true);
      const ran = await runApproved(deps, approval.id);
      expect(ran?.state).toBe("ran");
      expect(ran?.result?.map(result => result.status)).toEqual([
        "done",
        "done",
        "done",
        "done",
      ]);
      expect(star.run).toHaveBeenCalledTimes(2);
      expect(pin.run).toHaveBeenCalledTimes(2);
      expect([await stateOf(a), await stateOf(b)]).toEqual([
        "starred",
        "pinned",
      ]);
      expect([await stateOf(c), await stateOf(d)]).toEqual([
        "starred",
        "pinned",
      ]);
    });

    it("refuses the whole plan when the AI access level refuses one operation, naming its place only in the error's data, and changes nothing", async () => {
      await storeLevel("drafts");
      const [a, b] = await Promise.all(["Drafts one", "Drafts two"].map(post));
      const rowsBefore = await runRows();
      const requestsBefore = await requestCount();

      const answer = await send(
        { plan: [item(note, { id: a }), item(pin, { id: b })] },
        tokens["ada-pass"]
      );

      expect(answer.status).toBe(403);
      const error = errorOf(answer);
      expect(error?.code).toBe("AI_ACCESS_LEVEL_EXCEEDED");
      expect(error?.data).toEqual({ runRefused: true, planItems: [1] });
      expect(error?.message).not.toMatch(/\[1\]|item 1|operation 2|index/i);
      // The draft that alone would run at Drafts was never run.
      expect(note.run).not.toHaveBeenCalled();
      expect(await stateOf(a)).toBe("draft");
      expect(await requestCount()).toBe(requestsBefore);
      // The refusing operation's own refused row, as its call alone would
      // write: naming the plan it was refused on, at that plan's level.
      const rows = await rowsSince(rowsBefore);
      expect(rows.map(row => [row.entryId, factsOf(row).outcome])).toEqual([
        [pin.id, "refused"],
      ]);
      expect(factsOf(rows[0])).toMatchObject({
        plan: expect.any(String),
        level: "change",
      });
    });

    it("runs a plan that needs no page now, in order, and stops at the operation that fails, keeping what ran before it", async () => {
      const [a, b] = await Promise.all(["Run one", "Run two"].map(post));

      const answer = await send(
        {
          plan: [item(pin, { id: a }), item(jam, {}), item(pin, { id: b })],
        },
        tokens["ada-pass"]
      );

      expect(answer.status).toBe(200);
      expect(answer.body).toMatchObject({ status: "stopped", exitCode: 1 });
      expect(
        (answer.body.results as { operation: string; status: string }[]).map(
          result => [result.operation, result.status]
        )
      ).toEqual([
        [pin.id, "done"],
        [jam.id, "failed"],
      ]);
      expect(await stateOf(a)).toBe("pinned");
      expect(await stateOf(b)).toBe("draft");
      expect(pin.run).toHaveBeenCalledTimes(1);

      // The control: the same plan without the failing operation runs whole.
      const whole = await send(
        { plan: [item(pin, { id: b }), item(note, { id: a })] },
        tokens["ada-pass"]
      );
      expect(whole.body).toMatchObject({ status: "done", exitCode: 0 });
      expect([await stateOf(b), await stateOf(a)]).toEqual(["pinned", "noted"]);
    });

    it("answers a dry run with each plan, the combined summary and what a run would do, and changes nothing", async () => {
      const [a, b] = await Promise.all(["Dry one", "Dry two"].map(post));
      const rowsBefore = await runRows();
      const requestsBefore = await requestCount();

      const held = await send(
        {
          plan: [item(star, { id: a }), item(pin, { id: b })],
          dryRun: true,
        },
        tokens["ada-pass"]
      );
      expect(held.status).toBe(200);
      expect(held.body).toMatchObject({
        status: "planned",
        exitCode: 0,
        wouldBe: "held",
        summary: { title: "Star 1 post, pin 1 post" },
      });
      const items = held.body.items as {
        operation: string;
        plan: { steps: string[] };
      }[];
      expect(items.map(one => [one.operation, one.plan.steps])).toEqual([
        [star.id, ['Star "Dry one"']],
        [pin.id, ['Pin "Dry two"']],
      ]);

      const run = await send(
        { plan: [item(pin, { id: a }), item(note, { id: b })], dryRun: true },
        tokens["ada-pass"]
      );
      expect(run.body).toMatchObject({ wouldBe: "run", exitCode: 0 });

      await storeLevel("drafts");
      const refused = await send(
        { plan: [item(note, { id: a }), item(pin, { id: b })], dryRun: true },
        tokens["ada-pass"]
      );
      expect(refused.status).toBe(200);
      expect(refused.body).toMatchObject({
        wouldBe: "refused",
        exitCode: 2,
        error: {
          code: "AI_ACCESS_LEVEL_EXCEEDED",
          data: { planItems: [1] },
        },
      });

      expect(star.run).not.toHaveBeenCalled();
      expect(pin.run).not.toHaveBeenCalled();
      expect(note.run).not.toHaveBeenCalled();
      expect([await stateOf(a), await stateOf(b)]).toEqual(["draft", "draft"]);
      expect(await requestCount()).toBe(requestsBefore);
      expect(await rowsSince(rowsBefore)).toEqual([]);
    });

    it("finds the request that waits when the same plan is sent again, and holds another for the same operations in another order", async () => {
      const [a, b] = await Promise.all(["Again one", "Again two"].map(post));
      const plan = [item(star, { id: a }), item(star, { id: b })];

      const first = await send({ plan }, tokens["ada-pass"]);
      const again = await send({ plan }, tokens["ada-pass"]);
      const reversed = await send(
        { plan: [...plan].reverse() },
        tokens["ada-pass"]
      );

      const idOf = (answer: Answer) =>
        (answer.body.approval as { id: string }).id;
      expect([first.status, again.status, reversed.status]).toEqual([
        202, 202, 202,
      ]);
      expect(idOf(again)).toBe(idOf(first));
      expect(idOf(reversed)).not.toBe(idOf(first));
    });

    it("ends an approved request out of date part-way when an earlier operation changes what a later one planned on, keeping the earlier change", async () => {
      const a = await post("Part-way");
      const answer = await send(
        { plan: [item(star, { id: a }), item(unstar, { id: a })] },
        tokens["ada-pass"]
      );
      expect(answer.status).toBe(202);
      const id = (answer.body.approval as { id: string }).id;

      await approve(id);
      const ended = await runApproved(deps, id);

      expect(ended).toMatchObject({
        state: "out_of_date",
        errorCode: "OPERATION_PLAN_CHANGED",
      });
      expect(ended?.result?.map(result => result.status)).toEqual([
        "done",
        "refused",
      ]);
      expect(unstar.run).not.toHaveBeenCalled();
      expect(await stateOf(a)).toBe("starred");
    });

    it("refuses up front two operations whose plans write the same entry, naming both places, and refuses a read naming its place", async () => {
      const a = await post("Same entry");
      const requestsBefore = await requestCount();

      const same = await send(
        { plan: [item(star, { id: a }), item(pin, { id: a })] },
        tokens["ada-pass"]
      );
      expect(same.status).toBe(400);
      expect(errorOf(same)).toMatchObject({
        code: "INVALID_INPUT",
        data: { planItems: [0, 1] },
      });
      // Its dry run answers what a run would do: be refused, naming both.
      const sameDry = await send(
        { plan: [item(star, { id: a }), item(pin, { id: a })], dryRun: true },
        tokens["ada-pass"]
      );
      expect(sameDry.status).toBe(200);
      expect(sameDry.body).toMatchObject({
        status: "planned",
        wouldBe: "refused",
        exitCode: 2,
        error: { code: "INVALID_INPUT", data: { planItems: [0, 1] } },
      });

      const read = await send(
        { plan: [item(pin, { id: a }), item(peek, {})] },
        tokens["ada-pass"]
      );
      expect(read.status).toBe(400);
      expect(errorOf(read)).toMatchObject({
        code: "INVALID_INPUT",
        data: { planItems: [1] },
      });

      expect(star.run).not.toHaveBeenCalled();
      expect(pin.run).not.toHaveBeenCalled();
      expect(await stateOf(a)).toBe("draft");
      expect(await requestCount()).toBe(requestsBefore);
    });

    it("refuses an operation on the caller's own approval requests in any plan, its place only in the error's data, since an approved plan can't reach them", async () => {
      const [a, b, c] = await Promise.all(
        ["Own one", "Own two", "Own three"].map(post)
      );
      // A request of the sign-in's own, waiting, to take back.
      const first = await send(
        { plan: [item(star, { id: a }), item(star, { id: b })] },
        tokens["ada-pass"]
      );
      expect(first.status).toBe(202);
      const waiting = (first.body.approval as { id: string }).id;
      const rowsBefore = await runRows();
      const requestsBefore = await requestCount();

      // Beside a critical change, which would hold the plan, beside a draft,
      // which would run it now, and in a dry run: refused before any plan.
      for (const body of [
        { plan: [item(withdraw, { id: waiting }), item(star, { id: c })] },
        { plan: [item(withdraw, { id: waiting }), item(note, { id: c })] },
        {
          plan: [item(withdraw, { id: waiting }), item(note, { id: c })],
          dryRun: true,
        },
      ]) {
        const answer = await send(body, tokens["ada-pass"]);
        expect(answer.status, JSON.stringify(body)).toBe(400);
        expect(errorOf(answer)).toMatchObject({
          code: "INVALID_INPUT",
          data: { planItems: [0] },
        });
        expect(errorOf(answer)?.message).toContain("`nextly approvals reject`");
        expect(errorOf(answer)?.message).not.toMatch(/\d/);
      }
      expect(await requestCount()).toBe(requestsBefore);
      expect(await rowsSince(rowsBefore)).toEqual([]);
      expect((await requests.get(waiting))?.state).toBe("waiting");
      expect(star.run).not.toHaveBeenCalled();
      expect(note.run).not.toHaveBeenCalled();
      expect(await stateOf(c)).toBe("draft");
    });

    it("binds each operation of a plan that runs now to the plan it was planned on: one whose target an earlier one changed is refused, the earlier change kept", async () => {
      const a = await post("Bound");
      // Pin names the entry it writes; unstar reads its state but names none,
      // so the two are not refused up front, and both are planned on a draft.
      const answer = await send(
        { plan: [item(pin, { id: a }), item(unstar, { id: a })] },
        tokens["ada-pass"]
      );

      expect(answer.status).toBe(200);
      expect(answer.body).toMatchObject({ status: "stopped" });
      expect(
        (
          answer.body.results as {
            operation: string;
            status: string;
            error?: { code: string };
          }[]
        ).map(result => [result.operation, result.status, result.error?.code])
      ).toEqual([
        [pin.id, "done", undefined],
        [unstar.id, "refused", "OPERATION_PLAN_CHANGED"],
      ]);
      expect(unstar.run).not.toHaveBeenCalled();
      expect(await stateOf(a)).toBe("pinned");
    });

    it("refuses a plan that would run now past the operations one call runs, before any runs, and answers its dry run that it would be refused", async () => {
      const count = INLINE_PLAN_ITEMS + 1;
      const posts = await Promise.all(
        Array.from({ length: count }, (_, n) => post(`Now ${n}`))
      );
      const plan = posts.map(id => item(note, { id }));
      const rowsBefore = await runRows();

      const dry = await send({ plan, dryRun: true }, tokens["ada-pass"]);
      expect(dry.status).toBe(200);
      expect(dry.body).toMatchObject({
        status: "planned",
        wouldBe: "refused",
        exitCode: 2,
        error: { code: "INVALID_INPUT" },
      });

      const run = await send({ plan }, tokens["ada-pass"]);
      expect(run.status).toBe(400);
      expect(errorOf(run)?.code).toBe("INVALID_INPUT");
      expect(errorOf(run)?.message).toContain(
        `at most ${INLINE_PLAN_ITEMS} operations`
      );
      expect(note.run).not.toHaveBeenCalled();
      expect(await rowsSince(rowsBefore)).toEqual([]);

      // The control: one fewer runs now, whole.
      const fewer = await send({ plan: plan.slice(1) }, tokens["ada-pass"]);
      expect(fewer.body).toMatchObject({ status: "done", exitCode: 0 });
      expect(note.run).toHaveBeenCalledTimes(count - 1);
    });

    it("holds a plan past the operations one call runs as one request, and runs each once in the background once approved", async () => {
      const count = INLINE_PLAN_ITEMS + 1;
      const posts = await Promise.all(
        Array.from({ length: count }, (_, n) => post(`Long ${n}`))
      );

      const answer = await send(
        { plan: posts.map(id => item(star, { id })) },
        tokens["ada-pass"]
      );
      expect(answer.status).toBe(202);
      const id = (answer.body.approval as { id: string }).id;
      const held = await requests.get(id);
      expect(held?.items).toHaveLength(count);
      expect(held?.runId).not.toBeNull();

      await approve(id);
      expect((await runApproved(deps, id))?.state).toBe("running");
      expect(star.run).not.toHaveBeenCalled();

      // The jobs runner takes the data run's steps, as the site's own does.
      const queue = new JobsRepository(t.adapter);
      const later = new Date(Date.now() + 365 * 24 * 60 * 60 * 1000);
      for (let pass = 0; pass < 20; pass += 1) {
        const due = await queue.findDue({
          now: later,
          limit: 1,
          slug: DATA_RUN_JOB_SLUG,
        });
        if (due.length === 0) break;
        await runJobsPass(t.adapter, jobs, { retentionMs: null });
      }
      const ended = await requests.get(id);
      expect(ended?.state).toBe("ran");
      expect(ended?.result?.map(result => result.status)).toEqual(
        Array.from({ length: count }, () => "done")
      );
      expect(star.run).toHaveBeenCalledTimes(count);
      for (const each of posts) expect(await stateOf(each)).toBe("starred");
    });

    it("counts a plan of N operations as N calls against the credential's limit", async () => {
      // The credential's limit is 120 calls a minute: six plans of twenty are
      // all of it. A fresh sign-in's pass, so no earlier test has counted.
      const a = await post("Limits");
      const twenty = Array.from({ length: 20 }, () => item(unstar, { id: a }));
      for (let plan = 0; plan < 6; plan++) {
        const answer = await send(
          { plan: twenty, dryRun: true },
          tokens["limits-pass"]
        );
        expect(answer.status, `plan ${plan + 1}`).toBe(200);
      }

      const next = await send(
        { operation: unstar.id, input: { id: a }, dryRun: true },
        tokens["limits-pass"]
      );
      expect(next.status).toBe(429);
      expect(errorOf(next)?.code).toBe("RATE_LIMITED");
    });

    it("gives a plan's count back when it stops before any operation begins, and keeps all of it once one did", async () => {
      const [first, second] = [
        item(sweep, { items: 25, mark: "a" }),
        item(sway, { items: 25, mark: "b" }),
      ];
      /** How many runs of 25 the agent of `pass` still has. */
      const runsLeft = async (pass: string): Promise<number> => {
        for (let ran = 0; ran < 5; ran += 1) {
          const next = item(sweep, { items: 25, mark: `left-${ran}` });
          const answer = await send(next, pass);
          if (answer.status !== 200) {
            expect(errorOf(answer)?.code).toBe("AGENT_CHANGE_LIMIT_REACHED");
            return ran;
          }
        }
        return 5;
      };
      for (const [as, plan, statuses, left] of [
        ["none-began", [second, first], ["refused"], 4],
        ["one-began", [first, second], ["done", "refused"], 2],
      ] as const) {
        await signIn("ada", as);
        const pass = tokens[`${as}-pass`] ?? "";
        const stopped = await send({ plan }, pass);
        expect(stopped.body).toMatchObject({
          status: "stopped",
          results: statuses.map(status => ({ status })),
        });
        expect(await runsLeft(pass)).toBe(left);
      }
      expect(sway.run).not.toHaveBeenCalled();
    });

    it("counts what waits for a person when it is asked for: once, and not again when it runs", async () => {
      await signIn("ada", "counted");
      const pass = tokens["counted-pass"] ?? "";
      const held = item(launch, { items: 20, mark: "one" });
      const asked = await send(held, pass);
      expect(asked.status).toBe(202);
      const { id } = asked.body.approval as { id: string };
      // Asking again finds the request that waits, and takes nothing more.
      const again = await send(held, pass);
      expect((again.body.approval as { id: string }).id).toBe(id);
      // A plan that waits is counted as the sum of its items: 20 and 25 more.
      const plan = {
        plan: [
          item(launch, { items: 20, mark: "two" }),
          item(sweep, { items: 5, mark: "three" }),
        ],
      };
      const planAsked = await send(plan, pass);
      expect(planAsked.status).toBe(202);
      const { id: planHeld } = planAsked.body.approval as { id: string };
      expect((await send(plan, pass)).status).toBe(202);

      // 45 are taken, so 55 are left.
      const sweeps = (items: number) =>
        send(item(sweep, { items, mark: "s" }), pass);
      expect((await sweeps(25)).status).toBe(200);
      expect((await sweeps(25)).status).toBe(200);
      const requestsBefore = await requestCount();
      const rowsBefore = await runRows();
      const refused = await send(item(launch, { items: 6, mark: "x" }), pass);
      expect(refused.status).toBe(429);
      expect(errorOf(refused)).toMatchObject({
        code: "AGENT_CHANGE_LIMIT_REACHED",
        data: { asked: 6, left: 5 },
      });
      // Refused before it was held: its person is asked nothing.
      expect(await requestCount()).toBe(requestsBefore);
      // The refusal is in the Activity log, under the operation asked for.
      const refusals = (await rowsSince(rowsBefore)).map(factsOf);
      expect(refusals).toHaveLength(1);
      expect(refusals[0]).toMatchObject({
        operation: launch.id,
        outcome: "refused",
        reason: "AGENT_CHANGE_LIMIT_REACHED",
      });
      expect((await sweeps(5)).status).toBe(200);
      expect((await sweeps(1)).status).toBe(429);

      // At its limit, the agent still takes back what it asked for.
      const taken = await send(item(withdraw, { id: planHeld }), pass);
      expect(taken.status).toBe(200);
      expect((await requests.get(planHeld))?.state).toBe("withdrawn");
      // Its person's own sign-in goes on.
      const own = item(sweep, { items: 25, mark: "own" });
      expect((await send(own, tokens.counted)).status).toBe(200);

      // A person's yes runs it, though its agent has nothing left.
      await approve(id);
      const run = vi.mocked(launch.run);
      run.mockClear();
      expect((await runApproved(deps, id))?.state).toBe("ran");
      expect(run).toHaveBeenCalledTimes(1);
    });
  });
}
