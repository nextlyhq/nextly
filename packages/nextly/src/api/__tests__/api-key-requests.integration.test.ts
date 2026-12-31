/**
 * An agent asks for an API key (`api-keys.request`) through the command door and its person
 * approves it on the approval page, on every configured dialect, over real CLI credentials, real
 * sessions, the site's key service, its security log and its approval requests.
 *
 * - On staging, where the policy alone would let an agent's critical run go ahead, the request is
 *   held for the page (202), and no key is made until it is approved. With AI access Off (the door
 *   shut) or above the level agents may run, it is refused, not held. A run of it that is no page
 *   decision's is refused, and makes no key row.
 * - Approved, the key is made once: the person's own, marked as an agent's, ending 30 days after
 *   it is made. The decision's answer holds the key exactly once, inside its item, and is never
 *   cached; the stored request row, the door's answer, `approvals get` and the log of the run
 *   never hold it.
 * - The key's security row names the person as who made it, the agent as who asked, and the
 *   request it ran under.
 * - A request holding a key's hand-over beside anything else is refused where it is stored.
 * - A key made whose run could not be saved is lost: the answer and a read after it hold no key.
 * - Another admin is told the request isn't theirs, and can't decide it.
 * - On a database `nextly migrate` has not given the agent mark, the request is refused while
 *   planning, naming `nextly migrate`, and nothing is made.
 * - A request made with an API key, a plain full-access one or an agent's at Full, is refused
 *   before anything is planned, under the code that says only a sign-in and its passes ask, and
 *   nothing is stored or made.
 * - A key made but not read back is revoked at once; one that could not be revoked either ends
 *   the request as a lost hand-over, the key left to find and revoke.
 * - A person holding create-api-keys and nothing more approves their agent's request, and the key
 *   may do only that.
 *
 * What separates a correct build from a plausible broken one: a hold that only happens on
 * production (the staging request would make the key at once), a refusal turned into a request
 * (AI access Off would answer 202), a secret carried in the result (it would be in the row, the
 * door's answer and `approvals get`), a secret answered on a run that was not saved (the lost
 * run's answer would hold it), and a key recorded as made by no one or by the agent.
 */
process.env.NEXTLY_SECRET =
  process.env.NEXTLY_SECRET ??
  "test-secret-must-be-at-least-32-characters-long!!";

import { eq } from "drizzle-orm";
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
import { ApprovalRequests } from "../../domains/agent-access/approvals/approval-requests";
import {
  approvalLongRuns,
  approvalRunKind,
} from "../../domains/agent-access/approvals/approval-run-kind";
import type { ApprovedRunDeps } from "../../domains/agent-access/approvals/run-approved";
import type { ApprovalItem } from "../../domains/agent-access/approvals/types";
import type { AIAccessLevel } from "../../domains/ai/ai-contract";
import { forgetAILock, recordAILock } from "../../domains/ai/ai-switch";
import { grantTo } from "../../__tests__/fixtures/permission-holders";
import { securityRows } from "../../domains/audit/__tests__/security-rows-fixture";
import type { ApiKeyService } from "../../domains/auth/services/api-key-service";
import { AI_ACCESS_META_KEY } from "../../domains/command-door/ai-access-level";
import { effectiveAIAccessLevel } from "../../domains/command-door/ai-access-setting";
import { heldRunEffects } from "../../domains/data/held-effects/end-held-run";
import { DataRuns } from "../../domains/data/runs/data-runs";
import { RunKindRegistry } from "../../domains/data/runs/run-kinds";
import { memoryChangeLimit } from "../../domains/agent-access/limits/__tests__/helpers/memory-change-limit";
import { createCommandDoorLimits } from "../../domains/limits/command-door-limits";
import { createMemoryLimitStore } from "../../domains/limits/memory-limit-store";
import type { SiteEnvironment } from "../../domains/environments/environments";
import { MetaService } from "../../domains/meta/services/meta-service";
import {
  getNextlyLogger,
  setNextlyLogger,
  type NextlyLogger,
} from "../../observability/logger";
import { API_KEYS_OPERATIONS } from "../../operations/core/api-keys";
import { APPROVALS_OPERATIONS } from "../../operations/core/approvals";
import {
  assembleOperationList,
  type OperationList,
} from "../../operations/list";
import { rateLimitClient } from "../../plugins/routes/route-options";
import {
  createTestNextly,
  getConfiguredTestDialects,
  type TestNextly,
} from "../../plugins/test-nextly";
import { apiKeyTables } from "../../schemas/api-keys";
import { APPROVAL_REQUESTS_TABLE } from "../../schemas/approval-requests/table-name";
import { consoleLogger } from "../../shared/types";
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
const DAY = 24 * 60 * 60 * 1000;
/** Every key the site issues starts so; no answer but the decision's may hold one. */
const KEY_SHAPE = /nx_live_[0-9a-f]{24}_[A-Za-z0-9_-]+/;

interface Answer {
  status: number;
  text: string;
  body: Record<string, unknown>;
  cache: string | null;
}

async function answerOf(response: Response): Promise<Answer> {
  const text = await response.text();
  return {
    status: response.status,
    text,
    body: JSON.parse(text) as Record<string, unknown>,
    cache: response.headers.get("cache-control"),
  };
}

function codeOf(answer: Answer): string | undefined {
  return (answer.body.error as { code?: string } | undefined)?.code;
}

/** How many times `needle` appears in `text`. */
function timesIn(text: string, needle: string): number {
  return text.split(needle).length - 1;
}

interface SelectAllDb {
  select: () => {
    from: (table: unknown) => {
      where: (condition: unknown) => Promise<Record<string, unknown>[]>;
    };
  };
}

for (const dialect of getConfiguredTestDialects()) {
  describe(`an agent's request for an API key — ${dialect}`, () => {
    let t: TestNextly;
    let meta: MetaService;
    let credentials: CliCredentialService;
    let requests: ApprovalRequests;
    let deps: ApprovedRunDeps;
    let list: OperationList;
    let environment: SiteEnvironment = "staging";
    let door: (req: Request, params: readonly string[]) => Promise<Response>;
    let page: ReturnType<typeof createApprovalPageHandlers>;
    const tokens: Record<string, string> = {};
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

    /** A sign-in for `who`, and an agent pass made from it. */
    async function signIn(who: string): Promise<void> {
      const made = await credentials.signIn({ userId: who, machine: null });
      if (!made.ok) throw new Error(`sign-in refused: ${made.reason}`);
      const verified = await credentials.verify(made.accessToken, "command");
      if (!verified.ok) throw new Error("sign-in unverified");
      const issued = await credentials.issueAgentPass({
        from: verified.credential,
        agentName: "Build agent",
        machine: null,
      });
      if (!issued.ok) throw new Error(`pass refused: ${issued.reason}`);
      tokens[`${who}-pass`] = issued.accessToken;
    }

    /** A call of `operation` through the command door as `token`. */
    async function call(
      operation: string,
      input: unknown,
      token: string,
      dryRun = false
    ): Promise<Answer> {
      return answerOf(
        await door(
          new Request(`${SITE}/api/command`, {
            method: "POST",
            headers: {
              authorization: `Bearer ${token}`,
              "content-type": "application/json",
              "nextly-protocol-version": "1",
            },
            body: JSON.stringify({
              operation,
              input,
              ...(dryRun ? { dryRun: true } : {}),
            }),
          }),
          ["command"]
        )
      );
    }

    /** Ada's agent pass asks for a read-only key named `name`: the door's answer. */
    function ask(name: string): Promise<Answer> {
      return call(
        "api-keys.request",
        { name, tokenType: "read-only" },
        tokens["ada-pass"]
      );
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
      approve: boolean
    ): Promise<Answer> {
      return answerOf(
        await page.decideApproval(
          new Request(`${SITE}/api/approvals/${id}/decision`, {
            method: "POST",
            headers: {
              cookie: sessions[who],
              origin: SITE,
              "content-type": "application/json",
            },
            body: JSON.stringify({ approve }),
          }),
          id
        )
      );
    }

    /** Ada's keys, as stored. */
    async function keysOfAda(): Promise<Record<string, unknown>[]> {
      const { apiKeys } = apiKeyTables(t.adapter.dialect);
      return (t.adapter.getDrizzle() as unknown as SelectAllDb)
        .select()
        .from(apiKeys)
        .where(eq(apiKeys.userId, "ada"));
    }

    /** Every request as stored, by id. */
    function storedRows(): Promise<{ id: string }[]> {
      return t.adapter.select<{ id: string }>(APPROVAL_REQUESTS_TABLE, {
        columns: ["id"],
      });
    }

    /** The request `id` as stored, every column. */
    async function storedRow(id: string): Promise<Record<string, unknown>> {
      const [row] = await t.adapter.select<Record<string, unknown>>(
        APPROVAL_REQUESTS_TABLE,
        { where: { and: [{ column: "id", op: "=", value: id }] } }
      );
      return row;
    }

    beforeAll(async () => {
      recordAILock({ environment: {} });
      t = await createTestNextly({ dialect });
      meta = new MetaService(t.adapter, consoleLogger);
      await account(t, "ada", "Ada", minute(1));
      await makeSuperAdmin(t, "ada");
      await account(t, "ed", "Ed", minute(2));
      await makeSuperAdmin(t, "ed");
      credentials = createCliCredentialService({
        store: cliCredentialStore(t.adapter),
        secret: SECRET,
      });
      await signIn("ada");
      for (const who of ["ada", "ed"]) sessions[who] = await sessionOf(who);

      list = await assembleOperationList({
        core: [...API_KEYS_OPERATIONS, ...APPROVALS_OPERATIONS],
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
      deps = {
        ...approvedRunDepsOn({
          adapter: t.adapter,
          meta,
          operations: () => Promise.resolve(list),
          actorFor: siteActorFor(t.adapter),
          siteState: { environment: () => Promise.resolve(environment) },
          runs: () => dataRuns,
        }),
        requests,
        longRuns: () => approvalLongRuns(() => dataRuns),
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
            environment: () => Promise.resolve(environment),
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
            placeSources: { vercel: false, cloudflare: false },
          }),
      });
    }, 180_000);

    afterAll(async () => {
      await t?.destroy();
      forgetAILock();
    });

    beforeEach(async () => {
      recordAILock({ environment: {} });
      environment = "staging";
      await storeLevel("full");
    });

    afterEach(() => {
      vi.restoreAllMocks();
      forgetAILock();
    });

    it("on staging, holds an agent pass's request for the approval page and makes no key", async () => {
      const before = (await keysOfAda()).length;

      const held = await ask("Held on staging");

      expect(held.status, held.text).toBe(202);
      expect(held.body).toMatchObject({
        operation: "api-keys.request",
        status: "held",
        approval: { state: "waiting" },
      });
      expect((await keysOfAda()).length).toBe(before);
    });

    it("on staging with AI access Off, refuses the request rather than holding it", async () => {
      await storeLevel("off");
      const before = (await storedRows()).length;

      const refused = await ask("Asked while Off");

      // Off shuts the command door itself, before any run is asked about.
      expect(refused.status).toBe(404);
      expect(refused.text).not.toContain('"approval"');
      expect((await storedRows()).length).toBe(before);
    });

    it("on staging above what the AI access level lets agents run, keeps the policy's refusal rather than holding it", async () => {
      // The door is open at Drafts, and the policy refuses a critical run of an agent.
      await storeLevel("drafts");
      const before = (await storedRows()).length;

      const refused = await ask("Asked at Drafts");

      expect(refused.status).toBe(403);
      expect(codeOf(refused)).toBe("AI_ACCESS_LEVEL_EXCEEDED");
      expect((await storedRows()).length).toBe(before);
    });

    it("refuses a run that is no page decision's, before any key row is made", async () => {
      const before = (await keysOfAda()).length;
      // Through the run path itself, with rules that let it go ahead: only the
      // precondition stands between this run and a key.
      const actor = await siteActorFor(t.adapter)({
        kind: "cli",
        credential: await verifiedOf("ada-pass"),
      });
      const outcome = await list.run(
        {
          operation: "api-keys.request",
          input: { name: "Not from the page", tokenType: "read-only" },
          door: "site",
          caller: actor.caller,
        },
        {
          approval: { decide: () => Promise.resolve({ kind: "run" }) },
          activity: actor.activity,
          site: actor.site,
          ...(actor.apiKeys === undefined ? {} : { apiKeys: actor.apiKeys }),
        }
      );

      expect(outcome.status).toBe("refused");
      expect((outcome.error as { code?: string }).code).toBe(
        "OPERATION_PAGE_ONLY"
      );
      expect((await keysOfAda()).length).toBe(before);
    });

    it("approved, makes Ada's agent key and answers it exactly once; the row, the door's answer, approvals get and the log never hold it", async () => {
      // Every line the site logs while the request is planned, held, decided and run.
      const logged: unknown[] = [];
      const before = getNextlyLogger();
      const capture = (entry: object) => void logged.push(entry);
      const into: NextlyLogger = {
        error: capture,
        warn: capture,
        info: capture,
        debug: capture,
      };
      const printed: unknown[] = [];
      for (const level of ["log", "info", "warn", "error", "debug"] as const) {
        vi.spyOn(console, level).mockImplementation((...args: unknown[]) => {
          printed.push(args);
        });
      }
      setNextlyLogger(into);
      const { held, planned, id, approved } = await (async () => {
        try {
          // The control: the capture sees what the site logs.
          getNextlyLogger().warn({ kind: "capture-control" });
          // The plan alone, as a dry run asks for it, then the request held for the page.
          const planned = await call(
            "api-keys.request",
            { name: "Deploy bot", tokenType: "read-only" },
            tokens["ada-pass"],
            true
          );
          const held = await ask("Deploy bot");
          const id = (held.body.approval as { id: string }).id;
          return { held, planned, id, approved: await decide(id, "ada", true) };
        } finally {
          setNextlyLogger(before);
        }
      })();

      expect(planned.status, planned.text).toBeLessThan(500);
      expect(held.status, held.text).toBe(202);
      expect(approved.status, approved.text).toBe(200);
      expect(approved.cache).toContain("no-store");
      const item = approved.body.item as {
        state: string;
        handOver?: { key: string };
        result: { result: Record<string, unknown> }[];
      };
      expect(item.state).toBe("ran");
      const key = item.handOver?.key ?? "";
      expect(key).toMatch(KEY_SHAPE);
      expect(timesIn(approved.text, key)).toBe(1);

      // The key: Ada's own, marked as an agent's, ending 30 days after it was made.
      const [made] = (await keysOfAda()).filter(
        row => row.name === "Deploy bot"
      );
      expect(made).toBeDefined();
      expect(Boolean(made.forAgent)).toBe(true);
      expect(Boolean(made.isActive)).toBe(true);
      const ends = new Date(made.expiresAt as string | number | Date).getTime();
      expect(Math.abs(ends - (Date.now() + 30 * DAY))).toBeLessThan(
        5 * 60 * 1000
      );
      expect(item.result[0]?.result).toEqual({
        id: made.id,
        prefix: made.keyPrefix,
        name: "Deploy bot",
        holder: "Ada",
      });

      // The stored row, the door's answer and the agent's own read hold no key.
      expect(JSON.stringify(await storedRow(id))).not.toContain(key);
      expect(held.text).not.toMatch(KEY_SHAPE);
      const got = await call("approvals.get", { id }, tokens["ada-pass"]);
      expect(got.status).toBe(200);
      expect(got.text).toContain(String(made.keyPrefix));
      expect(got.text).not.toContain(key);
      expect(got.text).not.toMatch(KEY_SHAPE);

      // Nor does anything the site logged or printed while it ran.
      expect(
        logged.some(
          entry => (entry as { kind?: unknown }).kind === "capture-control"
        )
      ).toBe(true);
      expect(JSON.stringify(logged)).not.toContain(key);
      expect(JSON.stringify(printed)).not.toContain(key);
    });

    it("records the key as made by Ada, asked for by her agent, under the request", async () => {
      const held = await ask("Recorded key");
      const id = (held.body.approval as { id: string }).id;
      expect((await decide(id, "ada", true)).status).toBe(200);
      const [made] = (await keysOfAda()).filter(
        row => row.name === "Recorded key"
      );

      const [row] = (await securityRows(t, ["api-key-created"])).filter(
        entry => entry.metadata?.apiKeyId === made.id
      );

      expect(row).toMatchObject({
        actorUserId: "ada",
        metadata: { forAgent: true, name: "Recorded key" },
      });
      expect(row.raw).toMatchObject({
        agentName: "Build agent",
        approvalRequestId: id,
        approvedByUserId: "ada",
        door: "command",
      });
    });

    it("refuses, where requests are stored, a key's hand-over held beside anything else", async () => {
      const item: ApprovalItem = {
        operation: "api-keys.request",
        command: ["api-keys", "request"],
        input: { name: "Two at once", tokenType: "read-only" },
        planId: "plan-1",
        fingerprint: "fingerprint-1",
        level: "critical",
        cannotBeUndone: false,
        group: "people-roles-and-keys",
        steps: ["Make a key"],
        summary: null,
        handsOver: true,
      };
      const verified = await verifiedOf("ada-pass");
      const hold = (items: ApprovalItem[]) =>
        requests.hold({
          caller: {
            kind: "agent-pass",
            credentialId: verified.credentialId,
            familyId: verified.familyId,
            personId: "ada",
            agentName: "Build agent",
            machine: null,
          },
          door: "site",
          environment: "staging",
          items,
        });

      await expect(
        hold([item, { ...item, fingerprint: "fingerprint-2" }])
      ).rejects.toMatchObject({ code: "INVALID_INPUT" });
      // The control: the same item alone is held.
      await expect(hold([item])).resolves.toMatchObject({ state: "waiting" });
    });

    it("treats a key whose run could not be saved as lost: no key in the answer or a read after it", async () => {
      const held = await ask("Lost key");
      const id = (held.body.approval as { id: string }).id;
      const save = requests.saveResults.bind(requests);
      let saves = 0;
      // The save marking the item started goes through; the one after the key was made is lost.
      vi.spyOn(requests, "saveResults").mockImplementation((row, results) => {
        saves += 1;
        return saves === 1 ? save(row, results) : Promise.resolve(false);
      });

      const approved = await decide(id, "ada", true);

      // The key was made, and the run never said so.
      expect(
        (await keysOfAda()).filter(row => row.name === "Lost key")
      ).toHaveLength(1);
      expect(approved.text).not.toMatch(KEY_SHAPE);
      expect(approved.text).not.toContain("handOver");
      vi.restoreAllMocks();
      const reread = await read(id, "ada");
      expect(reread.cache).toContain("no-store");
      expect(reread.text).not.toMatch(KEY_SHAPE);
      expect(
        (reread.body.operations as { handsOver?: boolean }[])[0]?.handsOver
      ).toBe(true);
    });

    /** Ada's key, made as the key routes make one, for the door to be called with. */
    async function keyOfAda(
      name: string,
      more: { forAgent?: boolean; expiresIn?: "30d" | "unlimited" } = {}
    ): Promise<string> {
      const made = await keyService().createApiKey("ada", {
        name,
        tokenType: "full-access",
        expiresIn: more.expiresIn ?? "unlimited",
        ...(more.forAgent === undefined ? {} : { forAgent: more.forAgent }),
      });
      return made.key;
    }

    /** The site's key service, the one a run's keys are made through. */
    function keyService(): ApiKeyService {
      return t.getService("apiKeyService") as ApiKeyService;
    }

    it.each([
      ["a full-access API key holding create-api-keys", {}],
      [
        "an agent's full-access API key at AI access Full",
        { forAgent: true, expiresIn: "30d" } as const,
      ],
    ])(
      "refuses a request made with %s before anything is planned, saying who may ask, and makes nothing",
      async (_case, kind) => {
        const key = await keyOfAda(`Caller key ${Math.random()}`, kind);
        const keysBefore = (await keysOfAda()).length;
        const requestsBefore = (await storedRows()).length;

        const refused = await call(
          "api-keys.request",
          { name: "Asked with a key", tokenType: "read-only" },
          key
        );

        expect(refused.status, refused.text).toBeLessThan(500);
        expect(codeOf(refused), refused.text).toBe(
          "APPROVAL_REQUESTS_NEED_SIGN_IN"
        );
        expect((await keysOfAda()).length).toBe(keysBefore);
        expect((await storedRows()).length).toBe(requestsBefore);
      }
    );

    it("revokes a key it made but could not read back, and answers no key", async () => {
      const held = await ask("Unread key");
      const id = (held.body.approval as { id: string }).id;
      // The key's row is written; the read after it finds nothing.
      vi.spyOn(keyService(), "getApiKeyById").mockResolvedValueOnce(null);

      const approved = await decide(id, "ada", true);

      expect(approved.text).not.toMatch(KEY_SHAPE);
      expect(approved.text).not.toContain("handOver");
      const [made] = (await keysOfAda()).filter(
        row => row.name === "Unread key"
      );
      expect(made).toBeDefined();
      expect(Boolean(made.isActive)).toBe(false);
      expect((approved.body.item as { state: string }).state).toBe("failed");
    });

    it("ends as a lost hand-over a key it made and could neither read back nor revoke", async () => {
      const held = await ask("Unrevoked key");
      const id = (held.body.approval as { id: string }).id;
      vi.spyOn(keyService(), "getApiKeyById").mockResolvedValueOnce(null);
      vi.spyOn(keyService(), "revokeApiKey").mockRejectedValueOnce(
        new Error("the database went away")
      );

      const approved = await decide(id, "ada", true);

      expect(approved.text).not.toMatch(KEY_SHAPE);
      expect(approved.body.item).toMatchObject({
        state: "failed",
        errorCode: "APPROVAL_RUN_INTERRUPTED",
      });
      // The key may be live: it is there to find and revoke.
      const [made] = (await keysOfAda()).filter(
        row => row.name === "Unrevoked key"
      );
      expect(Boolean(made?.isActive)).toBe(true);
      vi.restoreAllMocks();
      const reread = await read(id, "ada");
      expect(reread.body.errorCode).toBe("APPROVAL_RUN_INTERRUPTED");
      expect(
        (reread.body.operations as { handsOver?: boolean }[])[0]?.handsOver
      ).toBe(true);
      expect(reread.text).not.toMatch(KEY_SHAPE);
    });

    it("lets a person who holds create-api-keys and nothing more approve their agent's request, and caps the key at their rights", async () => {
      await account(t, "bo", "Bo", minute(3));
      await grantTo(t, "bo", "create", ["api-keys"]);
      await signIn("bo");
      sessions.bo = await sessionOf("bo");

      const held = await call(
        "api-keys.request",
        { name: "Bo's bot", tokenType: "full-access" },
        tokens["bo-pass"]
      );
      expect(held.status, held.text).toBe(202);
      const id = (held.body.approval as { id: string }).id;
      // The plan names the key's rights in full: Bo's one permission.
      const asked = await read(id, "bo");
      expect(asked.text).toContain("create-api-keys (1 permission)");

      const approved = await decide(id, "bo", true);

      expect(approved.status, approved.text).toBe(200);
      const key =
        (approved.body.item as { handOver?: { key: string } }).handOver?.key ??
        "";
      expect(key).toMatch(KEY_SHAPE);
      const { apiKeys } = apiKeyTables(t.adapter.dialect);
      const [made] = await (t.adapter.getDrizzle() as unknown as SelectAllDb)
        .select()
        .from(apiKeys)
        .where(eq(apiKeys.userId, "bo"));
      expect(made).toMatchObject({
        name: "Bo's bot",
        tokenType: "full-access",
      });
      expect(Boolean(made?.forAgent)).toBe(true);
      // What the key may do, as a call made with it is judged: Bo's one permission, no more.
      const judged = await requireApiKeyAuth(
        new Request(`${SITE}/api/collections`, {
          headers: { authorization: `Bearer ${key}` },
        })
      );
      expect(judged).toMatchObject({
        userId: "bo",
        forAgent: true,
        keyHoldsSuperAdmin: false,
      });
      expect((judged as { permissions: string[] }).permissions).toEqual([
        "create-api-keys",
      ]);
    });

    it("tells another admin the request isn't theirs, and lets them decide nothing", async () => {
      const held = await ask("Not Ed's");
      const id = (held.body.approval as { id: string }).id;

      const theirs = await read(id, "ed");
      expect(theirs.status).toBe(200);
      expect(theirs.body).toEqual({ view: "not-you", signedInAs: "ed" });

      const decided = await decide(id, "ed", true);
      expect(decided.status).toBe(404);
      expect(
        (await keysOfAda()).filter(row => row.name === "Not Ed's")
      ).toHaveLength(0);
      expect((await read(id, "ada")).body).toMatchObject({ state: "waiting" });
    });

    // Last: it takes the mark away from the database, and puts it back after.
    it("on a database without the agent mark, refuses while planning, naming nextly migrate, and makes nothing", async () => {
      const column = dialect === "mysql" ? "`for_agent`" : '"for_agent"';
      const table = dialect === "mysql" ? "`api_keys`" : '"api_keys"';
      await t.adapter.executeQuery(
        `ALTER TABLE ${table} DROP COLUMN ${column}`
      );
      try {
        const refused = await ask("Before migrate");

        expect(refused.status).toBe(409);
        expect(codeOf(refused)).toBe("API_KEY_AGENT_MARK_NOT_MIGRATED");
        expect(refused.text).toContain("nextly migrate");
      } finally {
        const type =
          dialect === "sqlite"
            ? "integer NOT NULL DEFAULT 0"
            : "boolean NOT NULL DEFAULT false";
        await t.adapter.executeQuery(
          `ALTER TABLE ${table} ADD COLUMN ${column} ${type}`
        );
      }
      expect(
        (await keysOfAda()).filter(row => row.name === "Before migrate")
      ).toHaveLength(0);
    });

    /** The credential behind `who`'s token, as the door verifies it. */
    async function verifiedOf(who: string) {
      const verified = await credentials.verify(tokens[who], "command");
      if (!verified.ok) throw new Error(`${who} unverified`);
      return verified.credential;
    }
  });
}
