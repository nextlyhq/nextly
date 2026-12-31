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
 *   run before anything runs; a pass at its natural end still runs a short
 *   operation, and starts no long one: its request says to ask again.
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
import { role } from "../../domains/workflows/__tests__/helpers/step-harness";
import {
  ApprovalRequests,
  INLINE_PLAN_ITEMS,
} from "../../domains/agent-access/approvals/approval-requests";
import {
  approvalLongRuns,
  approvalRunKind,
} from "../../domains/agent-access/approvals/approval-run-kind";
import { INLINE_RUN_LEASE_MS } from "../../domains/agent-access/approvals/request-states";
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
import { memoryChangeLimit } from "../../domains/agent-access/limits/__tests__/helpers/memory-change-limit";
import { createCommandDoorLimits } from "../../domains/limits/command-door-limits";
import { createMemoryLimitStore } from "../../domains/limits/memory-limit-store";
import { MetaService } from "../../domains/meta/services/meta-service";
import { writeOperation } from "../../operations/__tests__/fixtures";
import {
  STUB_EXPORT,
  stubExportOperation,
  stubRunKind,
} from "../../operations/__tests__/long-run-fixtures";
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
import { APPROVAL_REQUESTS_TABLE } from "../../schemas/approval-requests/table-name";
import { CLI_CREDENTIALS_TABLE } from "../../schemas/cli-credentials/table-name";
import { NOTICES_TABLE } from "../../schemas/notices/table-name";
import { resumeRun } from "../../operations/long/resume";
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

/** The title `starTitled` looks for when its call sends no input. */
const DEFAULT_TITLE = "The default post";

/**
 * A critical star of the post with a title, whose input has a default: a call
 * that sends none stars the post titled {@link DEFAULT_TITLE}. The default
 * applies to a missing input only: a call may send `null`, which reaches the
 * run as `null` (and stars the same post), so the run's input tells the two
 * apart.
 */
const starTitled = writeOperation({
  id: `${FIXTURE_POSTS}.star-titled`,
  command: [FIXTURE_POSTS, "star-titled"],
  level: "critical",
  input: z
    .object({ title: z.string() })
    .nullable()
    .default({ title: DEFAULT_TITLE }),
  output: z.object({ state: z.unknown() }),
  examples: [
    { summary: "Star the default post", input: { title: DEFAULT_TITLE } },
  ],
  permission: { kind: "permission", name: `update-${FIXTURE_POSTS}` },
  plan: async (context: OperationContext, input: unknown) => {
    const title = (input as { title: string } | null)?.title ?? DEFAULT_TITLE;
    const found = await nextlyOf(context).find({
      collection: FIXTURE_POSTS,
      where: { title: { equals: title } },
      limit: 1,
    });
    const entry = found.items[0] as Record<string, unknown>;
    const id = String(entry.id);
    return {
      steps: [`Star "${title}"`],
      triggers: [],
      target: { id, title, state: entry.state ?? null },
      version: { collection: FIXTURE_POSTS, id, rev: String(entry._rev) },
      summary: {
        action: "Star",
        count: 1,
        unit: { one: "post", other: "posts" },
      },
    };
  },
  run: vi.fn(async (context: OperationRunContext, input: unknown) => {
    const title = (input as { title: string } | null)?.title ?? DEFAULT_TITLE;
    const found = await nextlyOf(context).find({
      collection: FIXTURE_POSTS,
      where: { title: { equals: title } },
      limit: 1,
    });
    const updated = await nextlyOf(context).update({
      collection: FIXTURE_POSTS,
      id: String((found.items[0] as { id: unknown }).id),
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
      body?: unknown,
      query = ""
    ): Promise<Answer> {
      const response = await door(
        new Request(`${SITE}/api/${params.join("/")}${query}`, {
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

      const list = await assembleOperationList({
        core: [star, starTitled, stubExportOperation],
      });
      const kinds = new RunKindRegistry();
      kinds.register(stubRunKind(STUB_EXPORT));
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
          changes: memoryChangeLimit(),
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
        // What it asks in one line, for the command line to print beside the link.
        summary: "Star 1 post",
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

      // Another person, and another of Ada's own sign-ins: not read, not
      // withdrawn, and not listed.
      for (const other of [tokens.ed, tokens.ada2]) {
        expect((await call("GET", path, other)).status).toBe(404);
        expect((await call("POST", withdraw, other)).status).toBe(404);
        const theirs = await call("GET", ["command", "approvals"], other);
        expect(theirs.status).toBe(200);
        expect(
          (theirs.body.items as { id: string }[]).map(item => item.id)
        ).not.toContain(id);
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

    it("starts an approved long operation only while its pass stands, and still runs a short one after its natural end", async () => {
      const exportItem = async (): Promise<ApprovalItem> => {
        const input = { items: 1 };
        const planned = await serve(
          { operation: STUB_EXPORT, input, dryRun: true },
          tokens.ada
        );
        const plan = planned.body.plan as {
          id: string;
          fingerprint: string;
          steps: string[];
        };
        return {
          operation: STUB_EXPORT,
          command: stubExportOperation.command,
          input,
          planId: plan.id,
          fingerprint: plan.fingerprint,
          level: "critical",
          cannotBeUndone: false,
          group: null,
          steps: plan.steps,
          summary: null,
        };
      };
      const failure = {
        code: "CONFLICT",
        message:
          "The agent's pass this was asked with has ended, so a long run can't be started with it. Ask again with a new one.",
      };
      const rows = [
        ["standing", false, "ran", null, ["started"]],
        ["revoked", false, "failed", "APPROVAL_CALLER_REVOKED", []],
        ["ended", false, "failed", "CONFLICT", ["failed"]],
        ["ended", true, "failed", "CONFLICT", ["done", "failed"]],
      ] as const;
      for (const [how, shortFirst, state, code, statuses] of rows) {
        const row = `${how}${shortFirst ? ", a short one first" : ""}`;
        const who = `long-${how}-${shortFirst}`;
        await signIn("ada", who);
        const postId = await post(`Long ${row}`);
        const request = await requests.hold({
          caller: {
            kind: "agent-pass",
            credentialId: ids[`${who}-pass`],
            familyId: ids[who],
            personId: "ada",
            agentName: "Build agent",
            machine: null,
          },
          door: "site",
          environment: "production",
          items: [
            ...(shortFirst ? [await itemFor(postId)] : []),
            await exportItem(),
          ],
        });
        if (how === "revoked") {
          await credentials.revoke(
            { credentialId: ids[`${who}-pass`], userId: "ada" },
            "revoked"
          );
        } else if (how === "ended") {
          await t.adapter.updateCount(
            CLI_CREDENTIALS_TABLE,
            { ends_at: Date.now() - 1000 },
            { and: [{ column: "id", op: "=", value: ids[`${who}-pass`] }] }
          );
        }
        const before = await dataRuns.list({ limit: 50, kind: STUB_EXPORT });
        await approve(request.id);
        const ended = await runApproved(deps, request.id);
        expect(ended?.state, row).toBe(state);
        expect(ended?.errorCode, row).toBe(code);
        expect(
          ended?.result?.map(item => item.status),
          row
        ).toEqual(statuses);
        if (how === "ended") {
          expect(ended?.result?.at(-1)?.error, row).toEqual(failure);
        }
        expect(await stateOf(postId), row).toBe(
          shortFirst ? "starred" : "draft"
        );
        const after = await dataRuns.list({ limit: 50, kind: STUB_EXPORT });
        expect(after.length - before.length, row).toBe(state === "ran" ? 1 : 0);
      }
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
    function stepAt(
      runId: string,
      id: string,
      next: number,
      using: ApprovedRunDeps = deps
    ) {
      return approvalRunKind(() => Promise.resolve(using)).step({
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

    it("answers an API key's calls to the requests as an empty list and unknown ids", async () => {
      const postId = await post("Key reader");
      const id = await held(postId, tokens["ada-pass"]);
      const reader = await role(t, "approval-key-reader", [
        ["read", FIXTURE_POSTS],
      ]);
      const apiKeys = t.getService("apiKeyService") as unknown as {
        createApiKey: (
          userId: string,
          input: {
            name: string;
            tokenType: string;
            roleId: string;
            expiresIn: string;
          }
        ) => Promise<{ key: string }>;
      };
      const { key } = await apiKeys.createApiKey("ada", {
        name: "approvals reader",
        tokenType: "role-based",
        roleId: reader,
        expiresIn: "unlimited",
      });

      const listed = await call("GET", ["command", "approvals"], key);
      expect(listed.status).toBe(200);
      expect(listed.body).toMatchObject({ items: [], meta: { total: 0 } });
      const path = ["command", "approvals", id];
      expect((await call("GET", path, key)).status).toBe(404);
      expect((await call("POST", [...path, "withdraw"], key)).status).toBe(404);
      expect((await requests.get(id))?.state).toBe("waiting");
    });

    it("pages its caller's requests with their true total, and answers a known address asked the wrong way with 405", async () => {
      await signIn("ada", "ada-pages");
      const token = tokens["ada-pages"];
      const made = [];
      for (const n of [1, 2, 3]) {
        made.push(await held(await post(`Paged ${n}`), token));
      }
      const list = ["command", "approvals"];

      const first = await call("GET", list, token, undefined, "?limit=2");
      expect(first.status).toBe(200);
      expect(first.body.items).toHaveLength(2);
      expect(first.body.meta).toMatchObject({
        total: 3,
        page: 1,
        limit: 2,
        totalPages: 2,
        hasNext: true,
        hasPrev: false,
      });
      const second = await call(
        "GET",
        list,
        token,
        undefined,
        "?limit=2&page=2"
      );
      expect(second.body.items).toHaveLength(1);
      expect(second.body.meta).toMatchObject({
        total: 3,
        page: 2,
        hasNext: false,
        hasPrev: true,
      });
      const seen = [
        ...(first.body.items as { id: string }[]),
        ...(second.body.items as { id: string }[]),
      ].map(item => item.id);
      expect([...seen].sort()).toEqual([...made].sort());
      expect(
        (await call("GET", list, token, undefined, "?limit=0")).status
      ).toBe(400);

      const one = [...list, made[0]];
      for (const [method, path] of [
        ["DELETE", one],
        ["POST", one],
        ["GET", [...one, "withdraw"]],
        ["POST", list],
      ] as const) {
        const answer = await call(method, [...path], token);
        expect(answer.status, `${method} ${path.join("/")}`).toBe(405);
      }
      expect((await call("GET", [...one, "other"], token)).status).toBe(404);
    });

    it("attaches a long plan's run when the request is found without one, and never runs it inline", async () => {
      await signIn("ada", "ada-unattached");
      const who = "ada-unattached";
      const posts = await Promise.all(
        Array.from({ length: INLINE_PLAN_ITEMS + 1 }, (_, n) =>
          post(`Unattached ${n}`)
        )
      );
      const hold = {
        caller: {
          kind: "cli-sign-in" as const,
          credentialId: ids[who],
          familyId: ids[who],
          personId: "ada",
          agentName: null,
          machine: null,
        },
        door: "site" as const,
        environment: "production" as const,
        items: await Promise.all(posts.map(postId => itemFor(postId))),
      };
      // The request is made, and the stop comes before its run is attached.
      const stopping = new ApprovalRequests({
        db: t.adapter,
        notices: () => t.getService("noticesService"),
        credentials: cliCredentialStore(t.adapter),
        longRuns: () => ({
          ...approvalLongRuns(() => dataRuns),
          startWaiting: () => Promise.reject(new Error("the process stopped")),
        }),
        now: () => clock,
      });
      await expect(stopping.hold(hold)).rejects.toThrow("the process stopped");
      // Read from the table itself, as it was left.
      const rows = await t.adapter.select<{ id: string; runId: string | null }>(
        APPROVAL_REQUESTS_TABLE,
        {
          columns: ["id", "runId"],
          where: {
            and: [{ column: "credentialFamilyId", op: "=", value: ids[who] }],
          },
        }
      );
      expect(rows).toHaveLength(1);
      expect(rows[0].runId).toBeNull();

      // Approved as it stands, then run: it gets its run, and nothing runs inline.
      await approve(rows[0].id);
      const ran = await runApproved(deps, rows[0].id);
      expect(ran?.state).toBe("running");
      expect(ran?.runId).not.toBeNull();
      expect((await dataRuns.get(ran?.runId as string))?.state).toBe("queued");
      expect(star.run).not.toHaveBeenCalled();

      // Held again while it waits, a second request's run is attached too.
      await expect(
        stopping.hold({ ...hold, items: hold.items.slice().reverse() })
      ).rejects.toThrow("the process stopped");
      const again = await requests.hold({
        ...hold,
        items: hold.items.slice().reverse(),
      });
      expect(again.runId).not.toBeNull();
      expect((await dataRuns.get(again.runId as string))?.state).toBe(
        "waiting_for_approval"
      );
      // And its person gets the Inbox item the stop kept from them, once
      // however often it is asked again.
      expect(await waitingItems(again.id)).toEqual([{ userId: "ada" }]);
      await requests.hold({ ...hold, items: hold.items.slice().reverse() });
      expect(await waitingItems(again.id)).toEqual([{ userId: "ada" }]);
    });

    it("ends a long plan's request when its background run is cancelled, keeping what ran", async () => {
      await signIn("ada", "ada-cancelled");
      const waiting = await approvedLongPlan("ada-cancelled");
      // Undecided: made again, so it waits.
      await signIn("ada", "ada-cancelled-2");
      const posts = await Promise.all(
        Array.from({ length: INLINE_PLAN_ITEMS + 1 }, (_, n) =>
          post(`Cancelled waiting ${n}`)
        )
      );
      const undecided = await requests.hold({
        caller: {
          kind: "cli-sign-in",
          credentialId: ids["ada-cancelled-2"],
          familyId: ids["ada-cancelled-2"],
          personId: "ada",
          agentName: null,
          machine: null,
        },
        door: "site",
        environment: "production",
        items: await Promise.all(posts.map(postId => itemFor(postId))),
      });
      await dataRuns.cancel(undecided.runId as string);
      const ended = await requests.get(undecided.id);
      expect(ended?.state).toBe("failed");
      expect(ended?.errorCode).toBe("APPROVAL_RUN_CANCELLED");
      expect(ended?.inputsClearedAt).not.toBeNull();
      expect(await waitingItems(undecided.id)).toEqual([]);

      // Running, one item done: cancelled, it ends with that item's result.
      expect((await runApproved(deps, waiting.id))?.state).toBe("running");
      await stepAt(waiting.runId, waiting.id, 0);
      await dataRuns.cancel(waiting.runId);
      const stopped = await requests.get(waiting.id);
      expect(stopped?.state).toBe("failed");
      expect(stopped?.errorCode).toBe("APPROVAL_RUN_CANCELLED");
      expect(stopped?.result).toHaveLength(1);
      expect(star.run).toHaveBeenCalledTimes(1);
    });

    it("checks the caller's standing after taking the request up, so a pass revoked up to then runs nothing", async () => {
      await signIn("ada", "ada-late");
      const postId = await post("Revoked at the claim");
      const id = await held(postId, tokens["ada-late-pass"]);
      await approve(id);
      // The pass is revoked as the runner takes the request up.
      const claiming = new Proxy(requests, {
        get(target, name) {
          if (name === "claim") {
            return async (claimed: string) => {
              const took = await target.claim(claimed);
              await credentials.revoke(
                { credentialId: ids["ada-late-pass"], userId: "ada" },
                "revoked"
              );
              return took;
            };
          }
          const value = Reflect.get(target, name) as unknown;
          return typeof value === "function" ? value.bind(target) : value;
        },
      });

      const ended = await runApproved({ ...deps, requests: claiming }, id);

      expect(ended?.state).toBe("failed");
      expect(ended?.errorCode).toBe("APPROVAL_CALLER_REVOKED");
      expect(star.run).not.toHaveBeenCalled();
      expect(await stateOf(postId)).toBe("draft");
    });

    it("asks the approved run without an input where the call sent none, so the operation's default applies", async () => {
      const postId = await post(DEFAULT_TITLE);
      const answer = await serve({ operation: starTitled.id }, tokens.ada);
      expect(answer.status).toBe(202);
      const id = (answer.body.approval as { id: string }).id;
      expect("input" in ((await requests.get(id))?.items[0] ?? {})).toBe(false);
      await approve(id);

      const ran = await runApproved(deps, id);

      expect(ran).toMatchObject({ state: "ran", errorCode: null });
      expect(starTitled.run).toHaveBeenCalledTimes(1);
      expect(vi.mocked(starTitled.run).mock.calls[0]?.[1]).toEqual({
        title: DEFAULT_TITLE,
      });
      expect(await stateOf(postId)).toBe("starred");

      // A call that sends `null` is held, and asked again, with `null`.
      const sentNull = await serve(
        { operation: starTitled.id, input: null },
        tokens.ada
      );
      expect(sentNull.status).toBe(202);
      const nullId = (sentNull.body.approval as { id: string }).id;
      expect((await requests.get(nullId))?.items[0]?.input).toBeNull();
      await approve(nullId);
      expect((await runApproved(deps, nullId))?.state).toBe("ran");
      expect(vi.mocked(starTitled.run).mock.calls[1]?.[1]).toBeNull();
    });

    it("ends a request whose caller's standing cannot be read once it is taken up, rather than leaving it running", async () => {
      const postId = await post("Standing unreadable");
      const id = await held(postId, tokens["ada-pass"]);
      await approve(id);
      const unreadable = new Proxy(deps.credentials, {
        get: () => () =>
          Promise.reject(new Error("the credential store is down")),
      });

      const ended = await runApproved({ ...deps, credentials: unreadable }, id);

      expect(ended).toMatchObject({
        state: "failed",
        errorCode: "INTERNAL_ERROR",
        result: [],
      });
      expect(ended?.inputsClearedAt).not.toBeNull();
      expect(star.run).not.toHaveBeenCalled();
      expect(await stateOf(postId)).toBe("draft");
      expect((await runApproved(deps, id))?.state).toBe("failed");
    });

    it("ends a long plan's request when a check before its next item cannot be made, keeping what ran", async () => {
      await signIn("ada", "ada-unlisted");
      const { id, runId } = await approvedLongPlan("ada-unlisted");
      expect((await runApproved(deps, id))?.state).toBe("running");
      await stepAt(runId, id, 0);

      await stepAt(runId, id, 1, {
        ...deps,
        operations: () =>
          Promise.reject(new Error("the operation list could not be built")),
      });

      const ended = await requests.get(id);
      expect(ended).toMatchObject({
        state: "failed",
        errorCode: "INTERNAL_ERROR",
      });
      expect(ended?.result).toHaveLength(1);
      expect(ended?.inputsClearedAt).not.toBeNull();
      expect(star.run).toHaveBeenCalledTimes(1);
    });

    it("settles a short plan's request whose runner stopped after taking it up, once its lease is over, and runs nothing again", async () => {
      const postId = await post("Runner stopped at the claim");
      const id = await held(postId, tokens.ada);
      await approve(id);
      // The runner takes the request up and the process ends there.
      expect(await requests.claim(id)).toBe(true);

      // A runner coming back within the lease leaves it as it is: it runs
      // nothing, and settles nothing yet.
      clock += INLINE_RUN_LEASE_MS - 1;
      expect((await runApproved(deps, id))?.state).toBe("running");
      expect(star.run).not.toHaveBeenCalled();

      clock += 1;
      const settled = await requests.get(id);
      expect(settled).toMatchObject({
        state: "failed",
        errorCode: "APPROVAL_RUN_INTERRUPTED",
        result: [],
      });
      expect(settled?.inputsClearedAt).not.toBeNull();
      expect((await runApproved(deps, id))?.state).toBe("failed");
      expect(star.run).not.toHaveBeenCalled();
      expect(await stateOf(postId)).toBe("draft");
    });

    it("keeps what a short plan's run saved when its last write fails, and settles it ran without running it again", async () => {
      const postId = await post("Last write failed");
      const id = await held(postId, tokens.ada);
      await approve(id);
      const failingFinish = new Proxy(requests, {
        get(target, name) {
          if (name === "finish") {
            return () => Promise.reject(new Error("the last write failed"));
          }
          const value = Reflect.get(target, name) as unknown;
          return typeof value === "function" ? value.bind(target) : value;
        },
      });

      await expect(
        runApproved({ ...deps, requests: failingFinish }, id)
      ).rejects.toThrow("the last write failed");
      // Asked to run again within the lease, it runs the started operation
      // no second time.
      expect((await runApproved(deps, id))?.state).toBe("running");
      expect(star.run).toHaveBeenCalledTimes(1);

      // Past the lease from the run's last save, which each save moves on by
      // at least a millisecond even while the clock stands still.
      clock += INLINE_RUN_LEASE_MS + 1000;
      const settled = await requests.get(id);
      expect(settled).toMatchObject({
        state: "ran",
        errorCode: null,
        result: [{ operation: star.id, status: "done" }],
      });
      expect(settled?.inputsClearedAt).not.toBeNull();
      expect(await runApproved(deps, id)).toMatchObject({ state: "ran" });
      expect(star.run).toHaveBeenCalledTimes(1);
      expect(await stateOf(postId)).toBe("starred");
    });

    it("refuses to resume a long plan's run while its request waits, so the run goes on only once approved", async () => {
      await signIn("ada", "ada-early-resume");
      const posts = await Promise.all(
        Array.from({ length: INLINE_PLAN_ITEMS + 1 }, (_, n) =>
          post(`Early resume ${n}`)
        )
      );
      const request = await requests.hold({
        caller: {
          kind: "cli-sign-in",
          credentialId: ids["ada-early-resume"],
          familyId: ids["ada-early-resume"],
          personId: "ada",
          agentName: null,
          machine: null,
        },
        door: "site",
        environment: "production",
        items: await Promise.all(posts.map(postId => itemFor(postId))),
      });
      const runId = request.runId as string;

      // The jobs commands' resume, as a person who steers every run asks it.
      await expect(resumeRun(dataRuns, runId, "site")).rejects.toMatchObject({
        code: "CONFLICT",
      });
      expect((await dataRuns.get(runId))?.state).toBe("waiting_for_approval");

      await approve(request.id);
      await expect(resumeRun(dataRuns, runId, "site")).rejects.toMatchObject({
        code: "CONFLICT",
      });
      expect((await runApproved(deps, request.id))?.state).toBe("running");
      expect((await dataRuns.get(runId))?.state).toBe("queued");
      expect(star.run).not.toHaveBeenCalled();
    });

    it("leaves no Inbox item for a request decided while it was asked for again", async () => {
      const postId = await post("Decided while asked again");
      const asking = {
        caller: {
          kind: "cli-sign-in" as const,
          credentialId: ids.ada,
          familyId: ids.ada,
          personId: "ada",
          agentName: null,
          machine: null,
        },
        door: "site" as const,
        environment: "production" as const,
        items: [await itemFor(postId)],
      };
      const first = await requests.hold(asking);
      expect(await waitingItems(first.id)).toEqual([{ userId: "ada" }]);
      // Asked again: the request is read as waiting, and the person approves
      // it before its item is recorded again.
      const racing = new ApprovalRequests({
        db: t.adapter,
        notices: () => {
          const real = t.getService("noticesService");
          return new Proxy(real, {
            get(target, name) {
              if (name === "record") {
                return async (...args: Parameters<typeof real.record>) => {
                  await approve(first.id);
                  return target.record(...args);
                };
              }
              const value = Reflect.get(target, name) as unknown;
              return typeof value === "function" ? value.bind(target) : value;
            },
          });
        },
        credentials: cliCredentialStore(t.adapter),
        longRuns: () => approvalLongRuns(() => dataRuns),
        now: () => clock,
      });

      const again = await racing.hold(asking);

      expect(again.id).toBe(first.id);
      expect(again.state).toBe("approved");
      expect(await waitingItems(first.id)).toEqual([]);
    });
  });
}
