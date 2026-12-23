/**
 * Operations run through the command door, on every configured dialect: the
 * door's real checks, real CLI credentials and API keys on the site's own
 * database, the site's AI access level as stored, and who each caller runs
 * as (`api/command-door/site-actor`), over fixture operations at the four
 * levels on a real collection.
 *
 * - An agent pass is capped by the level: Read only runs reads, Drafts
 *   drafts, Full every level, but on the live site a critical run waits for
 *   the approval page: it is held as an approval request, answered 202 with
 *   the request, its own code never called. The level asked is the run's own: a
 *   draft raised to a change by its input is refused at Drafts, unraised it
 *   runs.
 * - The site's environment decides the page: on production a critical run
 *   from an agent pass or a person's own sign-in (at Read only, too) waits
 *   for the page; on staging both run it; an environment that can't be read
 *   counts as production.
 * - A safety copy comes first off the person's machine: a run whose plan
 *   counts more than 25 items, or that removes data for good (said so, or
 *   left unsaid on a run that destroys), is refused naming it; one whose plan
 *   says it removes nothing for good, or counts 25, runs.
 * - A person's own sign-in is not capped: at Read only it runs a change it
 *   holds the permission for.
 * - The cap follows the stored level on every call: one pass runs a change
 *   at Full, is refused at Read only, and runs it again at Full.
 * - A permission the person lacks is refused by the run path's own check,
 *   naming it, and the operation's code is never called; a person holding
 *   it runs it (the control).
 * - An API key runs on its own grants, not its maker's: a key that may only
 *   read is refused a create its maker, a super-admin, runs.
 * - An operation without the `site` door gets the very answer an unknown ID
 *   gets.
 * - Every call that reaches an operation writes one Activity row naming the
 *   operation, the door, the credential's kind and id, the agent for a pass,
 *   the person and the outcome; no row holds a token or an input value.
 * - A dry run sends the database no statement that writes, and records no
 *   row; the same call run for real writes (the control).
 *
 * What separates a correct door from a plausible broken one: a cap on the
 * declared level only (the raised draft runs), a cap on people or keys (Ed's
 * change is refused), a level read once and kept (the third call is
 * refused), a second permission check of the door's own (its refusal would
 * not be the run path's), a key judged as its maker (the create runs), a
 * not-found that tells a local operation from a missing one, and a door that
 * records only writes, or records tokens.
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
import type { AIAccessLevel } from "../../domains/ai/ai-contract";
import { forgetAILock, recordAILock } from "../../domains/ai/ai-switch";
import { AI_ACCESS_META_KEY } from "../../domains/command-door/ai-access-level";
import type { SiteEnvironment } from "../../domains/environments/environments";
import { createCommandDoorLimits } from "../../domains/limits/command-door-limits";
import { createMemoryLimitStore } from "../../domains/limits/memory-limit-store";
import { MetaService } from "../../domains/meta/services/meta-service";
import {
  giveRole,
  role,
} from "../../domains/workflows/__tests__/helpers/step-harness";
import {
  contentUpdateLike,
  readOperation,
  writeOperation,
  BULK_THRESHOLD,
} from "../../operations/__tests__/fixtures";
import {
  FIXTURE_COLLECTIONS,
  FIXTURE_POSTS,
  localFixtures,
} from "../../operations/__tests__/local-door-fixtures";
import { ApprovalRequests } from "../../domains/agent-access/approvals/approval-requests";
import { ACTIVITY_OPERATIONS } from "../../operations/core/activity";
import { assembleOperationList } from "../../operations/list";
import { OPERATION_RUN_ACTIVITY_COLLECTION } from "../../operations/run/activity";
import { rateLimitClient } from "../../plugins/routes/route-options";
import {
  createTestNextly,
  getConfiguredTestDialects,
  type TestNextly,
} from "../../plugins/test-nextly";
import { consoleLogger } from "../../shared/types";
import { siteActorFor } from "../command-door/site-actor";
import { createCommandDoor } from "../command-door/route";
import { commandDoorSiteReads } from "../command-door/site-state";

const SITE = "http://localhost";
const SECRET = process.env.NEXTLY_SECRET ?? "";

/** A statement that changes something, as its caller wrote it. */
const WRITES =
  /^\s*(insert|update|delete|replace|merge|create|drop|alter|truncate|upsert)\b/i;

/** An `activity_log` row as read back. */
interface ActivityRow {
  id: string;
  userId: string | null;
  action: string;
  collection: string;
  entryId: string | null;
  door: string | null;
  agentName: string | null;
  agentSessionId: string | null;
  credentialId: string | null;
  metadata: unknown;
}

function factsOf(row: ActivityRow): Record<string, unknown> {
  return typeof row.metadata === "string"
    ? (JSON.parse(row.metadata) as Record<string, unknown>)
    : ((row.metadata as Record<string, unknown> | null) ?? {});
}

interface Answer {
  status: number;
  body: Record<string, unknown>;
}

/** The error code of an answer, or undefined for one that is not an error. */
function codeOf(answer: Answer): string | undefined {
  return (answer.body.error as { code?: string } | undefined)?.code;
}

/** A critical operation, whose code must never run through the door. */
const purge = writeOperation({
  id: `${FIXTURE_POSTS}.purge`,
  command: [FIXTURE_POSTS, "purge"],
  level: "critical",
  input: z.object({}),
  output: z.object({ purged: z.number() }),
  examples: [{ summary: "Purge", input: {} }],
  permission: { kind: "permission", name: `delete-${FIXTURE_POSTS}` },
  run: vi.fn(() => Promise.resolve({ purged: 0 })),
});

/**
 * A change that destroys data, whose plan says whether it removes any for
 * good (`removesForGood`) and how many items it changes (`count`), each as
 * its input asks.
 */
const sweep = writeOperation({
  id: `${FIXTURE_POSTS}.sweep`,
  command: [FIXTURE_POSTS, "sweep"],
  level: "change",
  effects: {
    destroys: true,
    idempotent: true,
    outside: false,
    spendsAi: false,
  },
  input: z.object({
    count: z.number().int().min(0),
    removesForGood: z.boolean().optional(),
  }),
  output: z.object({ swept: z.number() }),
  examples: [{ summary: "Sweep", input: { count: 1 } }],
  permission: { kind: "permission", name: `update-${FIXTURE_POSTS}` },
  plan: (_context, input) => {
    const { count, removesForGood } = input as {
      count: number;
      removesForGood?: boolean;
    };
    return Promise.resolve({
      steps: [`Sweep ${count} posts`],
      triggers: [],
      target: { count },
      summary: {
        action: "Sweep",
        count,
        unit: { one: "post", other: "posts" },
      },
      ...(removesForGood === undefined ? {} : { removesForGood }),
    });
  },
  run: vi.fn(() => Promise.resolve({ swept: 0 })),
});

/** An operation only this machine's door runs. */
const localOnly = readOperation({
  id: `${FIXTURE_POSTS}.local`,
  command: [FIXTURE_POSTS, "local"],
  input: z.object({}),
  examples: [{ summary: "Here", input: {} }],
  permission: { kind: "permission", name: `read-${FIXTURE_POSTS}` },
  doors: ["local"],
});

for (const dialect of getConfiguredTestDialects()) {
  describe(`operations through the command door — ${dialect}`, () => {
    let t: TestNextly;
    let meta: MetaService;
    let fixtures: ReturnType<typeof localFixtures>;
    /** Who the door takes `token` to be (`GET /command/caller`). */
    let whoIs: (token: string) => Promise<Answer>;
    /** A call to the door, naming protocol version 1 unless `protocol` names another. */
    let serve: (
      body: unknown,
      token: string,
      protocol?: string
    ) => Promise<Answer>;
    let credentials: CliCredentialService;
    let postId: string;
    /** The site's environment as the door reads it for each call. */
    let environment: () => Promise<SiteEnvironment> = () =>
      Promise.resolve("production");
    const tokens: Record<"ada" | "ed" | "pass" | "key", string> = {
      ada: "",
      ed: "",
      pass: "",
      key: "",
    };
    const ids: Record<"ada" | "ed" | "pass" | "key", string> = {
      ada: "",
      ed: "",
      pass: "",
      key: "",
    };

    /** Store `level` as the setting, as a change in Settings would. */
    async function storeLevel(level: AIAccessLevel): Promise<void> {
      await meta.upsert(AI_ACCESS_META_KEY, {
        changeId: `test-${level}-${Math.random()}`,
        level,
        changedAt: new Date().toISOString(),
        changedBy: null,
        via: "settings",
      });
    }

    async function runRows(): Promise<ActivityRow[]> {
      return (await t.adapter.select<ActivityRow>("activity_log")).filter(
        row => row.collection === OPERATION_RUN_ACTIVITY_COLLECTION
      );
    }

    async function verifiedId(token: string): Promise<string> {
      const verified = await credentials.verify(token, "command");
      if (!verified.ok) throw new Error(`refused: ${verified.reason}`);
      return verified.credential.credentialId;
    }

    beforeAll(async () => {
      recordAILock({ environment: {} });
      t = await createTestNextly({ dialect, collections: FIXTURE_COLLECTIONS });
      meta = new MetaService(t.adapter, consoleLogger);
      // Ada, a super-admin; Ed, an editor who may read and update the posts
      // and nothing more.
      await account(t, "ada", "Ada", minute(1));
      await makeSuperAdmin(t, "ada");
      await account(t, "ed", "Ed", minute(2));
      await giveRole(
        t,
        "ed",
        await role(t, "editor", [
          ["read", FIXTURE_POSTS],
          ["update", FIXTURE_POSTS],
        ])
      );
      const post = await t.nextly.create({
        collection: FIXTURE_POSTS,
        data: { title: "Spring menu", state: "draft" },
      });
      postId = String((post.item as { id: unknown }).id);

      credentials = createCliCredentialService({
        store: cliCredentialStore(t.adapter),
        secret: SECRET,
      });
      for (const who of ["ada", "ed"] as const) {
        const made = await credentials.signIn({ userId: who, machine: null });
        if (!made.ok) throw new Error(`sign-in refused: ${made.reason}`);
        tokens[who] = made.accessToken;
        ids[who] = await verifiedId(made.accessToken);
      }
      const verified = await credentials.verify(tokens.ada, "command");
      if (!verified.ok) throw new Error("Ada's sign-in unverified");
      const issued = await credentials.issueAgentPass({
        from: verified.credential,
        agentName: "Build agent",
        machine: null,
      });
      if (!issued.ok) throw new Error(`pass refused: ${issued.reason}`);
      tokens.pass = issued.accessToken;
      ids.pass = await verifiedId(issued.accessToken);

      // A key Ada made whose role may only read the posts.
      const readerRole = await role(t, "post-reader", [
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
        ) => Promise<{ key: string; meta: { id: string } }>;
      };
      const created = await apiKeys.createApiKey("ada", {
        name: "reader",
        tokenType: "role-based",
        roleId: readerRole,
        expiresIn: "unlimited",
      });
      tokens.key = created.key;
      ids.key = created.meta.id;

      const approvals = new ApprovalRequests({
        db: t.adapter,
        notices: () => t.getService("noticesService"),
        credentials: cliCredentialStore(t.adapter),
      });
      fixtures = localFixtures();
      const list = await assembleOperationList({
        core: [
          ...Object.values(fixtures),
          purge,
          sweep,
          localOnly,
          contentUpdateLike,
          // The real Activity log export, for an agent's export of personal data.
          ...ACTIVITY_OPERATIONS,
        ],
      });
      const door = createCommandDoor(() =>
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
          // The site's own reads, but for its environment, which each test
          // sets: the approval policy reads it on every run.
          siteState: {
            ...commandDoorSiteReads,
            environment: () => environment(),
          },
          // The site's own run record, as the live door is handed it.
          runs: () => t.getService("dataRuns"),
          // The site's approval requests, where a run that needs the page is held.
          approvals: () => approvals,
        })
      );
      whoIs = async token => {
        const response = await door(
          new Request(`${SITE}/api/command/caller`, {
            method: "GET",
            headers: {
              authorization: `Bearer ${token}`,
              "nextly-protocol-version": "1",
            },
          }),
          ["command", "caller"]
        );
        return {
          status: response.status,
          body: (await response.json()) as Record<string, unknown>,
        };
      };
      serve = async (body, token, protocol = "1") => {
        const response = await door(
          new Request(`${SITE}/api/command`, {
            method: "POST",
            headers: {
              authorization: `Bearer ${token}`,
              "content-type": "application/json",
              "nextly-protocol-version": protocol,
            },
            body: JSON.stringify(body),
          }),
          ["command"]
        );
        return {
          status: response.status,
          body: (await response.json()) as Record<string, unknown>,
        };
      };
    }, 180_000);

    afterAll(async () => {
      await t?.destroy();
      forgetAILock();
    });

    beforeEach(() => {
      recordAILock({ environment: {} });
      vi.clearAllMocks();
      environment = () => Promise.resolve("production");
    });

    afterEach(() => {
      forgetAILock();
    });

    it("caps an agent pass at each level by the run's own level, and holds a critical one for the page on the live site", async () => {
      const ops = {
        read: { operation: fixtures.list.id, input: {} },
        draft: {
          operation: fixtures.create.id,
          input: { title: "From an agent" },
        },
        change: { operation: fixtures.feature.id, input: { id: postId } },
        critical: { operation: purge.id, input: {} },
      };
      const EXCEEDED = "AI_ACCESS_LEVEL_EXCEEDED";
      // Held for the approval page: no error, answered 202.
      const APPROVAL = "held";
      const expected: Record<
        "read-only" | "drafts" | "full",
        Record<keyof typeof ops, string | undefined>
      > = {
        "read-only": {
          read: undefined,
          draft: EXCEEDED,
          change: EXCEEDED,
          critical: EXCEEDED,
        },
        drafts: {
          read: undefined,
          draft: undefined,
          change: EXCEEDED,
          critical: EXCEEDED,
        },
        full: {
          read: undefined,
          draft: undefined,
          change: undefined,
          critical: APPROVAL,
        },
      };
      for (const setting of ["read-only", "drafts", "full"] as const) {
        await storeLevel(setting);
        for (const level of ["read", "draft", "change", "critical"] as const) {
          const answer = await serve(ops[level], tokens.pass);
          const code = expected[setting][level];
          if (code === APPROVAL) {
            expect(answer.status, `${setting} ${level}`).toBe(202);
            expect(answer.body.status, `${setting} ${level}`).toBe("held");
            continue;
          }
          expect(codeOf(answer), `${setting} ${level}`).toBe(code);
          expect(answer.status, `${setting} ${level}`).toBe(
            code === undefined ? 200 : 403
          );
        }
      }
      expect(purge.run).not.toHaveBeenCalled();
      expect(fixtures.feature.run).toHaveBeenCalledTimes(1);

      // The level asked is the run's: a draft its input raises to a change.
      await storeLevel("drafts");
      const many = Array.from({ length: BULK_THRESHOLD + 1 }, (_, i) =>
        String(i)
      );
      const raised = await serve(
        {
          operation: contentUpdateLike.id,
          input: { ids: many, data: { title: "x" } },
        },
        tokens.pass
      );
      expect(codeOf(raised)).toBe(EXCEEDED);
      expect((raised.body.error as { message: string }).message).toContain(
        "is a change"
      );
      const unraised = await serve(
        {
          operation: contentUpdateLike.id,
          input: { ids: ["1"], data: { title: "x" } },
        },
        tokens.pass
      );
      expect(unraised.status).toBe(200);
    });

    it("holds a critical run for the page on production, from an agent pass at Full and a person's sign-in at Read only, and runs it on staging", async () => {
      const critical = { operation: purge.id, input: {} };
      const asked = [
        ["full", tokens.pass],
        ["read-only", tokens.ada],
      ] as const;
      for (const [setting, token] of asked) {
        await storeLevel(setting);
        const held = await serve(critical, token);
        expect(held.status, setting).toBe(202);
        expect(held.body, setting).toMatchObject({
          status: "held",
          exitCode: 5,
          approval: { state: "waiting" },
        });
      }
      expect(purge.run).not.toHaveBeenCalled();

      environment = () => Promise.resolve("staging");
      for (const [setting, token] of asked) {
        await storeLevel(setting);
        expect((await serve(critical, token)).status, setting).toBe(200);
      }
      expect(purge.run).toHaveBeenCalledTimes(2);
      // Staging lifts the page, never the cap: at Drafts the pass is refused.
      await storeLevel("drafts");
      expect(codeOf(await serve(critical, tokens.pass))).toBe(
        "AI_ACCESS_LEVEL_EXCEEDED"
      );
    });

    it("holds an agent's export of the activity log for the page, as exporting personal data", async () => {
      await storeLevel("full");
      const held = await serve(
        { operation: "activity.export", input: { format: "csv" } },
        tokens.pass
      );
      expect(held.status).toBe(202);
      expect(held.body).toMatchObject({
        status: "held",
        exitCode: 5,
        approval: { state: "waiting", link: expect.any(String) as unknown },
      });
      // Held, not run: no export was recorded, and no file was made.
      const exported = await t.adapter.select<{ id: string }>("audit_log", {
        columns: ["id"],
        where: {
          and: [{ column: "kind", op: "=", value: "activity-log-exported" }],
        },
      });
      expect(exported).toEqual([]);
    });

    it("reads an environment that can't be read as production", async () => {
      environment = () => Promise.reject(new Error("no stamp yet"));
      await storeLevel("full");
      const held = await serve({ operation: purge.id, input: {} }, tokens.pass);
      expect(held.status).toBe(202);
      expect(held.body.status).toBe("held");
      expect(purge.run).not.toHaveBeenCalled();
    });

    it("refuses a bulk change, or one that removes data for good, with no safety copy, on staging and production", async () => {
      await storeLevel("full");
      for (const where of ["staging", "production"] as const) {
        environment = () => Promise.resolve(where);
        for (const token of [tokens.pass, tokens.ada]) {
          const answers = await Promise.all(
            [
              { count: 26, removesForGood: false },
              { count: 1, removesForGood: true },
              // Left unsaid on a run that destroys: counted as for good.
              { count: 1 },
            ].map(input => serve({ operation: sweep.id, input }, token))
          );
          for (const answer of answers) {
            expect(answer.status, where).toBe(409);
            expect(codeOf(answer), where).toBe("SAFETY_COPY_NOT_AVAILABLE");
          }
          // The controls: 25 items that remove nothing for good run.
          const ran = await serve(
            {
              operation: sweep.id,
              input: { count: 25, removesForGood: false },
            },
            token
          );
          expect(ran.status, where).toBe(200);
        }
      }
      expect(sweep.run).toHaveBeenCalledTimes(4);
    });

    it("lets a person's own sign-in at Read only run a change they hold", async () => {
      await storeLevel("read-only");
      const answer = await serve(
        { operation: fixtures.feature.id, input: { id: postId } },
        tokens.ed
      );
      expect(answer.status).toBe(200);
      expect(answer.body).toMatchObject({
        status: "done",
        result: { state: "featured" },
      });
    });

    it("follows the stored level on every call of one pass: Full, Read only, Full", async () => {
      const change = { operation: fixtures.feature.id, input: { id: postId } };
      await storeLevel("full");
      expect((await serve(change, tokens.pass)).status).toBe(200);
      await storeLevel("read-only");
      const lowered = await serve(change, tokens.pass);
      expect(lowered.status).toBe(403);
      expect(codeOf(lowered)).toBe("AI_ACCESS_LEVEL_EXCEEDED");
      await storeLevel("full");
      expect((await serve(change, tokens.pass)).status).toBe(200);
    });

    it("refuses a permission the person lacks in the run path's own check, naming it", async () => {
      await storeLevel("full");
      const settings = {
        operation: fixtures.settings.id,
        input: { title: "Corner" },
      };
      const refused = await serve(settings, tokens.ed);
      expect(refused.status).toBe(403);
      expect(codeOf(refused)).toBe("ACTING_PERSON_NOT_PERMITTED");
      expect((refused.body.error as { message: string }).message).toContain(
        "`update-settings`"
      );
      expect(fixtures.settings.run).not.toHaveBeenCalled();
      // The control: Ada holds it, and runs it.
      const ran = await serve(settings, tokens.ada);
      expect(ran.status).toBe(200);
      expect(fixtures.settings.run).toHaveBeenCalledTimes(1);
    });

    it("runs an API key on its own grants, not its maker's", async () => {
      await storeLevel("read-only");
      const read = await serve(
        { operation: fixtures.list.id, input: {} },
        tokens.key
      );
      expect(read.status).toBe(200);
      const create = {
        operation: fixtures.create.id,
        input: { title: "By key" },
      };
      const refused = await serve(create, tokens.key);
      expect(refused.status).toBe(403);
      expect(codeOf(refused)).toBe("ACTING_PERSON_NOT_PERMITTED");
      expect((refused.body.error as { message: string }).message).toContain(
        "`create-fixture-posts`"
      );
      // The control: its maker holds it, and runs it.
      expect((await serve(create, tokens.ada)).status).toBe(200);
    });

    it("answers an operation without the site door exactly as an unknown ID", async () => {
      await storeLevel("full");
      const before = (await runRows()).length;
      const local = await serve(
        { operation: localOnly.id, input: {} },
        tokens.ada
      );
      const unknown = await serve(
        { operation: "fixture-posts.nothing", input: {} },
        tokens.ada
      );
      expect(local.status).toBe(404);
      expect(unknown.status).toBe(404);
      const withoutId = (answer: Answer) => ({
        ...(answer.body.error as Record<string, unknown>),
        requestId: undefined,
      });
      expect(withoutId(local)).toEqual(withoutId(unknown));
      expect((await runRows()).length).toBe(before);
    });

    it("runs a call naming the protocol version the site serves, and refuses an older and a newer one before reaching the operation", async () => {
      await storeLevel("full");
      const before = (await runRows()).length;
      const call = { operation: fixtures.list.id, input: {} };
      expect((await serve(call, tokens.ada, "1")).status).toBe(200);
      const older = await serve(call, tokens.ada, "0");
      const newer = await serve(call, tokens.ada, "2");
      for (const [answer, upgrade, asked] of [
        [older, "Upgrade the command line", 0],
        [newer, "Upgrade Nextly on the site", 2],
      ] as const) {
        expect(answer.status).toBe(400);
        const error = answer.body.error as Record<string, unknown>;
        expect(error.code).toBe("PROTOCOL_VERSION_UNSUPPORTED");
        expect(error.message).toContain(upgrade);
        expect(error.data).toEqual({ served: [1], asked });
      }
      // Only the served call reached the operation and wrote its row.
      expect((await runRows()).length).toBe(before + 1);
    });

    it("names who a sign-in, an agent pass and a key act for, from the site's own people", async () => {
      // The site's own environment read, as the live door makes it.
      environment = () => commandDoorSiteReads.environment();
      await storeLevel("read-only");
      const before = (await runRows()).length;
      // The site's own part of the answer, which `command-door-caller-site` holds to its readers.
      const site = {
        environment: await commandDoorSiteReads.environment(),
        held: await commandDoorSiteReads.held(),
        schemaVersion: await commandDoorSiteReads.schemaVersion(),
      };
      expect(await whoIs(tokens.ada)).toEqual({
        status: 200,
        body: {
          person: { id: "ada", name: "Ada" },
          credential: "cli-sign-in",
          agent: null,
          ...site,
        },
      });
      expect((await whoIs(tokens.pass)).body).toEqual({
        person: { id: "ada", name: "Ada" },
        credential: "agent-pass",
        agent: "Build agent",
        ...site,
      });
      expect((await whoIs(tokens.key)).body).toMatchObject({
        person: { id: "ada", name: "Ada's API key" },
        credential: "api-key",
        agent: null,
      });
      // Asking who runs nothing, so nothing is recorded.
      expect((await runRows()).length).toBe(before);
    });

    it("records one row per call, naming the credential and never a token", async () => {
      await storeLevel("read-only");
      // Rows are told apart by id, not by position: a select names no order,
      // and PostgreSQL need not return rows in the order they were written.
      const earlier = new Set((await runRows()).map(row => row.id));
      const calls: Array<[unknown, keyof typeof tokens]> = [
        [{ operation: fixtures.list.id, input: {} }, "pass"],
        [
          { operation: fixtures.create.id, input: { title: "Secret menu" } },
          "pass",
        ],
        [
          { operation: fixtures.create.id, input: { title: "Secret menu" } },
          "ed",
        ],
        [{ operation: fixtures.list.id, input: {} }, "key"],
      ];
      for (const [body, who] of calls) await serve(body, tokens[who]);
      const rows = (await runRows()).filter(row => !earlier.has(row.id));
      expect(rows).toHaveLength(calls.length);

      /** The one new row of `credentialId`'s run of `operation`. */
      const rowOf = (credentialId: string, operation: string): ActivityRow => {
        const found = rows.filter(
          row => row.credentialId === credentialId && row.entryId === operation
        );
        expect(found, `${credentialId} ${operation}`).toHaveLength(1);
        return found[0] as ActivityRow;
      };
      const read = rowOf(ids.pass, fixtures.list.id);
      const refused = rowOf(ids.pass, fixtures.create.id);
      const edRefused = rowOf(ids.ed, fixtures.create.id);
      const keyRead = rowOf(ids.key, fixtures.list.id);
      expect(read).toMatchObject({
        userId: "ada",
        action: "read",
        entryId: fixtures.list.id,
        door: "command",
        agentName: "Build agent",
        agentSessionId: ids.pass,
        credentialId: ids.pass,
      });
      expect(factsOf(read)).toEqual({
        operation: fixtures.list.id,
        plan: null,
        outcome: "done",
        level: "read",
        credential: "agent-pass",
      });
      expect(refused).toMatchObject({
        userId: "ada",
        action: "run",
        door: "command",
        agentName: "Build agent",
        credentialId: ids.pass,
      });
      expect(factsOf(refused)).toMatchObject({
        outcome: "refused",
        level: "draft",
        reason: "AI_ACCESS_LEVEL_EXCEEDED",
        credential: "agent-pass",
      });
      expect(edRefused).toMatchObject({
        userId: "ed",
        door: "command",
        agentName: null,
        credentialId: ids.ed,
      });
      expect(factsOf(edRefused)).toMatchObject({
        outcome: "refused",
        reason: "ACTING_PERSON_NOT_PERMITTED",
        credential: "cli-sign-in",
      });
      expect(keyRead).toMatchObject({
        userId: "ada",
        door: "command",
        agentName: null,
        credentialId: ids.key,
      });
      expect(factsOf(keyRead)).toMatchObject({
        outcome: "done",
        credential: "api-key",
      });

      const written = JSON.stringify(rows);
      for (const token of Object.values(tokens)) {
        expect(written).not.toContain(token);
      }
      // No signed token and no key, by shape, and no input value.
      expect(written).not.toMatch(/eyJ[\w-]+\.[\w-]+/);
      expect(written).not.toContain("nx_live_");
      expect(written).not.toContain("Secret menu");
    });

    it("makes a dry run without one statement that writes, and records it nowhere", async () => {
      await storeLevel("full");
      const call = {
        operation: fixtures.create.id,
        input: { title: "Dry menu" },
      };
      const rowsBefore = (await runRows()).length;
      const recorder = await recordStatements(t.adapter, dialect);
      let planned: Answer;
      try {
        planned = await serve({ ...call, dryRun: true }, tokens.ada);
      } finally {
        recorder.uninstall();
      }
      expect(planned.status).toBe(200);
      expect(planned.body).toMatchObject({ status: "planned" });
      // The door was reached: its reads went through the recorder.
      expect(recorder.statements.length).toBeGreaterThan(0);
      expect(recorder.statements.filter(s => WRITES.test(s))).toEqual([]);
      expect((await runRows()).length).toBe(rowsBefore);
      expect(fixtures.create.run).not.toHaveBeenCalled();

      // The control: the same call run for real writes, as the recorder sees.
      const live = await recordStatements(t.adapter, dialect);
      try {
        expect((await serve(call, tokens.ada)).status).toBe(200);
      } finally {
        live.uninstall();
      }
      expect(
        live.statements.filter(s => WRITES.test(s)).length
      ).toBeGreaterThan(0);
    });
  });
}
