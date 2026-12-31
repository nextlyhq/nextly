/**
 * The approval page's routes on every configured dialect: a person reads a
 * request held for them and approves or refuses it with their session, over
 * a real collection, real CLI credentials, real sessions, the site's Inbox,
 * its Activity log and its data runs.
 *
 * - Approved, a short plan runs once while the decision is answered, and the
 *   answer carries how it ended; the Inbox item goes; where, on what device
 *   and roughly from where it was decided is recorded. A second decision is
 *   409 and runs nothing more. Refused, nothing runs and the inputs are
 *   cleared. Past its hour, a decision is 409 while a read answers its
 *   settled view.
 * - Another person reads only that the request isn't theirs, and their
 *   decision is not found.
 * - Through the site's own route handler, an API key, an agent pass, a
 *   command-line sign-in, no cookie and another site's page are each refused
 *   and the request still waits; the command door's path decides nothing.
 * - An approval is refused 403 once the person no longer holds an item's
 *   permission, or while AI access is Off, and the request still waits; a
 *   refusal still goes through in both.
 * - A body with more than `approve` is refused.
 * - A long plan is let go to its data run before the answer says running.
 * - The run's Activity row names the approval and the credential the
 *   request was made with.
 *
 * What separates a correct route from a plausible broken one: a decision
 * judged by a read before a write (the second approval would run again), a
 * route that accepts a bearer (the agent pass would decide its own request),
 * a permission asked only of the run (the 403 would be a 200 that failed),
 * an AI access check applied to refusals too (the refusal while Off would be
 * refused), a long plan answered before its run is let go (its data run would
 * still wait), and a run attributed to no approval.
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
import { buildClaims } from "../../auth/jwt/claims";
import { signAccessToken } from "../../auth/jwt/sign";
import { requireApiKeyAuth } from "../../auth/middleware";
import {
  account,
  makeSuperAdmin,
  minute,
} from "../../cli/__tests__/helpers/local-people";
import {
  giveRole,
  role,
} from "../../domains/workflows/__tests__/helpers/step-harness";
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
import { effectiveAIAccessLevel } from "../../domains/command-door/ai-access-setting";
import { heldRunEffects } from "../../domains/data/held-effects/end-held-run";
import { DataRuns } from "../../domains/data/runs/data-runs";
import { RunKindRegistry } from "../../domains/data/runs/run-kinds";
import { memoryChangeLimit } from "../../domains/agent-access/limits/__tests__/helpers/memory-change-limit";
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
import { OPERATION_RUN_ACTIVITY_COLLECTION } from "../../operations/run/activity";
import { rateLimitClient } from "../../plugins/routes/route-options";
import {
  createTestNextly,
  getConfiguredTestDialects,
  type TestNextly,
} from "../../plugins/test-nextly";
import { createDynamicHandlers } from "../../routeHandler";
import { NOTICES_TABLE } from "../../schemas/notices/table-name";
import { consoleLogger } from "../../shared/types";
import { sanitizeConfig } from "../../shared/types/config";
import { approvedRunDepsOn } from "../approvals/live";
import { createApprovalPageHandlers } from "../approvals/page-routes";
import { createCommandDoor } from "../command-door/route";
import {
  personHolds,
  personMayPerform,
  siteActorFor,
} from "../command-door/site-actor";
import { commandDoorSiteReads } from "../command-door/site-state";
import { requireRouteAuthentication } from "../route-auth";

const SITE = "http://localhost";
const SECRET = process.env.NEXTLY_SECRET ?? "";
const HOUR = 60 * 60 * 1000;

const IPHONE =
  "Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Mobile/15E148 Safari/604.1";
const MAC =
  "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36";

interface Answer {
  status: number;
  body: Record<string, unknown>;
  cache: string | null;
}

async function answerOf(response: Response): Promise<Answer> {
  return {
    status: response.status,
    body: (await response.json()) as Record<string, unknown>,
    cache: response.headers.get("cache-control"),
  };
}

function codeOf(answer: Answer): string | undefined {
  return (answer.body.error as { code?: string } | undefined)?.code;
}

/** The Direct API the run path hands an operation's code. */
function nextlyOf(context: OperationContext) {
  if (context.site === null) throw new Error("no site handle");
  return context.site.nextly;
}

/** A critical star of one post, bound to the post's version by its plan. */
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
  describe(`the approval page's decision — ${dialect}`, () => {
    let t: TestNextly;
    let meta: MetaService;
    let credentials: CliCredentialService;
    let requests: ApprovalRequests;
    let deps: ApprovedRunDeps;
    let dataRuns: DataRuns;
    let clock = Date.now();
    let door: (req: Request, params: readonly string[]) => Promise<Response>;
    let page: ReturnType<typeof createApprovalPageHandlers>;
    const tokens: Record<string, string> = {};
    const ids: Record<string, string> = {};
    const sessions: Record<string, string> = {};

    async function storeLevel(level: AIAccessLevel): Promise<void> {
      await meta.upsert(AI_ACCESS_META_KEY, {
        changeId: `test-${level}-${Math.random()}`,
        level,
        changedAt: new Date().toISOString(),
        changedBy: null,
        via: "settings",
      });
    }

    async function sessionOf(userId: string): Promise<string> {
      const token = await signAccessToken(
        buildClaims({
          userId,
          email: `${userId}@example.test`,
          name: userId,
          image: null,
          roleIds: [],
          sessionEpoch: 0,
        }),
        SECRET
      );
      return `nextly_session=${token}`;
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
    async function signIn(who: string, as: string): Promise<void> {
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
    }

    /** Hold a star of `postId` through the command door as `token`: the request's id. */
    async function held(postId: string, token: string): Promise<string> {
      const response = await door(
        new Request(`${SITE}/api/command`, {
          method: "POST",
          headers: {
            authorization: `Bearer ${token}`,
            "content-type": "application/json",
            "nextly-protocol-version": "1",
          },
          body: JSON.stringify({ operation: star.id, input: { id: postId } }),
        }),
        ["command"]
      );
      const answer = await answerOf(response);
      expect(answer.status).toBe(202);
      return (answer.body.approval as { id: string }).id;
    }

    /** A dry run's plan through the door: the item a request made by hand holds. */
    async function itemFor(postId: string): Promise<ApprovalItem> {
      const response = await door(
        new Request(`${SITE}/api/command`, {
          method: "POST",
          headers: {
            authorization: `Bearer ${tokens.ada}`,
            "content-type": "application/json",
            "nextly-protocol-version": "1",
          },
          body: JSON.stringify({
            operation: star.id,
            input: { id: postId },
            dryRun: true,
          }),
        }),
        ["command"]
      );
      const planned = await answerOf(response);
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

    /** A request made by hand for `who`'s sign-in, holding `items`. */
    function holdFor(who: string, personId: string, items: ApprovalItem[]) {
      return requests.hold({
        caller: {
          kind: "cli-sign-in",
          credentialId: ids[who],
          familyId: ids[who],
          personId,
          agentName: null,
          machine: "Ada's laptop",
        },
        door: "site",
        environment: "production",
        items,
      });
    }

    /** The page's read of `id`, as `who`'s session. */
    async function read(id: string, who: string): Promise<Answer> {
      return answerOf(
        await page.readApproval(
          new Request(`${SITE}/api/approvals/${id}`, {
            headers: { cookie: sessions[who] },
          }),
          id
        )
      );
    }

    /** The page's decision on `id`, as `who`'s session from the site's own page. */
    async function decide(
      id: string,
      who: string,
      body: unknown,
      headers: Record<string, string> = {}
    ): Promise<Answer> {
      return answerOf(
        await page.decideApproval(
          new Request(`${SITE}/api/approvals/${id}/decision`, {
            method: "POST",
            headers: {
              cookie: sessions[who],
              origin: SITE,
              "content-type": "application/json",
              "user-agent": MAC,
              ...headers,
            },
            body: JSON.stringify(body),
          }),
          id
        )
      );
    }

    beforeAll(async () => {
      recordAILock({ environment: {} });
      t = await createTestNextly({ dialect, collections: FIXTURE_COLLECTIONS });
      meta = new MetaService(t.adapter, consoleLogger);
      await account(t, "ada", "Ada", minute(1));
      await makeSuperAdmin(t, "ada");
      await account(t, "ed", "Ed", minute(2));
      await makeSuperAdmin(t, "ed");
      await account(t, "cy", "Cy", minute(3));
      credentials = createCliCredentialService({
        store: cliCredentialStore(t.adapter),
        secret: SECRET,
      });
      await signIn("ada", "ada");
      await signIn("ed", "ed");
      for (const who of ["ada", "ed", "cy"])
        sessions[who] = await sessionOf(who);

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
          siteState: { environment: () => Promise.resolve("production") },
          runs: () => dataRuns,
        }),
        requests,
        longRuns: () => approvalLongRuns(() => dataRuns),
        now: () => clock,
      };
      kinds.register(approvalRunKind(() => Promise.resolve(deps)));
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
            environment: () => Promise.resolve("production"),
          },
          runs: () => dataRuns,
          approvals: () => requests,
        })
      );
      page = createApprovalPageHandlers({
        authenticate: requireRouteAuthentication,
        load: () =>
          Promise.resolve({
            runs: () => Promise.resolve(deps),
            holds: personHolds,
            mayPerform: personMayPerform,
            aiAccess: () => effectiveAIAccessLevel(meta),
            // Behind Cloudflare, so its location headers name the place.
            placeSources: { vercel: false, cloudflare: true },
          }),
      });
    }, 180_000);

    afterAll(async () => {
      await t?.destroy();
      forgetAILock();
    });

    beforeEach(async () => {
      recordAILock({ environment: {} });
      vi.clearAllMocks();
      clock = Date.now();
      await storeLevel("full");
    });

    afterEach(() => {
      forgetAILock();
    });

    it("approves a short plan and runs it once while answering, recording where it was decided; a second decision is 409 and runs nothing more", async () => {
      const postId = await post("Approved on a phone");
      const id = await held(postId, tokens["ada-pass"]);
      expect(await waitingItems(id)).toHaveLength(1);

      const approved = await decide(
        id,
        "ada",
        { approve: true },
        {
          // The client hint names a phone though the user agent is a desktop's.
          "sec-ch-ua-mobile": "?1",
          "cf-ipcountry": "GB",
          "cf-ipcity": "London",
        }
      );

      expect(approved.status).toBe(200);
      expect(approved.cache).toContain("no-store");
      expect(approved.body).toMatchObject({
        message: "Approved. It ran.",
        item: {
          view: "own",
          id,
          state: "ran",
          running: false,
          for: "ada",
          agent: "Build agent",
          decidedVia: "phone",
          decidedDevice: MAC,
          result: [
            {
              operation: star.id,
              status: "done",
              result: { state: "starred" },
            },
          ],
        },
      });
      expect(star.run).toHaveBeenCalledTimes(1);
      expect(await stateOf(postId)).toBe("starred");
      expect(await waitingItems(id)).toEqual([]);
      const stored = await requests.get(id);
      expect(stored).toMatchObject({
        state: "ran",
        decidedBy: "ada",
        decidedVia: "phone",
        decidedDevice: MAC,
        decidedPlace: "London, GB",
        passAtApproval: "standing",
      });

      for (const approve of [true, false]) {
        const again = await decide(id, "ada", { approve });
        expect(again.status, String(approve)).toBe(409);
        expect(codeOf(again)).toBe("CONFLICT");
        expect(again.cache).toContain("no-store");
      }
      expect(star.run).toHaveBeenCalledTimes(1);

      // Read once settled: its view, never a conflict.
      const settled = await read(id, "ada");
      expect(settled.status).toBe(200);
      expect(settled.cache).toContain("no-store");
      expect(settled.body).toMatchObject({ view: "own", id, state: "ran" });
    });

    it("refuses a request: nothing runs, its inputs are cleared, and approving it after is 409", async () => {
      const postId = await post("Refused on a phone");
      const id = await held(postId, tokens["ada-pass"]);

      const refused = await decide(
        id,
        "ada",
        { approve: false },
        // No client hint: the user agent's Mobi token names the phone.
        { "user-agent": IPHONE }
      );

      expect(refused.status).toBe(200);
      expect(refused.body).toMatchObject({
        message: "Refused. Nothing was changed.",
        item: { id, state: "refused", decidedVia: "phone", result: null },
      });
      const stored = await requests.get(id);
      expect(stored?.items[0]).toMatchObject({ input: null, steps: null });
      expect(stored?.inputsClearedAt).not.toBeNull();
      expect(stored?.decidedVia).toBe("phone");
      expect(stored?.decidedDevice).toBe(IPHONE);
      expect(await waitingItems(id)).toEqual([]);

      expect((await decide(id, "ada", { approve: true })).status).toBe(409);
      expect(star.run).not.toHaveBeenCalled();
      expect(await stateOf(postId)).toBe("draft");
    });

    it("answers a decision past the request's hour with 409, and its read with the expired view", async () => {
      const postId = await post("Expired");
      const id = await held(postId, tokens["ada-pass"]);
      clock += HOUR;

      const late = await decide(id, "ada", { approve: true });
      expect(late.status).toBe(409);
      expect(codeOf(late)).toBe("CONFLICT");
      const shown = await read(id, "ada");
      expect(shown.status).toBe(200);
      expect(shown.body).toMatchObject({ view: "own", id, state: "expired" });
      expect(star.run).not.toHaveBeenCalled();
    });

    it("tells another person only that the request isn't theirs, and answers their decision not found", async () => {
      const postId = await post("Not Ed's");
      const id = await held(postId, tokens["ada-pass"]);

      const shown = await read(id, "ed");
      expect(shown.status).toBe(200);
      expect(shown.cache).toContain("no-store");
      expect(shown.body).toEqual({ view: "not-you", signedInAs: "ed" });
      for (const approve of [true, false]) {
        const decided = await decide(id, "ed", { approve });
        expect(decided.status, String(approve)).toBe(404);
      }
      // Whose request it is comes before what an approval needs: with AI
      // access Off, another person is still told only that it isn't found.
      await storeLevel("off");
      expect((await decide(id, "ed", { approve: true })).status).toBe(404);
      expect(
        (await read("0b6f3c1e-0000-4000-8000-000000000000", "ada")).status
      ).toBe(404);
      expect((await requests.get(id))?.state).toBe("waiting");
      expect(star.run).not.toHaveBeenCalled();
    });

    it("refuses every way in but the person's own session from the site's own page, through the site's route handler, and the request still waits", async () => {
      const postId = await post("Every other way in");
      const id = await held(postId, tokens["ada-pass"]);
      const apiKeys = t.getService("apiKeyService") as unknown as {
        createApiKey: (
          userId: string,
          input: { name: string; tokenType: string; expiresIn: string }
        ) => Promise<{ key: string }>;
      };
      const { key } = await apiKeys.createApiKey("ada", {
        name: "full key",
        tokenType: "full-access",
        expiresIn: "unlimited",
      });
      const handlers = createDynamicHandlers({
        config: sanitizeConfig({ collections: FIXTURE_COLLECTIONS }),
      });
      const route = (params: string[]) => ({
        params: Promise.resolve({ params }),
      });
      const decisionPath = ["approvals", id, "decision"];
      const post_ = (params: string[], headers: Record<string, string>) =>
        handlers
          .POST(
            new Request(`${SITE}/api/${params.join("/")}`, {
              method: "POST",
              headers: {
                "content-type": "application/json",
                "user-agent": MAC,
                ...headers,
              },
              body: JSON.stringify({ approve: true }),
            }),
            route(params)
          )
          .then(answerOf);

      // Each bearer is told only a person decides, never that its token is unknown.
      for (const [name, token] of [
        ["API key", key],
        ["agent pass", tokens["ada-pass"]],
        ["command-line sign-in", tokens.ada],
      ] as const) {
        const answer = await post_(decisionPath, {
          authorization: `Bearer ${token}`,
          origin: SITE,
        });
        expect(answer.status, name).toBe(403);
        expect(codeOf(answer), name).toBe("FORBIDDEN");
        expect((answer.body.error as { message: string }).message, name).toBe(
          "Only a signed-in person can decide an approval request."
        );
        expect(answer.cache, name).toContain("no-store");
      }
      expect((await post_(decisionPath, { origin: SITE })).status).toBe(401);
      const crossSite = await post_(decisionPath, {
        cookie: sessions.ada,
        origin: "https://elsewhere.example",
      });
      expect(crossSite.status).toBe(403);
      expect(codeOf(crossSite)).toBe("CSRF_FAILED");
      // The command door's path under the same id is never the page's decision.
      const doorPath = await post_(["command", "approvals", id, "decision"], {
        cookie: sessions.ada,
        origin: SITE,
      });
      expect(doorPath.status).not.toBe(200);

      expect((await requests.get(id))?.state).toBe("waiting");
      expect(await waitingItems(id)).toHaveLength(1);
      expect(star.run).not.toHaveBeenCalled();

      // The person's own session reads it through the same handler.
      const shown = await handlers
        .GET(
          new Request(`${SITE}/api/approvals/${id}`, {
            headers: { cookie: sessions.ada },
          }),
          route(["approvals", id])
        )
        .then(answerOf);
      expect(shown.status).toBe(200);
      expect(shown.cache).toContain("no-store");
      expect(shown.body).toMatchObject({ view: "own", id, state: "waiting" });
    });

    it("refuses an approval once the person no longer holds an item's permission, and still takes their refusal", async () => {
      const editor = await role(t, "approval-editor", [
        ["read", FIXTURE_POSTS],
        ["update", FIXTURE_POSTS],
      ]);
      await giveRole(t, "cy", editor);
      await signIn("cy", "cy");
      const postId = await post("Cy's post");
      const first = await holdFor("cy", "cy", [await itemFor(postId)]);
      const second = await holdFor("cy", "cy", [
        await itemFor(await post("Cy's other post")),
      ]);
      // Cy's role is taken away.
      await t.adapter.delete("user_roles", {
        and: [{ column: "userId", op: "=", value: "cy" }],
      });

      const refused = await decide(first.id, "cy", { approve: true });
      expect(refused.status).toBe(403);
      // Its own words, which the page shows, and why, which the page reads.
      expect(refused.body.error).toMatchObject({
        code: "FORBIDDEN",
        message:
          "You no longer have permission for what this request asks, so it can't be approved. You can still refuse it.",
        data: { approvalBlocked: "permission" },
      });
      expect((await requests.get(first.id))?.state).toBe("waiting");
      expect(star.run).not.toHaveBeenCalled();
      expect(await stateOf(postId)).toBe("draft");

      const declined = await decide(second.id, "cy", { approve: false });
      expect(declined.status).toBe(200);
      expect((await requests.get(second.id))?.state).toBe("refused");
    });

    it("refuses an approval while AI access is Off, and still takes a refusal", async () => {
      const postId = await post("Off since");
      const first = await held(postId, tokens["ada-pass"]);
      const second = await held(
        await post("Off since, too"),
        tokens["ada-pass"]
      );
      await storeLevel("off");

      const refused = await decide(first, "ada", { approve: true });
      expect(refused.status).toBe(403);
      expect(refused.body.error).toMatchObject({
        code: "RUN_REFUSED_AI_ACCESS_OFF",
        message:
          "This request can't be approved while AI access is Off, so nothing was changed. You can still refuse it.",
        data: { approvalBlocked: "ai-access-off" },
      });
      expect((await requests.get(first))?.state).toBe("waiting");
      expect(star.run).not.toHaveBeenCalled();

      const declined = await decide(second, "ada", { approve: false });
      expect(declined.status).toBe(200);
      expect((await requests.get(second))?.state).toBe("refused");
    });

    it("refuses an approval while AI is turned off where the site is deployed, saying so apart from Off, and still takes a refusal", async () => {
      const first = await held(await post("Locked since"), tokens["ada-pass"]);
      const second = await held(
        await post("Locked since, too"),
        tokens["ada-pass"]
      );
      // The configuration's `ai: "off"`, as the deploy sets it.
      recordAILock({ environment: {}, configuration: true });

      const refused = await decide(first, "ada", { approve: true });
      expect(refused.status).toBe(403);
      expect(refused.body.error).toMatchObject({
        code: "RUN_REFUSED_AI_ACCESS_OFF",
        message:
          "This request can't be approved while AI is turned off where the site is deployed, so nothing was changed. You can still refuse it.",
        data: { approvalBlocked: "ai-access-locked" },
      });
      expect((await requests.get(first))?.state).toBe("waiting");
      expect(star.run).not.toHaveBeenCalled();

      const declined = await decide(second, "ada", { approve: false });
      expect(declined.status).toBe(200);
      expect((await requests.get(second))?.state).toBe("refused");
    });

    /**
     * Another runner takes request `id` up and runs it just as this one's
     * run reads it, so this run finds nothing to answer with: the first read
     * of `id` after a decision runs it elsewhere and answers null. Returns
     * the call that puts the reads back.
     */
    function anotherRunnerTakesItUp(id: string): () => void {
      const get = requests.get.bind(requests);
      const decideOnce = requests.decide.bind(requests);
      let armed = false;
      const decided = vi
        .spyOn(requests, "decide")
        .mockImplementation(async (asked, decision) => {
          const answer = await decideOnce(asked, decision);
          armed = true;
          return answer;
        });
      const read = vi.spyOn(requests, "get").mockImplementation(async asked => {
        if (armed && asked === id) {
          armed = false;
          await runApproved(deps, id);
          return null;
        }
        return get(asked);
      });
      return () => {
        decided.mockRestore();
        read.mockRestore();
      };
    }

    it("answers an approval as the request now stands when its run found nothing to take up, not as the decision left it", async () => {
      const postId = await post("Run elsewhere");
      const id = await held(postId, tokens["ada-pass"]);
      const restore = anotherRunnerTakesItUp(id);

      const approved = await decide(id, "ada", { approve: true });
      restore();

      expect(approved.status).toBe(200);
      expect(approved.body).toMatchObject({
        message: "Approved. It ran.",
        item: { id, state: "ran", running: false },
      });
      expect(star.run).toHaveBeenCalledTimes(1);
      expect(await stateOf(postId)).toBe("starred");
    });

    it("answers an approval taken up again as the request now stands when its run found nothing to take up", async () => {
      const postId = await post("Left behind, then run elsewhere");
      const id = await held(postId, tokens["ada-pass"]);
      // The decision is recorded, and the process ends before its run.
      await requests.decide(id, { approve: true, by: "ada", via: "browser" });
      const restore = anotherRunnerTakesItUp(id);

      const again = await decide(id, "ada", { approve: true });
      restore();

      expect(again.status).toBe(200);
      expect(again.body).toMatchObject({
        message: "Approved. It ran.",
        item: { id, state: "ran" },
      });
      expect(star.run).toHaveBeenCalledTimes(1);
    });

    it("tells the page when a withdrawn request was taken back, and no time for one still waiting", async () => {
      const waiting = await holdFor("ada", "ada", [
        await itemFor(await post("Still waiting")),
      ]);
      expect((await read(waiting.id, "ada")).body).toMatchObject({
        state: "waiting",
        withdrawnAt: null,
      });

      const taken = await holdFor("ada", "ada", [
        await itemFor(await post("Taken back")),
      ]);
      clock += 5 * 60 * 1000;
      await requests.withdraw(taken.id, { familyId: ids.ada });
      expect((await read(taken.id, "ada")).body).toMatchObject({
        state: "withdrawn",
        withdrawnAt: new Date(clock).toISOString(),
      });
    });

    it("refuses a decision body holding anything but approve, and decides nothing", async () => {
      const id = await held(await post("Strict body"), tokens["ada-pass"]);
      for (const body of [
        { approve: true, by: "ed" },
        { approve: "yes" },
        {},
      ]) {
        const answer = await decide(id, "ada", body);
        expect(answer.status, JSON.stringify(body)).toBe(400);
        expect(codeOf(answer)).toBe("VALIDATION_ERROR");
      }
      expect((await requests.get(id))?.state).toBe("waiting");
      expect(star.run).not.toHaveBeenCalled();
    });

    it("lets a long plan go to its data run before answering it running, and keeps the device to 200 characters", async () => {
      await signIn("ada", "ada-long");
      const posts = await Promise.all(
        Array.from({ length: INLINE_PLAN_ITEMS + 1 }, (_, n) =>
          post(`Long ${n}`)
        )
      );
      const request = await holdFor(
        "ada-long",
        "ada",
        await Promise.all(posts.map(postId => itemFor(postId)))
      );
      const runId = request.runId as string;
      expect((await dataRuns.get(runId))?.state).toBe("waiting_for_approval");
      // A tab, and longer than a device is kept.
      const agent = `Browser\t${"x".repeat(300)}`;

      const approved = await decide(
        request.id,
        "ada",
        { approve: true },
        { "user-agent": agent }
      );

      expect(approved.status).toBe(202);
      expect(approved.body).toMatchObject({
        message: "Approved. It is running.",
        item: {
          id: request.id,
          state: "approved",
          running: true,
          machine: "Ada's laptop",
          environment: "production",
          decidedVia: "browser",
        },
      });
      expect((await dataRuns.get(runId))?.state).toBe("queued");
      expect(star.run).not.toHaveBeenCalled();
      const device = (await requests.get(request.id))?.decidedDevice ?? "";
      expect(Array.from(device)).toHaveLength(200);
      expect(device.startsWith("Browser x")).toBe(true);
    });

    it("takes up a long plan's run a failed release left behind when the person approves again, with no second decision", async () => {
      await signIn("ada", "ada-stuck");
      const posts = await Promise.all(
        Array.from({ length: INLINE_PLAN_ITEMS + 1 }, (_, n) =>
          post(`Stuck ${n}`)
        )
      );
      const request = await holdFor(
        "ada-stuck",
        "ada",
        await Promise.all(posts.map(postId => itemFor(postId)))
      );
      const runId = request.runId as string;
      // The data run's release fails once, after the request was taken up.
      const resume = vi
        .spyOn(dataRuns, "resume")
        .mockRejectedValueOnce(new Error("connection reset"));

      const failed = await decide(request.id, "ada", { approve: true });
      expect(failed.status).toBe(500);
      const left = await requests.get(request.id);
      expect(left?.state).toBe("running");
      expect((await dataRuns.get(runId))?.state).toBe("waiting_for_approval");

      const again = await decide(request.id, "ada", { approve: true });
      expect(again.status).toBe(202);
      expect(again.body).toMatchObject({
        item: { id: request.id, running: true },
      });
      expect((await dataRuns.get(runId))?.state).toBe("queued");
      // The decision is the first one, kept as it was.
      expect(await requests.get(request.id)).toMatchObject({
        decidedBy: "ada",
        decidedAt: left?.decidedAt,
      });
      // Taken up once more, it is let go no second time, and a refusal now is a conflict.
      expect((await decide(request.id, "ada", { approve: true })).status).toBe(
        202
      );
      expect(resume).toHaveBeenCalledTimes(2);
      expect((await decide(request.id, "ada", { approve: false })).status).toBe(
        409
      );
      resume.mockRestore();
    });

    it("runs an approved request the process never took up when the person approves again, once", async () => {
      const postId = await post("Approved, then the process ended");
      const id = await held(postId, tokens["ada-pass"]);
      // The decision is recorded, and the process ends before its run.
      const decided = await requests.decide(id, {
        approve: true,
        by: "ada",
        via: "browser",
      });
      expect(decided.decided).toBe(true);
      expect(star.run).not.toHaveBeenCalled();

      const again = await decide(id, "ada", { approve: true });
      expect(again.status).toBe(200);
      expect(again.body).toMatchObject({ item: { id, state: "ran" } });
      expect(star.run).toHaveBeenCalledTimes(1);
      expect((await requests.get(id))?.decidedVia).toBe("browser");
      expect((await decide(id, "ada", { approve: true })).status).toBe(409);
      expect(star.run).toHaveBeenCalledTimes(1);
    });

    it("names the approval on the run's Activity row, with the credential the request was made with", async () => {
      const id = await held(await post("Attributed"), tokens["ada-pass"]);
      expect(
        (
          await decide(
            id,
            "ada",
            { approve: true },
            { "sec-ch-ua-mobile": "?1" }
          )
        ).status
      ).toBe(200);

      const rows = (
        await t.adapter.select<{
          collection: string;
          action: string;
          credentialId: string | null;
          agentSessionId: string | null;
          approvalRequestId: string | null;
          approvedByUserId: string | null;
          approvedVia: string | null;
          approvalDecision: string | null;
        }>("activity_log")
      ).filter(
        row =>
          row.collection === OPERATION_RUN_ACTIVITY_COLLECTION &&
          row.approvalRequestId === id
      );
      expect(rows.length).toBeGreaterThan(0);
      expect(rows.some(row => row.action === "run")).toBe(true);
      for (const row of rows) {
        expect(row).toMatchObject({
          credentialId: ids["ada-pass"],
          agentSessionId: ids["ada-pass"],
          approvedByUserId: "ada",
          approvedVia: "phone",
          approvalDecision: "approved",
        });
      }
    });
  });
}
