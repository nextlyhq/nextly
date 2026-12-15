/**
 * Approval requests on every configured dialect: a run held for the
 * approval page through the command door, recorded on the site, decided
 * once, and run by the server as its caller, over a real collection, real
 * CLI credentials and the site's own Inbox.
 *
 * - A critical run from an agent pass at Full on the live site answers 202
 *   with the request (`{ id, link, expiresAt, state }`, exit 5): the request
 *   holds the operation, the input as sent, the plan's fingerprint and a
 *   one-line summary; the entry is unchanged and the operation's code never
 *   ran; the person gets an "Approval waiting" item; asking again finds the
 *   same request.
 * - Approved, it runs once, as its caller: a second approval and a second
 *   run change nothing; the result is kept and the inputs cleared.
 * - A plan of four is approved once and each of its four runs once.
 * - A target edited between the request and the approval ends it "out of
 *   date", and nothing runs.
 * - Its caller withdraws it through the door's route, within the sign-in
 *   family it was made through; another person and another of the same
 *   person's sign-ins get the not-found an unknown id gets.
 * - The Inbox item is taken away through each ending: approved, refused,
 *   withdrawn and expired (the clock moved past its hour).
 * - A pass revoked, or its sign-in signed out, before the approval fails the
 *   run before anything runs; a pass at its natural end still runs.
 * - A long plan is recorded with a data run waiting for approval; approving
 *   lets the run go on, and the jobs runner runs each item once.
 *
 * What separates a correct store from a plausible broken one: a hold that
 * runs the operation (the entry would change), a decision that is not one
 * compare-and-set (the second approval would run again), a run not bound to
 * the plan (the edited target would be changed), a withdrawal judged by
 * person alone (Ada's other sign-in could take it back), an Inbox item left
 * behind by an ending, a run that asks only whether the pass is unexpired
 * (the ended pass would fail, the revoked one run), and a long plan run
 * inline (its data run would never leave waiting for approval).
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
import type { ApprovalItem } from "../../domains/agent-access/approvals/types";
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
import type { SiteEnvironment } from "../../domains/environments/environments";
import { JobRegistry } from "../../domains/jobs/job-registry";
import { JobsRepository } from "../../domains/jobs/jobs-repository";
import { runJobsPass } from "../../domains/jobs/jobs-runner";
import { createCommandDoorLimits } from "../../domains/limits/command-door-limits";
import { createMemoryLimitStore } from "../../domains/limits/memory-limit-store";
import { MetaService } from "../../domains/meta/services/meta-service";
import { writeOperation } from "../../operations/__tests__/fixtures";
import {
  FIXTURE_COLLECTIONS,
  FIXTURE_POSTS,
} from "../../operations/__tests__/local-door-fixtures";
import type {
  OperationContext,
  OperationRunContext,
} from "../../operations/definition";
import { assembleOperationList } from "../../operations/list";
import { rateLimitClient } from "../../plugins/routes/route-options";
import {
  createTestNextly,
  getConfiguredTestDialects,
  type TestNextly,
} from "../../plugins/test-nextly";
import { CLI_CREDENTIALS_TABLE } from "../../schemas/cli-credentials/table-name";
import { NOTICES_TABLE } from "../../schemas/notices/table-name";
import { consoleLogger } from "../../shared/types";
import { approvedRunDepsOn } from "../approvals/live";
import { createCommandDoor } from "../command-door/route";
import { siteActorFor } from "../command-door/site-actor";
import { commandDoorSiteReads } from "../command-door/site-state";

const SITE = "http://localhost";
const SECRET = process.env.NEXTLY_SECRET ?? "";
const HOUR = 60 * 60 * 1000;

interface Answer {
  status: number;
  body: Record<string, unknown>;
}

function codeOf(answer: Answer): string | undefined {
  return (answer.body.error as { code?: string } | undefined)?.code;
}

/** The Direct API the run path hands an operation's code. */
function nextlyOf(context: OperationContext) {
  if (context.site === null) throw new Error("no site handle");
  return context.site.nextly;
}

/**
 * A critical change of one post: it stars it. Its plan reads the entry's
 * version, so an edit since changes its fingerprint, and the write is
 * handed that version, as the content operations' are.
 */
const star = writeOperation({
  id: `${FIXTURE_POSTS}.star`,
  command: [FIXTURE_POSTS, "star"],
  level: "critical",
  input: z.object({ id: z.string() }),
  output: z.object({ state: z.unknown() }),
  examples: [{ summary: "Star a post", input: { id: "1" } }],
  permission: { kind: "permission", name: `update-${FIXTURE_POSTS}` },
  plan: async (context: OperationContext, input: unknown) => {
    const { id } = input as { id: string };
    const entry = (await nextlyOf(context).findByID({
      collection: FIXTURE_POSTS,
      id,
    })) as Record<string, unknown>;
    return {
      steps: [`Star "${String(entry.title)}"`],
      triggers: [],
      target: { id, title: entry.title ?? null, state: entry.state ?? null },
      version: { collection: FIXTURE_POSTS, id, rev: String(entry._rev) },
      // The unit as several are counted, so a plan of several adds up.
      summary: {
        action: "Star",
        count: 1,
        unit: { one: "post", other: "posts" },
      },
    };
  },
  run: vi.fn(async (context: OperationRunContext, input: unknown) => {
    const updated = await nextlyOf(context).update({
      collection: FIXTURE_POSTS,
      id: (input as { id: string }).id,
      data: { state: "starred" },
    });
    return { state: (updated.item as { state?: unknown }).state ?? null };
  }),
});

for (const dialect of getConfiguredTestDialects()) {
  describe(`approval requests — ${dialect}`, () => {
    let t: TestNextly;
    let meta: MetaService;
    let credentials: CliCredentialService;
    let requests: ApprovalRequests;
    let deps: ApprovedRunDeps;
    let dataRuns: DataRuns;
    let jobs: JobRegistry;
    let clock = Date.now();
    let environment: () => Promise<SiteEnvironment> = () =>
      Promise.resolve("production");
    let door: (req: Request, params: readonly string[]) => Promise<Response>;
    const tokens: Record<string, string> = {};
    const ids: Record<string, string> = {};

    async function storeLevel(level: AIAccessLevel): Promise<void> {
      await meta.upsert(AI_ACCESS_META_KEY, {
        changeId: `test-${level}-${Math.random()}`,
        level,
        changedAt: new Date().toISOString(),
        changedBy: null,
        via: "settings",
      });
    }

    async function call(
      method: string,
      params: string[],
      token: string,
      body?: unknown
    ): Promise<Answer> {
      const response = await door(
        new Request(`${SITE}/api/${params.join("/")}`, {
          method,
          headers: {
            authorization: `Bearer ${token}`,
            "content-type": "application/json",
            "nextly-protocol-version": "1",
          },
          ...(body === undefined ? {} : { body: JSON.stringify(body) }),
        }),
        params
      );
      return {
        status: response.status,
        body: (await response.json()) as Record<string, unknown>,
      };
    }

    const serve = (body: unknown, token: string) =>
      call("POST", ["command"], token, body);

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

    /** The "Approval waiting" items about request `id`. */
    async function waitingItems(id: string) {
      return t.adapter.select<{ userId: string }>(NOTICES_TABLE, {
        columns: ["userId"],
        where: {
          and: [
            { column: "kind", op: "=", value: "approvals.waiting" },
            { column: "subjectId", op: "=", value: id },
          ],
        },
      });
    }

    /** A sign-in for `who`, and an agent pass made from it. */
    async function signIn(
      who: string,
      as: string
    ): Promise<{ signIn: string; pass: string }> {
      const made = await credentials.signIn({ userId: who, machine: null });
      if (!made.ok) throw new Error(`sign-in refused: ${made.reason}`);
      tokens[as] = made.accessToken;
      ids[as] = made.credentialId;
      const verified = await credentials.verify(made.accessToken, "command");
      if (!verified.ok) throw new Error("sign-in unverified");
      const issued = await credentials.issueAgentPass({
        from: verified.credential,
        agentName: "Build agent",
        machine: null,
      });
      if (!issued.ok) throw new Error(`pass refused: ${issued.reason}`);
      tokens[`${as}-pass`] = issued.accessToken;
      ids[`${as}-pass`] = issued.credentialId;
      return { signIn: as, pass: `${as}-pass` };
    }

    /** Hold a star of `postId` through the door as `token`, and the request's id. */
    async function held(postId: string, token: string): Promise<string> {
      const answer = await serve(
        { operation: star.id, input: { id: postId } },
        token
      );
      expect(answer.status).toBe(202);
      return (answer.body.approval as { id: string }).id;
    }

    /** A dry run's plan through the door: the item a plan of several holds. */
    async function itemFor(postId: string): Promise<ApprovalItem> {
      const planned = await serve(
        { operation: star.id, input: { id: postId }, dryRun: true },
        tokens.ada
      );
      expect(planned.body.status).toBe("planned");
      const plan = planned.body.plan as {
        id: string;
        fingerprint: string;
        steps: string[];
      };
      return {
        operation: star.id,
        command: star.command,
        input: { id: postId },
        planId: plan.id,
        fingerprint: plan.fingerprint,
        level: "critical",
        cannotBeUndone: false,
        group: null,
        steps: plan.steps,
        summary: {
          action: "Star",
          count: 1,
          unit: { one: "post", other: "posts" },
        },
      };
    }

    const approve = (id: string) =>
      requests.decide(id, { approve: true, by: "ada", via: "browser" });

    beforeAll(async () => {
      recordAILock({ environment: {} });
      t = await createTestNextly({ dialect, collections: FIXTURE_COLLECTIONS });
      meta = new MetaService(t.adapter, consoleLogger);
      await account(t, "ada", "Ada", minute(1));
      await makeSuperAdmin(t, "ada");
      await account(t, "ed", "Ed", minute(2));
      await makeSuperAdmin(t, "ed");
      credentials = createCliCredentialService({
        store: cliCredentialStore(t.adapter),
        secret: SECRET,
      });
      await signIn("ada", "ada");
      await signIn("ed", "ed");
      await signIn("ada", "ada2");

      const list = await assembleOperationList({ core: [star] });
      const kinds = new RunKindRegistry();
      dataRuns = new DataRuns({
        adapter: t.adapter,
        kinds,
        heldEffects: heldRunEffects,
      });
      requests = new ApprovalRequests({
        db: t.adapter,
        notices: () => t.getService("noticesService"),
        credentials: cliCredentialStore(t.adapter),
        longRuns: () => approvalLongRuns(() => dataRuns),
        now: () => clock,
      });
      deps = {
        ...approvedRunDepsOn({
          adapter: t.adapter,
          meta,
          operations: () => Promise.resolve(list),
          actorFor: siteActorFor(t.adapter),
          siteState: { environment: () => environment() },
          runs: () => dataRuns,
        }),
        requests,
        longRuns: () => approvalLongRuns(() => dataRuns),
        now: () => clock,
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
      door = createCommandDoor(() =>
        Promise.resolve({
          meta,
          credentials,
          apiKeys: requireApiKeyAuth,
          limits: createCommandDoorLimits({
            store: createMemoryLimitStore(),
            secret: SECRET,
            singleInstance: true,
            transactions: { transactionOpenInFlow: () => false },
            clientAddress: () => "203.0.113.9",
            clientOf: rateLimitClient,
          }),
          phoneSignInAllowed: () => true,
          operations: () => Promise.resolve(list),
          actorFor: siteActorFor(t.adapter),
          siteState: {
            ...commandDoorSiteReads,
            environment: () => environment(),
          },
          runs: () => dataRuns,
          approvals: () => requests,
        })
      );
    }, 180_000);

    afterAll(async () => {
      await t?.destroy();
      forgetAILock();
    });

    beforeEach(async () => {
      recordAILock({ environment: {} });
      vi.clearAllMocks();
      clock = Date.now();
      environment = () => Promise.resolve("production");
      await storeLevel("full");
    });

    afterEach(() => {
      forgetAILock();
    });

    it("holds an approval-level run from an agent pass: 202 with the request, the data unchanged, the person's Inbox item, and the same request when asked again", async () => {
      const postId = await post("Held menu");
      const answer = await serve(
        { operation: star.id, input: { id: postId } },
        tokens["ada-pass"]
      );
      expect(answer.status).toBe(202);
      expect(answer.body).toMatchObject({ status: "held", exitCode: 5 });
      const approval = answer.body.approval as Record<string, string>;
      expect(approval).toEqual({
        id: expect.any(String),
        link: `${SITE}/admin/approvals/${approval.id}`,
        expiresAt: new Date(clock + HOUR).toISOString(),
        state: "waiting",
      });

      const stored = await requests.get(approval.id);
      expect(stored).toMatchObject({
        state: "waiting",
        personId: "ada",
        callerKind: "agent-pass",
        credentialId: ids["ada-pass"],
        credentialFamilyId: ids.ada,
        agentName: "Build agent",
        door: "site",
        environment: "production",
        summary: { title: "Star 1 post", cannotBeUndone: false },
      });
      expect(stored?.items).toEqual([
        expect.objectContaining({
          operation: star.id,
          input: { id: postId },
          level: "critical",
          steps: ['Star "Held menu"'],
          fingerprint: expect.stringMatching(/^sha256:/),
        }),
      ]);
      expect(star.run).not.toHaveBeenCalled();
      expect(await stateOf(postId)).toBe("draft");
      expect(await waitingItems(approval.id)).toEqual([{ userId: "ada" }]);

      const again = await serve(
        { operation: star.id, input: { id: postId } },
        tokens["ada-pass"]
      );
      expect((again.body.approval as { id: string }).id).toBe(approval.id);
      expect(await waitingItems(approval.id)).toHaveLength(1);
    });

    it("runs an approved request once, as its caller: a second approval and a second run change nothing, and the inputs are cleared", async () => {
      const postId = await post("Approved menu");
      const id = await held(postId, tokens["ada-pass"]);
      expect((await approve(id)).decided).toBe(true);
      const second = await approve(id);
      expect(second.decided).toBe(false);
      expect(second.request.state).toBe("approved");
      expect(second.request.passAtApproval).toBe("standing");

      const ran = await runApproved(deps, id);
      expect(ran).toMatchObject({
        state: "ran",
        errorCode: null,
        result: [
          {
            operation: star.id,
            status: "done",
            exitCode: 0,
            result: { state: "starred" },
          },
        ],
      });
      expect(ran?.items[0]).toMatchObject({ input: null, steps: null });
      expect(ran?.inputsClearedAt).not.toBeNull();
      expect(await stateOf(postId)).toBe("starred");
      expect(await runApproved(deps, id)).toMatchObject({ state: "ran" });
      expect(star.run).toHaveBeenCalledTimes(1);
    });

    it("approves a plan of four once and runs each of the four once", async () => {
      const posts = await Promise.all(
        ["One", "Two", "Three", "Four"].map(title => post(title))
      );
      const items = await Promise.all(posts.map(postId => itemFor(postId)));
      const request = await requests.hold({
        caller: {
          kind: "agent-pass",
          credentialId: ids["ada-pass"],
          familyId: ids.ada,
          personId: "ada",
          agentName: "Build agent",
          machine: null,
        },
        door: "site",
        environment: "production",
        items,
      });
      expect(request.summary.title).toBe("Star 4 posts");
      expect(request.runId).toBeNull();
      expect(star.run).not.toHaveBeenCalled();

      expect((await approve(request.id)).decided).toBe(true);
      const ran = await runApproved(deps, request.id);
      expect(ran?.state).toBe("ran");
      expect(ran?.result?.map(item => item.status)).toEqual([
        "done",
        "done",
        "done",
        "done",
      ]);
      expect(star.run).toHaveBeenCalledTimes(4);
      for (const postId of posts) expect(await stateOf(postId)).toBe("starred");
    });

    it("ends a request whose target was edited between the request and the approval out of date, and runs nothing", async () => {
      const postId = await post("Edited menu");
      const id = await held(postId, tokens["ada-pass"]);
      await t.nextly.update({
        collection: FIXTURE_POSTS,
        id: postId,
        data: { title: "Edited since", _overwrite: true },
      });
      await approve(id);
      const ended = await runApproved(deps, id);
      expect(ended).toMatchObject({
        state: "out_of_date",
        errorCode: "OPERATION_PLAN_CHANGED",
      });
      expect(star.run).not.toHaveBeenCalled();
      expect(await stateOf(postId)).toBe("draft");
    });

    it("lets its caller withdraw a request within its sign-in family, and answers anyone else as an unknown id", async () => {
      const postId = await post("Withdrawn menu");
      const id = await held(postId, tokens["ada-pass"]);
      const path = ["command", "approvals", id];
      const withdraw = [...path, "withdraw"];

      // Another person, and another of Ada's own sign-ins.
      for (const other of [tokens.ed, tokens.ada2]) {
        expect((await call("GET", path, other)).status).toBe(404);
        expect((await call("POST", withdraw, other)).status).toBe(404);
      }
      expect((await requests.get(id))?.state).toBe("waiting");

      // The sign-in the pass was made from reads and withdraws it.
      const read = await call("GET", path, tokens.ada);
      expect(read.status).toBe(200);
      expect(read.body).toMatchObject({ id, state: "waiting" });
      const listed = await call("GET", ["command", "approvals"], tokens.ada);
      expect(
        (listed.body.items as { id: string }[]).map(item => item.id)
      ).toContain(id);
      const done = await call("POST", withdraw, tokens.ada);
      expect(done.status).toBe(200);
      expect(done.body).toMatchObject({ item: { id, state: "withdrawn" } });
      expect(codeOf(await call("POST", withdraw, tokens.ada))).toBe("CONFLICT");
      // Withdrawn, it is never approved.
      expect((await approve(id)).decided).toBe(false);
      expect(star.run).not.toHaveBeenCalled();
    });

    it("takes the Inbox item away through each ending: approved, refused, withdrawn and expired", async () => {
      const ending: Record<string, (id: string) => Promise<unknown>> = {
        approved: id => approve(id),
        refused: id =>
          requests.decide(id, { approve: false, by: "ada", via: "phone" }),
        withdrawn: id => requests.withdraw(id, { familyId: ids.ada }),
        expired: async id => {
          clock += HOUR;
          return requests.get(id);
        },
      };
      for (const [state, end] of Object.entries(ending)) {
        clock = Date.now();
        const id = await held(await post(`Inbox ${state}`), tokens["ada-pass"]);
        expect(await waitingItems(id), state).toHaveLength(1);
        await end(id);
        expect((await requests.get(id))?.state, state).toBe(state);
        expect(await waitingItems(id), state).toEqual([]);
      }
    });

    it("fails a request whose pass was revoked or whose sign-in signed out before the approval, and runs one whose pass reached its natural end", async () => {
      const cases = [
        ["revoked", "APPROVAL_CALLER_REVOKED"],
        ["signed-out", "APPROVAL_CALLER_SIGNED_OUT"],
        ["ended", null],
      ] as const;
      for (const [how, code] of cases) {
        const who = `ada-${how}`;
        await signIn("ada", who);
        const postId = await post(`Pass ${how}`);
        const id = await held(postId, tokens[`${who}-pass`]);
        if (how === "revoked") {
          await credentials.revoke(
            { credentialId: ids[`${who}-pass`], userId: "ada" },
            "revoked"
          );
        } else if (how === "signed-out") {
          await credentials.revoke(
            { credentialId: ids[who], userId: "ada" },
            "revoked"
          );
        } else {
          // The pass's 4 hours are over.
          await t.adapter.updateCount(
            CLI_CREDENTIALS_TABLE,
            { ends_at: Date.now() - 1000 },
            { and: [{ column: "id", op: "=", value: ids[`${who}-pass`] }] }
          );
        }
        const decided = await approve(id);
        expect(decided.request.passAtApproval, how).toBe(how);
        const ended = await runApproved(deps, id);
        expect(ended?.state, how).toBe(code === null ? "ran" : "failed");
        expect(ended?.errorCode, how).toBe(code);
        expect(await stateOf(postId), how).toBe(
          code === null ? "starred" : "draft"
        );
      }
      expect(star.run).toHaveBeenCalledTimes(1);
    });

    it("runs a long plan through a data run: waiting for approval, then queued once approved, each item once", async () => {
      const count = INLINE_PLAN_ITEMS + 1;
      const posts = await Promise.all(
        Array.from({ length: count }, (_, n) => post(`Long ${n}`))
      );
      const items = await Promise.all(posts.map(postId => itemFor(postId)));
      const request = await requests.hold({
        caller: {
          kind: "cli-sign-in",
          credentialId: ids.ada,
          familyId: ids.ada,
          personId: "ada",
          agentName: null,
          machine: null,
        },
        door: "site",
        environment: "production",
        items,
      });
      expect(request.runId).not.toBeNull();
      const runId = request.runId as string;
      expect((await dataRuns.get(runId))?.state).toBe("waiting_for_approval");

      await approve(request.id);
      expect((await runApproved(deps, request.id))?.state).toBe("running");
      expect((await dataRuns.get(runId))?.state).toBe("queued");
      expect(star.run).not.toHaveBeenCalled();

      const queue = new JobsRepository(t.adapter);
      const later = new Date(Date.now() + 365 * 24 * HOUR);
      for (let pass = 0; pass < 20; pass += 1) {
        const due = await queue.findDue({
          now: later,
          limit: 1,
          slug: DATA_RUN_JOB_SLUG,
        });
        if (due.length === 0) break;
        await runJobsPass(t.adapter, jobs, { retentionMs: null });
      }
      expect((await dataRuns.get(runId))?.state).toBe("done");
      const ended = await requests.get(request.id);
      expect(ended?.state).toBe("ran");
      expect(ended?.result).toHaveLength(count);
      expect(star.run).toHaveBeenCalledTimes(count);
      for (const postId of posts) expect(await stateOf(postId)).toBe("starred");
    });

    /** A long plan held for `who`'s sign-in and approved, and its data run let go. */
    async function approvedLongPlan(who: string): Promise<{
      id: string;
      runId: string;
      posts: string[];
    }> {
      const posts = await Promise.all(
        Array.from({ length: INLINE_PLAN_ITEMS + 1 }, (_, n) =>
          post(`${who} ${n}`)
        )
      );
      const request = await requests.hold({
        caller: {
          kind: "cli-sign-in",
          credentialId: ids[who],
          familyId: ids[who],
          personId: "ada",
          agentName: null,
          machine: null,
        },
        door: "site",
        environment: "production",
        items: await Promise.all(posts.map(postId => itemFor(postId))),
      });
      await approve(request.id);
      return { id: request.id, runId: request.runId as string, posts };
    }

    /** One step of request `id`'s data run, taken from `next`, as the jobs runner takes it. */
    function stepAt(runId: string, id: string, next: number) {
      return approvalRunKind(() => Promise.resolve(deps)).step({
        runId,
        runnerId: `runner-${Math.random()}`,
        input: { requestId: id },
        position: { next },
        step: next,
        stepDeadline: new Date(Date.now() + 60_000),
        now: new Date(),
      });
    }

    it("goes on from an item's saved outcome when the step that ran it is taken again, and never runs it twice", async () => {
      await signIn("ada", "ada-replay");
      const { id, runId, posts } = await approvedLongPlan("ada-replay");
      expect((await runApproved(deps, id))?.state).toBe("running");

      const first = await stepAt(runId, id, 0);
      expect(first.position).toEqual({ next: 1 });
      // The runner stopped before it recorded that position: the step is
      // taken again from the same one, and finds the item's outcome saved.
      const again = await stepAt(runId, id, 0);

      expect(again.position).toEqual({ next: 1 });
      expect(again.finished).toBeUndefined();
      expect(star.run).toHaveBeenCalledTimes(1);
      expect(await stateOf(posts[0])).toBe("starred");
      expect((await requests.get(id))?.result?.[0]?.status).toBe("done");
    });

    it("fails a long plan before its next item when its sign-in signs out between steps", async () => {
      await signIn("ada", "ada-between");
      const { id, runId, posts } = await approvedLongPlan("ada-between");
      expect((await runApproved(deps, id))?.state).toBe("running");
      await stepAt(runId, id, 0);

      await credentials.revoke(
        { credentialId: ids["ada-between"], userId: "ada" },
        "revoked"
      );
      const stopped = await stepAt(runId, id, 1);

      expect(stopped.finished).toBeDefined();
      const ended = await requests.get(id);
      expect(ended?.state).toBe("failed");
      expect(ended?.errorCode).toBe("APPROVAL_CALLER_SIGNED_OUT");
      expect(ended?.result).toHaveLength(1);
      expect(star.run).toHaveBeenCalledTimes(1);
      expect(await stateOf(posts[1])).toBe("draft");
    });

    it("lets a long plan's data run go when its run is asked again after letting it go failed part-way", async () => {
      await signIn("ada", "ada-release");
      const { id, runId } = await approvedLongPlan("ada-release");
      const failing: ApprovedRunDeps = {
        ...deps,
        longRuns: () => ({
          ...approvalLongRuns(() => dataRuns),
          release: () => Promise.reject(new Error("the process stopped")),
        }),
      };

      await expect(runApproved(failing, id)).rejects.toThrow(
        "the process stopped"
      );
      expect((await requests.get(id))?.state).toBe("running");
      expect((await dataRuns.get(runId))?.state).toBe("waiting_for_approval");

      expect((await runApproved(deps, id))?.state).toBe("running");
      expect((await dataRuns.get(runId))?.state).toBe("queued");
      // Asked once more, the run it already let go is left as it is.
      expect((await runApproved(deps, id))?.state).toBe("running");
      expect((await dataRuns.get(runId))?.state).toBe("queued");
    });

    it("holds the same operations in another order as a request of its own", async () => {
      const [a, b] = await Promise.all([post("Order A"), post("Order B")]);
      const [itemA, itemB] = await Promise.all([itemFor(a), itemFor(b)]);
      const caller = {
        kind: "cli-sign-in" as const,
        credentialId: ids.ada,
        familyId: ids.ada,
        personId: "ada",
        agentName: null,
        machine: null,
      };
      const hold = (items: ApprovalItem[]) =>
        requests.hold({
          caller,
          door: "site",
          environment: "production",
          items,
        });

      const ab = await hold([itemA, itemB]);
      const ba = await hold([itemB, itemA]);
      const abAgain = await hold([itemA, itemB]);

      expect(ba.id).not.toBe(ab.id);
      expect(abAgain.id).toBe(ab.id);
    });
  });
}
