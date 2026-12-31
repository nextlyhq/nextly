/**
 * Whose grants judge a run's starter where one process holds two
 * installations, each on its own database: the run's own, never those of the
 * one registered in the process.
 *
 * What separates a correct judgement from a plausible broken one: a person
 * admitted on what the other installation grants the same id, or stopped for
 * what it doesn't; a rule the other installation declares read for this one's
 * collection; a key taken for a super-admin's because its maker is one
 * elsewhere; and a run record first asked for after the process moved on,
 * built on whatever is registered by then.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  createTestDb,
  testLogger,
  type TestDb,
} from "../../../../__tests__/fixtures/db";
import { madeByAuthentication } from "../../../../auth/authenticated-caller";
import { resetSessionStandingForTests } from "../../../../auth/session/session-standing";
import { container, type Container } from "../../../../di/container";
import { registerJobServices } from "../../../../di/registrations/register-jobs";
import type { RegistrationContext } from "../../../../di/registrations/types";
import { NextlyError } from "../../../../errors";
import { definePlugin } from "../../../../plugins/plugin-context";
import { clearInMemoryPermissionTiersForTests } from "../../../../services/lib/permissions";
import { ApiKeyService } from "../../../auth/services/api-key-service";
import { RBACAccessControlService } from "../../../auth/services/rbac-access-control-service";
import type { DataRuns } from "../data-runs";
import { liveRunAsReads, runAsResolver } from "../run-as";
import { defineRunKind } from "../run-kinds";

const NEEDS = { permissions: ["read-posts"] };

/** One installation: its database, its key service and its access rules. */
interface Installation {
  db: TestDb;
  keys: ApiKeyService;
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
    rules: new RBACAccessControlService(),
  };
}

/** Makes `site` the installation the process's own lookups read. */
function register(site: Installation): void {
  container.registerSingleton("adapter", () => site.db.adapter);
  container.registerSingleton("apiKeyService", () => site.keys);
  container.registerSingleton("rbacAccessControlService", () => site.rules);
}

/** Judges `u1`, on a key or none, for a run `site` holds. */
async function judged(site: Installation, keyId: string | null = null) {
  const answer = await runAsResolver(
    liveRunAsReads(site.db.adapter, { keys: site.keys, rules: site.rules })
  ).resolve({ startedBy: "u1", keyId }, NEEDS);
  return answer.stands ? "stands" : answer.cause;
}

beforeEach(() => {
  setAside = container.detach();
  // As a finished start leaves the process: the key's maker is looked up there.
  vi.stubGlobal("__nextly_isRegistered", true);
  clearInMemoryPermissionTiersForTests();
  resetSessionStandingForTests();
});

afterEach(async () => {
  container.clear();
  container.restore(setAside);
  vi.unstubAllGlobals();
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
    const keyIn = async (site: Installation) => {
      const id = `key-${site === own ? "own" : "other"}`;
      await site.db.db.insert(site.db.schema.apiKeys).values({
        id,
        name: id,
        keyHash: id,
        keyPrefix: id,
        tokenType: "full-access",
        userId: "u1",
        isActive: true,
      });
      return id;
    };
    expect(await judged(own, await keyIn(own))).toBe("missing-permission");
    expect(await judged(other, await keyIn(other))).toBe("stands");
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

  /** Starts a run as `u1` on the run record `services` holds, asked for only now. */
  async function started(services: Container): Promise<string> {
    const runs = services.get<DataRuns>("dataRuns");
    return runs
      .start({
        kind: "acme-billing.export",
        input: {},
        as: madeByAuthentication({ user: { id: "u1" } }),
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
});
