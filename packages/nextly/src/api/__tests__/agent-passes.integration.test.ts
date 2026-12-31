/**
 * Agent passes on every configured dialect: made from a person's command
 * line sign-in through the real route, kept in the site's own database, and
 * used at the command door with its real checks.
 *
 * - A pass is made only from a person's own sign-in. Its record says it is
 *   an agent pass, for which agent, for whom, for which door, on which
 *   machine and from which sign-in, and that it ends 4 hours after it was
 *   made. An agent that gives no name is "an agent".
 * - Every call one pass makes is one agent session: the Activity rows of its
 *   calls carry the pass as their session, and a second pass is another.
 * - No pass is made while AI access is Off, nor while `NEXTLY_AI=off` or the
 *   config's `ai: "off"` holds it there, even with the stored setting at
 *   Full; the refusal names the switch, and nothing is stored.
 * - A pass is refused at the door on its next call once it has ended, been
 *   revoked, its sign-in has been signed out, or its person deactivated;
 *   each ran a read just before (the control).
 * - An act kept for a person is refused to an agent pass and to an API key,
 *   its code never called, at Full; the person's own sign-in runs it.
 * - A super-admin's agent reaches what the person reaches, and a collection
 *   closed to super-admin stays closed to it.
 *
 * What separates a correct implementation from a plausible broken one: a
 * pass minted while the lock holds a stored Full, a pass made from a pass, a
 * lifetime that is not the pass's own, a session per call rather than per
 * pass, a revocation or deactivation read only when the token runs out, a
 * person-only act refused to passes but not to keys (or to the person too),
 * and a super-admin's agent let past a closed collection.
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
import { cliSignInRequestStore } from "../../auth/cli-sign-in/database-store";
import { createCliSignInService } from "../../auth/cli-sign-in/service";
import { requireApiKeyAuth } from "../../auth/middleware";
import { RateLimiter } from "../../auth/middleware/rate-limiter";
import { SlidingWindowMemoryStore } from "../../auth/middleware/sliding-window-store";
import {
  account,
  deactivate,
  makeSuperAdmin,
  minute,
} from "../../cli/__tests__/helpers/local-people";
import { defineCollection, text } from "../../config";
import {
  giveRole,
  role,
} from "../../domains/workflows/__tests__/helpers/step-harness";
import type { AIAccessLevel } from "../../domains/ai/ai-contract";
import { forgetAILock, recordAILock } from "../../domains/ai/ai-switch";
import { AI_ACCESS_META_KEY } from "../../domains/command-door/ai-access-level";
import { effectiveAIAccessLevel } from "../../domains/command-door/ai-access-setting";
import { memoryChangeLimit } from "../../domains/agent-access/limits/__tests__/helpers/memory-change-limit";
import { createCommandDoorLimits } from "../../domains/limits/command-door-limits";
import { createMemoryLimitStore } from "../../domains/limits/memory-limit-store";
import { MetaService } from "../../domains/meta/services/meta-service";
import { NextlyError } from "../../errors/nextly-error";
import type {
  OperationContext,
  OperationRunContext,
} from "../../operations/definition";
import {
  readOperation,
  writeOperation,
} from "../../operations/__tests__/fixtures";
import { assembleOperationList } from "../../operations/list";
import { OPERATION_RUN_ACTIVITY_COLLECTION } from "../../operations/run/activity";
import { rateLimitClient } from "../../plugins/routes/route-options";
import {
  createTestNextly,
  getConfiguredTestDialects,
  type TestNextly,
} from "../../plugins/test-nextly";
import { CLI_CREDENTIALS_TABLE } from "../../schemas/cli-credentials";
import { consoleLogger } from "../../shared/types";
import { createCliSignInHandlers, dispatchCliSignIn } from "../cli-sign-in";
import {
  CURRENT_PROTOCOL_VERSION,
  PROTOCOL_VERSION_HEADER,
} from "../command-door/discovery/protocol";
import { siteActorFor } from "../command-door/site-actor";
import { commandDoorSiteReads } from "../command-door/site-state";
import { createCommandDoor } from "../command-door/route";

const SITE = "http://localhost";
const SECRET = process.env.NEXTLY_SECRET ?? "";
const HOUR_MS = 60 * 60 * 1000;

/** An open collection, and one closed to super-admin, of this suite's own. */
const POSTS = "agent-pass-posts";
const CLOSED = "agent-pass-closed";

const COLLECTIONS = [
  defineCollection({
    slug: POSTS,
    dbName: "agp_posts",
    fields: [text({ name: "title" })],
  }),
  defineCollection({
    slug: CLOSED,
    dbName: "agp_closed",
    closedToSuperAdmin: true,
    fields: [text({ name: "title" })],
  }),
];

interface Answer {
  status: number;
  body: Record<string, unknown>;
}

/** The error code of an answer, or undefined for one that is not an error. */
function codeOf(answer: Answer): string | undefined {
  return (answer.body.error as { code?: string } | undefined)?.code;
}

/** The Direct API the door handed an operation, as the person it acts for. */
function nextlyOf(context: OperationContext) {
  if (context.site === null) throw new Error("the door gave no site data");
  return context.site.nextly;
}

/** A read of one collection's titles, through the door's handle. */
function titlesOf(slug: string) {
  return readOperation({
    id: `${slug}.titles`,
    command: [slug, "titles"],
    input: z.object({}),
    output: z.object({ titles: z.array(z.unknown()) }),
    examples: [{ summary: "Every title", input: {} }],
    permission: { kind: "permission", name: `read-${slug}` },
    run: vi.fn(async (context: OperationRunContext) => {
      const found = await nextlyOf(context).find({ collection: slug });
      return {
        titles: (found.items as Record<string, unknown>[]).map(
          entry => entry.title
        ),
      };
    }),
  });
}

/** An act kept for a person, at the level an agent at Full may run. */
const approve = writeOperation({
  id: `${POSTS}.approve`,
  command: [POSTS, "approve"],
  input: z.object({}),
  output: z.object({ approved: z.boolean() }),
  examples: [{ summary: "Approve", input: {} }],
  permission: { kind: "permission", name: `update-${POSTS}` },
  personOnly: true,
  run: vi.fn(() => Promise.resolve({ approved: true })),
});

const readPosts = titlesOf(POSTS);
const readClosed = titlesOf(CLOSED);

for (const dialect of getConfiguredTestDialects()) {
  describe(`agent passes — ${dialect}`, () => {
    let t: TestNextly;
    let meta: MetaService;
    let credentials: CliCredentialService;
    let door: (req: Request, params: readonly string[]) => Promise<Response>;
    let handlers: ReturnType<typeof createCliSignInHandlers>;
    let keyToken: string;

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

    /** A command line sign-in for `userId`, as the sign-in flow makes one. */
    async function signIn(userId: string): Promise<string> {
      const made = await credentials.signIn({ userId, machine: "laptop" });
      if (!made.ok) throw new Error(`sign-in refused: ${made.reason}`);
      return made.accessToken;
    }

    /** Ask the sign-in route for an agent pass with `bearer`. */
    async function askForPass(
      bearer: string,
      body: Record<string, unknown> = {}
    ): Promise<Answer> {
      const response = await dispatchCliSignIn(
        handlers,
        new Request(`${SITE}/api/cli-sign-in/agent-pass`, {
          method: "POST",
          headers: {
            authorization: `Bearer ${bearer}`,
            "content-type": "application/json",
          },
          body: JSON.stringify(body),
        }),
        "issueAgentPass",
        {}
      );
      return {
        status: response.status,
        body: (await response.json()) as Record<string, unknown>,
      };
    }

    /** A pass made through the route, or a failure naming its answer. */
    async function passFor(
      bearer: string,
      body: Record<string, unknown> = {}
    ): Promise<{ credentialId: string; accessToken: string }> {
      const answer = await askForPass(bearer, body);
      if (answer.status !== 201) {
        throw new Error(`pass refused: ${JSON.stringify(answer.body)}`);
      }
      return (
        answer.body as { item: { credentialId: string; accessToken: string } }
      ).item;
    }

    /** Call the command door with `token`. */
    async function serve(body: unknown, token: string): Promise<Answer> {
      const response = await door(
        new Request(`${SITE}/api/command`, {
          method: "POST",
          headers: {
            authorization: `Bearer ${token}`,
            "content-type": "application/json",
            [PROTOCOL_VERSION_HEADER]: String(CURRENT_PROTOCOL_VERSION),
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

    const readCall = { operation: readPosts.id, input: {} };

    /** The stored rows of the credentials table, every column. */
    async function storedCredential(
      id: string
    ): Promise<Record<string, unknown> | undefined> {
      const rows = await t.adapter.select<Record<string, unknown>>(
        CLI_CREDENTIALS_TABLE,
        { where: { and: [{ column: "id", op: "=", value: id }] } }
      );
      return rows[0];
    }

    async function passCount(): Promise<number> {
      const rows = await t.adapter.select<{ purpose: string }>(
        CLI_CREDENTIALS_TABLE,
        {}
      );
      return rows.filter(row => row.purpose === "agent-pass").length;
    }

    beforeAll(async () => {
      recordAILock({ environment: {} });
      t = await createTestNextly({ dialect, collections: COLLECTIONS });
      meta = new MetaService(t.adapter, consoleLogger);
      // Ada, a super-admin; Bo and Cy may read the posts, so each call
      // before a refusal below runs.
      await account(t, "ada", "Ada", minute(1));
      await makeSuperAdmin(t, "ada");
      const reader = await role(t, "agent-pass-reader", [["read", POSTS]]);
      for (const [id, name, at] of [
        ["bo", "Bo", 2],
        ["cy", "Cy", 3],
      ] as const) {
        await account(t, id, name, minute(at));
        await giveRole(t, id, reader);
      }
      const trusted = t.nextly;
      await trusted.create({ collection: POSTS, data: { title: "Spring" } });
      await trusted.create({
        collection: CLOSED,
        data: { title: "Sealed record" },
      });

      credentials = createCliCredentialService({
        store: cliCredentialStore(t.adapter),
        secret: SECRET,
      });
      handlers = createCliSignInHandlers(async () => ({
        signIns: createCliSignInService({
          store: cliSignInRequestStore(t.adapter),
          credentials,
          secret: SECRET,
          phoneSignInAllowed: () => true,
        }),
        credentials,
        auditLog: { write: async () => {} },
        codeEntryLimiter: new RateLimiter(new SlidingWindowMemoryStore()),
        proxyTrust: { trustProxy: false, trustedProxyIps: [] },
        placeSources: { vercel: false, cloudflare: false },
        allowedOrigins: [],
        authenticate: () => Promise.reject(NextlyError.authRequired()),
        afterLogin: async () => {},
        // Read from the site's own setting and lock, as the live route reads it.
        aiAccess: () => effectiveAIAccessLevel(meta),
      }));

      // A full-access key Ada made: it holds her super-admin authority.
      const apiKeys = t.getService("apiKeyService") as unknown as {
        createApiKey: (
          userId: string,
          input: { name: string; tokenType: string; expiresIn: string }
        ) => Promise<{ key: string }>;
      };
      keyToken = (
        await apiKeys.createApiKey("ada", {
          name: "full",
          tokenType: "full-access",
          expiresIn: "unlimited",
        })
      ).key;

      const list = await assembleOperationList({
        core: [readPosts, readClosed, approve],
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
            clientAddress: () => "203.0.113.7",
            clientOf: rateLimitClient,
          }),
          operations: () => Promise.resolve(list),
          actorFor: siteActorFor(t.adapter),
          // The site's own run record, as the live door is handed it.
          runs: () => t.getService("dataRuns"),
          // The site's environment, held state and schema version, as the live door reads them.
          siteState: commandDoorSiteReads,
          phoneSignInAllowed: () => true,
        })
      );
    }, 180_000);

    afterAll(async () => {
      await t?.destroy();
      forgetAILock();
    });

    beforeEach(async () => {
      recordAILock({ environment: {} });
      await storeLevel("full");
      vi.clearAllMocks();
    });

    afterEach(() => {
      vi.useRealTimers();
      forgetAILock();
    });

    it("makes a pass from a person's sign-in whose record names it, its agent, person, door and machine, ending 4 hours on", async () => {
      const signInToken = await signIn("ada");
      const signIn_ = await credentials.verify(signInToken, "command");
      if (!signIn_.ok) throw new Error("sign-in unverified");

      const answer = await askForPass(signInToken, {
        agentName: "Claude Code",
        machine: "build-box",
      });
      expect(answer.status).toBe(201);
      // A stored credential made: the mutation envelope, `{ message, item }`.
      expect(answer.body).toEqual({
        message: expect.any(String),
        item: expect.objectContaining({
          kind: "agent-pass",
          agentName: "Claude Code",
          machine: "build-box",
        }),
      });
      const issued = (
        answer.body as {
          item: {
            credentialId: string;
            accessToken: string;
            expiresAt: string;
          };
        }
      ).item;

      const row = await storedCredential(issued.credentialId);
      expect(row).toMatchObject({
        purpose: "agent-pass",
        userId: "ada",
        agentName: "Claude Code",
        door: "command",
        machine: "build-box",
        parentId: signIn_.credential.credentialId,
        familyId: signIn_.credential.credentialId,
        refreshTokenHash: null,
        revokedAt: null,
      });
      expect(Number(row?.endsAt) - Number(row?.createdAt)).toBe(4 * HOUR_MS);
      // The token ends with the pass, to the whole second it is signed in.
      const tokenEnds = new Date(issued.expiresAt).getTime();
      expect(tokenEnds).toBeLessThanOrEqual(Number(row?.endsAt));
      expect(Number(row?.endsAt) - tokenEnds).toBeLessThan(1000);
      // The row holds no token.
      expect(JSON.stringify(row)).not.toContain(issued.accessToken);

      // A pass can't make another.
      const fromPass = await askForPass(issued.accessToken);
      expect(fromPass.status).toBe(403);
    });

    it('counts every call of one pass as one agent session, names an unnamed agent "an agent", and a new pass starts another session', async () => {
      const signInToken = await signIn("ada");
      const first = await passFor(signInToken);
      const second = await passFor(signInToken, { agentName: "Claude Code" });
      expect((await storedCredential(first.credentialId))?.agentName).toBe(
        null
      );

      for (const token of [
        first.accessToken,
        first.accessToken,
        second.accessToken,
      ]) {
        expect((await serve(readCall, token)).status).toBe(200);
      }
      // The read has no order, and MySQL returns rows of equal standing in
      // either order, so this test's rows are picked by the two passes'
      // credentials and compared sorted. Sorting keeps the counts: two calls
      // of the first pass must stay one session, and the second its own.
      const ours = new Set([first.credentialId, second.credentialId]);
      const sorted = (list: Array<Array<string | null>>) =>
        [...list].sort((a, b) =>
          JSON.stringify(a).localeCompare(JSON.stringify(b))
        );
      const rows = (
        await t.adapter.select<{
          collection: string;
          agentName: string | null;
          agentSessionId: string | null;
          credentialId: string | null;
        }>("activity_log")
      ).filter(
        row =>
          row.collection === OPERATION_RUN_ACTIVITY_COLLECTION &&
          row.credentialId !== null &&
          ours.has(row.credentialId)
      );
      expect(
        sorted(
          rows.map(row => [row.agentName, row.agentSessionId, row.credentialId])
        )
      ).toEqual(
        sorted([
          ["an agent", first.credentialId, first.credentialId],
          ["an agent", first.credentialId, first.credentialId],
          ["Claude Code", second.credentialId, second.credentialId],
        ])
      );
    });

    it.each([
      ["the setting is Off", "off", {}],
      [
        "NEXTLY_AI=off holds a stored Full at Off",
        "full",
        { NEXTLY_AI: "off" },
      ],
    ] as const)(
      "makes no pass while %s, naming the switch",
      async (_case, level, environment) => {
        const signInToken = await signIn("bo");
        await storeLevel(level);
        recordAILock({ environment });
        const before = await passCount();
        const answer = await askForPass(signInToken, {
          agentName: "Claude Code",
        });
        expect(answer.status).toBe(403);
        expect(codeOf(answer)).toBe("AGENT_PASS_AI_ACCESS_OFF");
        expect((answer.body.error as { message: string }).message).toContain(
          level === "off" ? "Settings › AI › Access" : "`NEXTLY_AI=off`"
        );
        expect(await passCount()).toBe(before);
      }
    );

    it('makes no pass while the config\'s ai: "off" holds a stored Full at Off, and makes one once the lock is gone', async () => {
      const signInToken = await signIn("bo");
      recordAILock({ environment: {}, configuration: true });
      const locked = await askForPass(signInToken);
      expect(codeOf(locked)).toBe("AGENT_PASS_AI_ACCESS_OFF");
      expect((locked.body.error as { message: string }).message).toContain(
        '`ai: "off"`'
      );
      // The control: the stored Full is in force again without the lock.
      recordAILock({ environment: {} });
      expect((await askForPass(signInToken)).status).toBe(201);
    });

    it("refuses a pass once it has ended", async () => {
      const pass = await passFor(await signIn("bo"));
      expect((await serve(readCall, pass.accessToken)).status).toBe(200);
      vi.useFakeTimers({ toFake: ["Date"] });
      vi.setSystemTime(Date.now() + 4 * HOUR_MS + 1000);
      const ended = await serve(readCall, pass.accessToken);
      expect(ended.status).toBe(401);
    });

    it("refuses a pass once it is revoked, and leaves its sign-in's other passes standing", async () => {
      const signInToken = await signIn("bo");
      const pass = await passFor(signInToken);
      const other = await passFor(signInToken);
      expect((await serve(readCall, pass.accessToken)).status).toBe(200);
      await credentials.revoke(
        { credentialId: pass.credentialId, userId: "bo" },
        "revoked"
      );
      expect((await serve(readCall, pass.accessToken)).status).toBe(401);
      expect((await serve(readCall, other.accessToken)).status).toBe(200);
    });

    it("refuses a pass once its person signs the command line out", async () => {
      const signInToken = await signIn("bo");
      const pass = await passFor(signInToken);
      expect((await serve(readCall, pass.accessToken)).status).toBe(200);
      const signedOut = await dispatchCliSignIn(
        handlers,
        new Request(`${SITE}/api/cli-sign-in/sign-out`, {
          method: "POST",
          headers: { authorization: `Bearer ${signInToken}` },
        }),
        "signOutCli",
        {}
      );
      expect(signedOut.status).toBe(200);
      expect((await serve(readCall, pass.accessToken)).status).toBe(401);
    });

    it("refuses a pass once its person is deactivated", async () => {
      const pass = await passFor(await signIn("cy"));
      expect((await serve(readCall, pass.accessToken)).status).toBe(200);
      await deactivate(t, "cy");
      expect((await serve(readCall, pass.accessToken)).status).toBe(401);
    });

    it("refuses an act kept for a person to an agent pass and an API key, and runs it for the person's own sign-in", async () => {
      const signInToken = await signIn("ada");
      const pass = await passFor(signInToken, { agentName: "Claude Code" });
      const call = { operation: approve.id, input: {} };
      for (const token of [pass.accessToken, keyToken]) {
        const refused = await serve(call, token);
        expect(refused.status).toBe(403);
        expect(codeOf(refused)).toBe("OPERATION_KEPT_FOR_PERSON");
      }
      expect(approve.run).not.toHaveBeenCalled();
      // The control: Ada herself runs it.
      const ran = await serve(call, signInToken);
      expect(ran.status).toBe(200);
      expect(approve.run).toHaveBeenCalledTimes(1);
    });

    it("gives a super-admin's agent the person's reach, with a collection closed to super-admin still closed", async () => {
      const pass = await passFor(await signIn("ada"));
      const open = await serve(readCall, pass.accessToken);
      expect(open.status).toBe(200);
      expect(open.body).toMatchObject({ result: { titles: ["Spring"] } });

      const closed = await serve(
        { operation: readClosed.id, input: {} },
        pass.accessToken
      );
      expect(JSON.stringify(closed.body)).not.toContain("Sealed record");
      if (closed.status === 200) {
        expect(closed.body).toMatchObject({ result: { titles: [] } });
      } else {
        expect(closed.status).toBe(403);
      }
      // The entry is there: trusted code reads it.
      const stored = await t.nextly.find({ collection: CLOSED });
      expect(stored.items).toHaveLength(1);
    });
  });
}
