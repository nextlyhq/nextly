/**
 * Core's `approvals.` operations through a site's command door on every configured dialect, over
 * real approval requests, real CLI credentials and a real API key:
 *
 * - `approvals list` answers `{ items, meta }` with the true total and pages with a cursor, and
 *   `approvals get` reads a request exactly as the door's own route does (one view, never the
 *   inputs);
 * - a request of another person, or of another of the same person's sign-ins, reads as not
 *   found, and can't be taken back, even at AI access Full by a super-admin;
 * - `approvals reject` takes back a waiting request; one already decided, or already withdrawn,
 *   is a conflict naming its state as its caller reads it (a running one as approved), and
 *   nothing changes;
 * - a dry run of `approvals reject` sends the database no statement that writes;
 * - an API key is refused by name, before anything is read; a site's discovery document lists
 *   the operations, which it offers on the site door alone.
 *
 * What separates a correct path from a plausible broken one: requests scoped by person rather
 * than by sign-in family (Ada's other sign-in would read them), by permission (Ed, a
 * super-admin, would), or not at all; a view of its own beside the route's (the two would
 * differ); a withdrawal that answers success for a decided request; and a key answered with an
 * empty list rather than refused.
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

import { recordStatements } from "../../__tests__/helpers/record-statements";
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
import { INLINE_RUN_LEASE_MS } from "../../domains/agent-access/approvals/request-states";
import { APPROVAL_REQUESTS_TABLE } from "../../schemas/approval-requests/table-name";
import { ApprovalRequests } from "../../domains/agent-access/approvals/approval-requests";
import { forgetAILock, recordAILock } from "../../domains/ai/ai-switch";
import { AI_ACCESS_META_KEY } from "../../domains/command-door/ai-access-level";
import { heldRunEffects } from "../../domains/data/held-effects/end-held-run";
import { DataRuns } from "../../domains/data/runs/data-runs";
import { RunKindRegistry } from "../../domains/data/runs/run-kinds";
import { memoryChangeLimit } from "../../domains/agent-access/limits/__tests__/helpers/memory-change-limit";
import { createCommandDoorLimits } from "../../domains/limits/command-door-limits";
import { createMemoryLimitStore } from "../../domains/limits/memory-limit-store";
import { MetaService } from "../../domains/meta/services/meta-service";
import { role } from "../../domains/workflows/__tests__/helpers/step-harness";
import { writeOperation } from "../../operations/__tests__/fixtures";
import {
  FIXTURE_COLLECTIONS,
  FIXTURE_POSTS,
} from "../../operations/__tests__/local-door-fixtures";
import { APPROVALS_OPERATIONS } from "../../operations/core/approvals";
import type { OperationContext } from "../../operations/definition";
import { assembleOperationList } from "../../operations/list";
import { rateLimitClient } from "../../plugins/routes/route-options";
import {
  createTestNextly,
  getConfiguredTestDialects,
  type TestNextly,
} from "../../plugins/test-nextly";
import { consoleLogger } from "../../shared/types";
import { createCommandDoor } from "../command-door/route";
import { siteActorFor } from "../command-door/site-actor";
import { commandDoorSiteReads } from "../command-door/site-state";

const SITE = "http://localhost";

/** A statement that writes, as a driver is handed it. */
const WRITES =
  /^\s*(insert|update|delete|replace|merge|create|drop|alter|truncate|upsert)\b/i;
const SECRET = process.env.NEXTLY_SECRET ?? "";

interface Answer {
  status: number;
  body: Record<string, unknown>;
}

interface Failure {
  code?: string;
  message?: string;
}

function failureOf(answer: Answer): Failure {
  return (answer.body.error as Failure | undefined) ?? {};
}

/** The Direct API the run path hands an operation's code. */
function nextlyOf(context: OperationContext) {
  if (context.site === null) throw new Error("no site handle");
  return context.site.nextly;
}

/**
 * A critical star of one post, which an agent pass at Full on the live site may only ask for:
 * the approval page holds it as a request. Its code never runs here.
 */
const star = writeOperation({
  id: `${FIXTURE_POSTS}.star`,
  command: [FIXTURE_POSTS, "star"],
  level: "critical",
  input: z.object({ id: z.string() }),
  output: z.object({ id: z.string() }),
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
      target: { id, title: entry.title ?? null },
      summary: {
        action: "Star",
        count: 1,
        unit: { one: "post", other: "posts" },
      },
    };
  },
  run: vi.fn(() => Promise.resolve({ id: "never" })),
});

for (const dialect of getConfiguredTestDialects()) {
  describe(`approvals operations through the command door — ${dialect}`, () => {
    let t: TestNextly;
    let meta: MetaService;
    let credentials: CliCredentialService;
    let requests: ApprovalRequests;
    let door: (req: Request, params: readonly string[]) => Promise<Response>;
    const tokens: Record<string, string> = {};

    async function call(
      method: string,
      params: string[],
      token: string | null,
      body?: unknown
    ): Promise<Answer> {
      const response = await door(
        new Request(`${SITE}/api/${params.join("/")}`, {
          method,
          headers: {
            ...(token === null ? {} : { authorization: `Bearer ${token}` }),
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

    /** Run `operation` with `input` through the door as `token`. */
    const run = (operation: string, input: unknown, token: string) =>
      call("POST", ["command"], token, { operation, input });

    /** A sign-in for `who`, and an agent pass made from it. */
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

    /** A request held for a star of a new post, asked for by Ada's agent pass, and its id. */
    async function held(title: string): Promise<string> {
      const made = await t.nextly.create({
        collection: FIXTURE_POSTS,
        data: { title, state: "draft" },
      });
      const answer = await run(
        star.id,
        { id: String((made.item as { id: unknown }).id) },
        tokens["ada-pass"]
      );
      expect(answer.status).toBe(202);
      return (answer.body.approval as { id: string }).id;
    }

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

      // A key Ada made, whose role may read and update the posts.
      const editorRole = await role(t, "post-editor", [
        ["read", FIXTURE_POSTS],
        ["update", FIXTURE_POSTS],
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
      tokens.key = (
        await apiKeys.createApiKey("ada", {
          name: "editor",
          tokenType: "role-based",
          roleId: editorRole,
          expiresIn: "unlimited",
        })
      ).key;

      const list = await assembleOperationList({
        core: [star, ...APPROVALS_OPERATIONS],
      });
      const dataRuns = new DataRuns({
        adapter: t.adapter,
        kinds: new RunKindRegistry(),
        heldEffects: heldRunEffects,
      });
      requests = new ApprovalRequests({
        db: t.adapter,
        notices: () => t.getService("noticesService"),
        credentials: cliCredentialStore(t.adapter),
      });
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
    }, 180_000);

    afterAll(async () => {
      await t?.destroy();
      forgetAILock();
    });

    beforeEach(async () => {
      recordAILock({ environment: {} });
      await meta.upsert(AI_ACCESS_META_KEY, {
        changeId: `test-full-${Math.random()}`,
        level: "full",
        changedAt: new Date().toISOString(),
        changedBy: null,
        via: "settings",
      });
    });

    afterEach(() => {
      forgetAILock();
    });

    it("lists the sign-in's requests as { items, meta }, page by page, and reads one exactly as the door's route does", async () => {
      const made = [
        await held("Listed one"),
        await held("Listed two"),
        await held("Listed three"),
      ];
      const route = await call("GET", ["command", "approvals"], tokens.ada);
      const total = (route.body.meta as { total: number }).total;
      expect(total).toBeGreaterThanOrEqual(3);

      // The sign-in the pass was made from reads them, two at a time, to the end.
      const seen: string[] = [];
      let after: string | null = null;
      let pages = 0;
      do {
        const answer = await run(
          "approvals.list",
          { limit: 2, ...(after === null ? {} : { after }) },
          tokens.ada
        );
        expect(answer.status).toBe(200);
        const result = answer.body.result as {
          items: { id: string }[];
          meta: Record<string, unknown>;
        };
        expect(result.meta).toMatchObject({
          limit: 2,
          total,
          truncated: false,
        });
        expect(answer.body.page).toEqual(result.meta);
        seen.push(...result.items.map(item => item.id));
        after = result.meta.next as string | null;
        pages += 1;
      } while (after !== null && pages < 50);
      expect(pages).toBe(Math.ceil(total / 2));
      expect(seen).toHaveLength(total);
      expect(seen).toEqual(expect.arrayContaining(made));
      // Newest first, as the route lists them.
      expect(seen).toEqual(
        (route.body.items as { id: string }[]).map(item => item.id)
      );

      // One request, from the pass that asked for it, is the route's view of it to the letter.
      const id = made[1];
      const read = await run("approvals.get", { id }, tokens["ada-pass"]);
      expect(read.status).toBe(200);
      const viaRoute = await call(
        "GET",
        ["command", "approvals", id],
        tokens["ada-pass"]
      );
      expect(read.body.result).toEqual(viaRoute.body);
      expect(read.body.result).toMatchObject({
        id,
        state: "waiting",
        link: `${SITE}/admin/approvals/${id}`,
        agent: "Build agent",
        summary: { title: "Star 1 post" },
      });
      // Never the inputs the request holds.
      expect(JSON.stringify(read.body.result)).not.toContain('"input"');
    });

    it("answers another person's request, or another sign-in's of the same person, as not found, even to a super-admin at Full", async () => {
      const id = await held("Not theirs");
      for (const other of [tokens.ed, tokens["ed-pass"], tokens.ada2]) {
        const read = await run("approvals.get", { id }, other);
        expect(read.status).toBe(404);
        expect(failureOf(read).code).toBe("NOT_FOUND");
        const taken = await run("approvals.reject", { id }, other);
        expect(taken.status).toBe(404);
        const listed = await run("approvals.list", { limit: 50 }, other);
        expect(listed.status).toBe(200);
        expect(
          (listed.body.result as { items: { id: string }[] }).items.map(
            item => item.id
          )
        ).not.toContain(id);
      }
      expect((await requests.get(id))?.state).toBe("waiting");
    });

    it("takes back a waiting request; one already decided or withdrawn is a conflict naming its state, and nothing changes", async () => {
      const waiting = await held("Taken back");
      const taken = await run(
        "approvals.reject",
        { id: waiting },
        tokens["ada-pass"]
      );
      expect(taken.status).toBe(200);
      expect(taken.body.result).toMatchObject({
        id: waiting,
        state: "withdrawn",
      });
      expect((await requests.get(waiting))?.state).toBe("withdrawn");

      const again = await run(
        "approvals.reject",
        { id: waiting },
        tokens["ada-pass"]
      );
      expect(again.status).toBe(409);
      expect(failureOf(again)).toMatchObject({
        code: "CONFLICT",
        message: "The approval request is withdrawn, so it can't be withdrawn.",
      });

      const decided = await held("Decided first");
      const approved = await requests.decide(decided, {
        approve: true,
        by: "ada",
        via: "browser",
      });
      expect(approved.decided).toBe(true);
      const late = await run(
        "approvals.reject",
        { id: decided },
        tokens["ada-pass"]
      );
      expect(late.status).toBe(409);
      expect(failureOf(late)).toMatchObject({
        code: "CONFLICT",
        message: "The approval request is approved, so it can't be withdrawn.",
      });
      expect((await requests.get(decided))?.state).toBe("approved");

      // Running, it still reads as approved, as everywhere its caller reads it.
      expect(await requests.claim(decided)).toBe(true);
      const running = await run(
        "approvals.reject",
        { id: decided },
        tokens["ada-pass"]
      );
      expect(running.status).toBe(409);
      expect(failureOf(running).message).toBe(
        "The approval request is approved, so it can't be withdrawn."
      );
      expect((await requests.get(decided))?.state).toBe("running");
    });

    it("makes a dry run of approvals reject without one statement that writes; the run itself writes (control)", async () => {
      const id = await held("Planned only");
      const recorder = await recordStatements(t.adapter, dialect);
      let planned: Answer;
      try {
        planned = await call("POST", ["command"], tokens["ada-pass"], {
          operation: "approvals.reject",
          input: { id },
          dryRun: true,
        });
      } finally {
        recorder.uninstall();
      }
      // The door was reached: the plan's read of the request went through the recorder.
      expect(recorder.statements.length).toBeGreaterThan(0);
      expect(recorder.statements.filter(s => WRITES.test(s))).toEqual([]);
      expect(planned.status).toBe(200);
      expect(planned.body).toMatchObject({
        status: "planned",
        plan: {
          level: "draft",
          steps: [
            `Withdraw approval request ${id} (Star 1 post), which is waiting, so it never runs.`,
          ],
        },
      });
      expect((await requests.get(id))?.state).toBe("waiting");

      const live = await recordStatements(t.adapter, dialect);
      try {
        expect(
          (await run("approvals.reject", { id }, tokens["ada-pass"])).status
        ).toBe(200);
      } finally {
        live.uninstall();
      }
      expect(
        live.statements.filter(s => WRITES.test(s)).length
      ).toBeGreaterThan(0);
    });

    it("makes a dry run of approvals reject on a request past its hour without one statement that writes, and shows it expired", async () => {
      const id = await held("Planned past its hour");
      // Past its hour, never yet read since: a read that settled it would write its expiry.
      await t.adapter.updateCount(
        APPROVAL_REQUESTS_TABLE,
        { ends_at: Date.now() - 1000 },
        { and: [{ column: "id", op: "=", value: id }] }
      );
      const recorder = await recordStatements(t.adapter, dialect);
      let planned: Answer;
      try {
        planned = await call("POST", ["command"], tokens["ada-pass"], {
          operation: "approvals.reject",
          input: { id },
          dryRun: true,
        });
      } finally {
        recorder.uninstall();
      }

      expect(recorder.statements.length).toBeGreaterThan(0);
      expect(recorder.statements.filter(s => WRITES.test(s))).toEqual([]);
      expect(planned.status).toBe(200);
      expect(JSON.stringify(planned.body)).toContain("which is expired");
      // Still stored as it was: the plan recorded no expiry.
      const [stored] = await t.adapter.select<{ state: string }>(
        APPROVAL_REQUESTS_TABLE,
        {
          columns: ["state"],
          where: { and: [{ column: "id", op: "=", value: id }] },
        }
      );
      expect(stored.state).toBe("waiting");
    });

    it("reads an abandoned short plan's request as it ended, interrupted, rather than as approved", async () => {
      const id = await held("Runner gone");
      await requests.decide(id, { approve: true, by: "ada", via: "browser" });
      // A runner took the request up and stopped, and its lease has run out since.
      expect(await requests.claim(id)).toBe(true);
      await t.adapter.updateCount(
        APPROVAL_REQUESTS_TABLE,
        { updated_at: Date.now() - INLINE_RUN_LEASE_MS - 1000 },
        { and: [{ column: "id", op: "=", value: id }] }
      );

      const read = await run("approvals.get", { id }, tokens["ada-pass"]);

      expect(read.status).toBe(200);
      expect(read.body.result).toMatchObject({
        id,
        state: "failed",
        errorCode: "APPROVAL_RUN_INTERRUPTED",
      });
    });

    it("refuses an API key by name before anything is read, and lists the operations in the site's discovery document", async () => {
      const id = await held("A key's try");
      for (const [operation, input] of [
        ["approvals.list", {}],
        ["approvals.get", { id }],
        ["approvals.reject", { id }],
      ] as const) {
        const answer = await run(operation, input, tokens.key);
        expect(answer.status, operation).toBe(403);
        expect(failureOf(answer).code, operation).toBe(
          "APPROVAL_REQUESTS_NEED_SIGN_IN"
        );
        expect(failureOf(answer).message, operation).toContain(
          `nextly ${operation.replace(".", " ")}`
        );
      }
      expect((await requests.get(id))?.state).toBe("waiting");

      // The control: the same key runs an operation it holds the permission for.
      const made = await t.nextly.create({
        collection: FIXTURE_POSTS,
        data: { title: "A key's own run", state: "draft" },
      });
      const keyed = await call("POST", ["command"], tokens.key, {
        operation: star.id,
        input: { id: String((made.item as { id: unknown }).id) },
        dryRun: true,
      });
      expect(keyed.status).toBe(200);

      const discovery = await call("GET", ["command", "discovery"], null);
      expect(discovery.status).toBe(200);
      const offered = (discovery.body.operations as { id: string }[]).map(
        op => op.id
      );
      expect(offered).toEqual(
        expect.arrayContaining([
          "approvals.list",
          "approvals.get",
          "approvals.reject",
        ])
      );
    });
  });
}
