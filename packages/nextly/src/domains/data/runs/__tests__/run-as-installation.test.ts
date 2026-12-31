/**
 * Whose grants and credentials judge a run's starter where one process holds
 * two installations, each on its own database: the run's own, never those of
 * the one registered in the process.
 *
 * What separates a correct judgement from a plausible broken one: a person
 * admitted on what the other installation grants the same id, or stopped for
 * what it doesn't; a rule the other installation declares read for this one's
 * collection; a key taken for a super-admin's because its maker is one
 * elsewhere; a session, a sign-in, a pass or a key that ended here let go on
 * because it stands there, or stopped here because it ended there; an agent
 * held to the other installation's AI access; a run record first asked for
 * after the process moved on, built on whatever is registered by then; and a
 * stopped run explained in the other installation's Activity log.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  createTestDb,
  testLogger,
  type TestDb,
} from "../../../../__tests__/fixtures/db";
import { madeByAuthentication } from "../../../../auth/authenticated-caller";
import { apiKeyScopeFrom } from "../../../../auth/authenticated-scope";
import {
  cliCredentialStore,
  type CliCredentialRow,
} from "../../../../auth/cli-credentials/store";
import { resetSessionStandingForTests } from "../../../../auth/session/session-standing";
import { container, type Container } from "../../../../di/container";
import { registerJobServices } from "../../../../di/registrations/register-jobs";
import type { RegistrationContext } from "../../../../di/registrations/types";
import { NextlyError } from "../../../../errors";
import { passesRunHere } from "../../../../operations/long/drive";
import { definePlugin } from "../../../../plugins/plugin-context";
import { ActivityLogService } from "../../../../services/dashboard/activity-log-service";
import { clearInMemoryPermissionTiersForTests } from "../../../../services/lib/permissions";
import { forgetAILock, recordAILock } from "../../../ai/ai-switch";
import { ApiKeyService } from "../../../auth/services/api-key-service";
import { RBACAccessControlService } from "../../../auth/services/rbac-access-control-service";
import { AI_ACCESS_META_KEY } from "../../../command-door/ai-access-level";
import type { JobRegistry } from "../../../jobs/job-registry";
import { MetaService } from "../../../meta";
import { passJobOf } from "../data-run-job";
import type { DataRuns, StartDataRun } from "../data-runs";
import { liveRunAsReads, runAsResolver } from "../run-as";
import type { RunCredential } from "../run-credential";
import { defineRunKind } from "../run-kinds";

const NEEDS = { permissions: ["read-posts"] };

/** An admin session `u1` signed in with before their sessions were ever ended. */
const SESSION: RunCredential = { kind: "session", sessionEpoch: 0 };

/** One installation: its database, its services and its access rules. */
interface Installation {
  db: TestDb;
  keys: ApiKeyService;
  meta: MetaService;
  rules: RBACAccessControlService;
}

let own: Installation;
let other: Installation;
let setAside: Container;

/** An installation where `u1` is active and holds the role `held` names. */
async function installation(
  held: "reader" | "super-admin" | "nothing"
): Promise<Installation> {
  const db = await createTestDb();
  const { users, roles, permissions, rolePermissions, userRoles } = db.schema;
  await db.db
    .insert(users)
    .values({ id: "u1", email: "u1@example.com", isActive: true });
  await db.db.insert(permissions).values({
    id: "p1",
    name: "Read posts",
    slug: "read-posts",
    action: "read",
    resource: "posts",
  });
  await db.db.insert(roles).values([
    { id: "r1", name: "Reader", slug: "reader", level: 1 },
    { id: "r2", name: "Super admin", slug: "super-admin", level: 9 },
    { id: "r3", name: "Nothing", slug: "nothing", level: 0 },
  ]);
  await db.db
    .insert(rolePermissions)
    .values({ id: "rp1", roleId: "r1", permissionId: "p1" });
  const roleId = { reader: "r1", "super-admin": "r2", nothing: "r3" }[held];
  await db.db.insert(userRoles).values({ id: "ur1", userId: "u1", roleId });
  return {
    db,
    keys: new ApiKeyService(db.adapter, testLogger),
    meta: new MetaService(db.adapter, testLogger),
    rules: new RBACAccessControlService(),
  };
}

/** Makes `site` the installation the process's own lookups read. */
function register(site: Installation): void {
  container.registerSingleton("adapter", () => site.db.adapter);
  container.registerSingleton("apiKeyService", () => site.keys);
  container.registerSingleton("metaService", () => site.meta);
  container.registerSingleton("rbacAccessControlService", () => site.rules);
  container.registerSingleton(
    "activityLogService",
    () => new ActivityLogService(site.db.adapter, testLogger)
  );
  // Read as the job registry is built, for jobs no test here runs.
  for (const service of [
    "documentLockService",
    "webhookEndpointRegistry",
    "webhookRetentionDeps",
  ]) {
    container.registerSingleton(service, () => ({}));
  }
}

/** Judges `u1`, by what they started it with, for a run `site` holds. */
async function judged(site: Installation, credential: RunCredential = SESSION) {
  const answer = await runAsResolver(
    liveRunAsReads(site.db.adapter, {
      keys: site.keys,
      credentials: cliCredentialStore(site.db.adapter),
      meta: site.meta,
      rules: site.rules,
    })
  ).resolve({ startedBy: "u1", credential }, NEEDS);
  return answer.stands ? "stands" : answer.cause;
}

/** Keeps in `site` the key `id` of `u1`'s, acting with all they hold. */
async function keyIn(
  site: Installation,
  id: string,
  mark: { isActive?: boolean; forAgent?: boolean } = {}
): Promise<RunCredential> {
  await site.db.db.insert(site.db.schema.apiKeys).values({
    id,
    name: id,
    keyHash: id,
    keyPrefix: id,
    tokenType: "full-access",
    userId: "u1",
    isActive: true,
    expiresAt: new Date(Date.now() + 3_600_000),
    ...mark,
  });
  return { kind: "api-key", id };
}

/** Keeps in `site` a sign-in or an agent's pass of `u1`'s by one id, ended or not. */
async function passIn(
  site: Installation,
  kind: "cli-sign-in" | "agent-pass",
  state: "standing" | "revoked"
): Promise<RunCredential> {
  const now = Date.now();
  const row: CliCredentialRow = {
    id: `one-${kind}`,
    purpose: kind,
    userId: "u1",
    familyId: `one-${kind}`,
    parentId: null,
    agentName: null,
    door: "command",
    machine: null,
    refreshTokenHash: null,
    refreshGeneration: 0,
    sessionEpoch: 0,
    createdAt: now,
    lastUsedAt: null,
    idleEndsAt: null,
    endsAt: now + 3_600_000,
    revokedAt: state === "revoked" ? now : null,
    revokedReason: state === "revoked" ? "revoked" : null,
    connectionId: null,
    allowedByRoles: null,
    audience: null,
    clientId: null,
    redirectUri: null,
    codeChallenge: null,
    scope: null,
    ceiling: null,
    issuedBy: null,
  };
  await cliCredentialStore(site.db.adapter).insert(row);
  return { kind, id: row.id };
}

/** Sets `site`'s AI access, as Settings stores it. */
function aiAccess(site: Installation, level: "off" | "full"): Promise<void> {
  return site.meta.upsert(AI_ACCESS_META_KEY, {
    changeId: `level-${level}`,
    level,
    changedAt: new Date().toISOString(),
    changedBy: null,
    via: "settings",
  });
}

/** Two installations where `u1` may do what the run needs, the other one registered. */
async function bothGranting(): Promise<void> {
  own = await installation("reader");
  other = await installation("reader");
  register(other);
}

beforeEach(() => {
  setAside = container.detach();
  // As a finished start leaves the process, so a check asked of the process
  // answers for the installation registered there.
  vi.stubGlobal("__nextly_isRegistered", true);
  recordAILock({ environment: {} });
  clearInMemoryPermissionTiersForTests();
  resetSessionStandingForTests();
});

afterEach(async () => {
  container.clear();
  container.restore(setAside);
  vi.unstubAllGlobals();
  forgetAILock();
  clearInMemoryPermissionTiersForTests();
  resetSessionStandingForTests();
  await own.db.close();
  await other.db.close();
});

describe("a starter judged while another installation is registered", () => {
  it("stands on what the run's installation grants them, which the other one doesn't", async () => {
    own = await installation("reader");
    other = await installation("nothing");
    register(other);
    expect(await judged(own)).toBe("stands");
    // The control: the other installation's own run is judged by its grants.
    expect(await judged(other)).toBe("missing-permission");
  });

  it("falls where only the other installation grants it, or makes them a super-admin", async () => {
    own = await installation("nothing");
    other = await installation("super-admin");
    register(other);
    expect(await judged(own)).toBe("missing-permission");
    expect(await judged(other)).toBe("stands");
  });

  it("is judged by the rules of the run's installation", async () => {
    own = await installation("reader");
    other = await installation("reader");
    other.rules.registerCollectionAccess("posts", { read: false });
    register(other);
    expect(await judged(own)).toBe("stands");
    expect(await judged(other)).toBe("missing-permission");
  });

  it("holds on a full-access key what the key's maker holds in the run's installation", async () => {
    own = await installation("nothing");
    other = await installation("super-admin");
    register(other);
    expect(await judged(own, await keyIn(own, "key-own"))).toBe(
      "missing-permission"
    );
    expect(await judged(other, await keyIn(other, "key-other"))).toBe("stands");
  });
});

describe("what a run was started with, judged while another installation is registered", () => {
  it("holds an admin session to its person's sessions in the run's installation", async () => {
    await bothGranting();
    const { users } = own.db.schema;
    await own.db.db.update(users).set({ sessionEpoch: 1 });
    expect(await judged(own)).toBe("session-ended");
    expect(await judged(other)).toBe("stands");
    expect(await judged(own, { kind: "session", sessionEpoch: 1 })).toBe(
      "stands"
    );
  });

  it.each(["cli-sign-in", "agent-pass"] as const)(
    "judges a %s by its row in the run's installation, whichever it ended in",
    async kind => {
      await bothGranting();
      await aiAccess(own, "full");
      await aiAccess(other, "full");
      const credential = await passIn(own, kind, "revoked");
      await passIn(other, kind, "standing");
      expect(await judged(own, credential)).toBe("credential-revoked");
      expect(await judged(other, credential)).toBe("stands");
      // And the other way round: ended there alone, it goes on here.
      register(own);
      expect(await judged(own, credential)).toBe("credential-revoked");
      expect(await judged(other, credential)).toBe("stands");
    }
  );

  it("judges a key by its row in the run's installation", async () => {
    await bothGranting();
    const key = await keyIn(own, "one-key", { isActive: false });
    await keyIn(other, "one-key");
    expect(await judged(own, key)).toBe("key-revoked");
    expect(await judged(other, key)).toBe("stands");
    register(own);
    expect(await judged(other, key)).toBe("stands");
  });

  it("goes on with a key whose maker is deactivated only in the other installation", async () => {
    await bothGranting();
    const key = await keyIn(own, "one-key");
    await keyIn(other, "one-key");
    await other.db.db.update(other.db.schema.users).set({ isActive: false });
    expect(await judged(own, key)).toBe("stands");
    expect(await judged(other, key)).toBe("account-inactive");
  });

  it("holds an agent's pass and an agent's key to the AI access of the run's installation", async () => {
    await bothGranting();
    const pass = await passIn(own, "agent-pass", "standing");
    await passIn(other, "agent-pass", "standing");
    const key = await keyIn(own, "one-key", { forAgent: true });
    await keyIn(other, "one-key", { forAgent: true });
    await aiAccess(own, "off");
    await aiAccess(other, "full");
    for (const credential of [pass, key]) {
      expect(await judged(own, credential)).toBe("ai-access-off");
      expect(await judged(other, credential)).toBe("stands");
    }
    register(own);
    for (const credential of [pass, key]) {
      expect(await judged(other, credential)).toBe("stands");
    }
  });
});

describe("a starter whose roles can't be read in the run's installation", () => {
  /** `value`, with what `changed` names read from there instead. */
  function withChanged<T extends object>(
    value: T,
    changed: Record<string, unknown>
  ): T {
    return new Proxy(value, {
      get(target, name) {
        if (typeof name === "string" && name in changed) return changed[name];
        const held: unknown = Reflect.get(target, name, target);
        return typeof held === "function" ? held.bind(target) : held;
      },
    });
  }

  /** `site`'s database, where only the question whether a role is super-admin fails. */
  function superAdminUnreadable(site: Installation): TestDb["adapter"] {
    const { adapter } = site.db;
    return withChanged(adapter, {
      getDrizzle: (...asked: Parameters<typeof adapter.getDrizzle>) => {
        const db = adapter.getDrizzle<{
          select(columns?: Record<string, unknown>): unknown;
        }>(...asked);
        return withChanged(db, {
          select: (columns?: Record<string, unknown>) => {
            if (Object.keys(columns ?? {}).join() === "id") {
              throw new Error("database is busy");
            }
            return db.select(columns);
          },
        });
      },
    });
  }

  it("is left unjudged, never found lacking what a super-admin holds", async () => {
    own = await installation("super-admin");
    other = await installation("super-admin");
    register(other);
    const key = await keyIn(own, "one-key");
    expect([await judged(own), await judged(own, key)]).toEqual([
      "stands",
      "stands",
    ]);
    const adapter = superAdminUnreadable(own);
    const busy: Installation = {
      ...own,
      db: { ...own.db, adapter },
      keys: new ApiKeyService(adapter, testLogger),
    };
    await expect(judged(busy)).rejects.toThrow("database is busy");
    await expect(judged(busy, key)).rejects.toThrow("database is busy");
  });
});

describe("a run started from a registration the process has moved on from", () => {
  /** Registers `site`'s jobs and run record, with one kind that acts as its starter. */
  function registerRuns(site: Installation): void {
    register(site);
    registerJobServices({
      adapter: site.db.adapter,
      logger: testLogger,
      config: {
        plugins: [
          definePlugin({
            name: "@acme/billing",
            version: "1.0.0",
            nextly: ">=0.0.0",
            contributes: {
              runKinds: [
                defineRunKind({
                  kind: "acme-billing.export",
                  runAs: NEEDS,
                  start: async () => ({ position: {}, stage: "s", counts: {} }),
                  step: async () => ({ position: {}, stage: "s", counts: {} }),
                }),
              ],
            },
          }),
        ],
      },
    } as unknown as RegistrationContext);
  }

  /**
   * Starts a run as `u1`, signed in to the admin unless `by` says otherwise,
   * on the run record `services` holds, asked for only now.
   */
  async function started(
    services: Container,
    by: Pick<StartDataRun, "as" | "startedBy" | "startedWith"> = {
      as: madeByAuthentication({ user: { id: "u1" } }, SESSION),
    }
  ): Promise<string> {
    const runs = services.get<DataRuns>("dataRuns");
    return runs
      .start({
        kind: "acme-billing.export",
        input: {},
        ...by,
      })
      .then(
        run => run.state,
        (error: unknown) => (NextlyError.is(error) ? error.code : String(error))
      );
  }

  it("admits or refuses its starter by its own grants, its run record first asked for afterwards", async () => {
    own = await installation("reader");
    other = await installation("nothing");
    registerRuns(own);
    const earlier = container.detach();
    registerRuns(other);
    expect(await started(earlier)).toBe("queued");
    expect(await started(container)).toBe("FORBIDDEN");
  });

  it("refuses a starter only the later registration grants what the kind needs", async () => {
    own = await installation("nothing");
    other = await installation("reader");
    registerRuns(own);
    const earlier = container.detach();
    registerRuns(other);
    expect(await started(earlier)).toBe("FORBIDDEN");
    expect(await started(container)).toBe("queued");
  });

  it("holds a starter to the credential, and the AI access, of the installation the run began on", async () => {
    own = await installation("reader");
    other = await installation("reader");
    registerRuns(own);
    const earlier = container.detach();
    registerRuns(other);
    await aiAccess(own, "full");
    await aiAccess(other, "full");
    const startedWith = await passIn(own, "agent-pass", "standing");
    await passIn(other, "agent-pass", "revoked");
    const by = { startedBy: "u1", startedWith };
    expect(await started(earlier, by)).toBe("queued");
    expect(await started(container, by)).toBe("FORBIDDEN");
    await aiAccess(own, "off");
    expect(await started(earlier, by)).toBe("FORBIDDEN");
  });

  it("explains a run it stops in the Activity log of the installation the run is kept in", async () => {
    own = await installation("reader");
    other = await installation("reader");
    registerRuns(own);
    // The jobs runner of the earlier installation, still at work.
    const jobs = container.get<JobRegistry>("jobRegistry");
    const earlier = container.detach();
    registerRuns(other);
    const run = await earlier.get<DataRuns>("dataRuns").start({
      kind: "acme-billing.export",
      input: {},
      as: madeByAuthentication({ user: { id: "u1" } }, SESSION),
    });
    const { users } = own.db.schema;
    await own.db.db.update(users).set({ sessionEpoch: 1 });
    const runPass = passesRunHere(own.db.adapter, jobs);
    expect(await runPass(passJobOf(run.runnerId) ?? "")).toBe(true);
    const explained = async (site: Installation) =>
      (
        await site.db.adapter.select<{ entryId: string }>("activity_log", {
          where: {
            and: [{ column: "collection", op: "=", value: "operation-runs" }],
          },
        })
      ).map(row => row.entryId);
    expect(await explained(own)).toEqual([run.id]);
    expect(await explained(other)).toEqual([]);
  });

  it("holds a starter on an agent's key to the AI access of the installation the run began on", async () => {
    own = await installation("reader");
    other = await installation("reader");
    registerRuns(own);
    const earlier = container.detach();
    registerRuns(other);
    const apiKeyId = "one-key";
    await keyIn(own, apiKeyId, { forAgent: true });
    await keyIn(other, apiKeyId, { forAgent: true });
    const onKey = () =>
      madeByAuthentication({
        user: { id: "u1" },
        authenticatedScope: apiKeyScopeFrom({
          grants: [],
          roles: [],
          apiKeyId,
        }),
      });
    await aiAccess(own, "full");
    await aiAccess(other, "off");
    expect(await started(earlier, { as: onKey() })).toBe("queued");
    expect(await started(container, { as: onKey() })).toBe("FORBIDDEN");
    await aiAccess(own, "off");
    await aiAccess(other, "full");
    expect(await started(earlier, { as: onKey() })).toBe("FORBIDDEN");
    expect(await started(container, { as: onKey() })).toBe("queued");
  });
});
