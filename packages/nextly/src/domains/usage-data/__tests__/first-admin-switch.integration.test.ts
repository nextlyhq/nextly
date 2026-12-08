/**
 * The first administrator's "Share anonymous usage data" choice, through the
 * real setup routes and the site's own switch: setup-status says where the
 * screen's switch starts, and setup stores the choice in `nextly_meta`, on
 * every configured dialect.
 *
 * The routes are given no usage-data dependency, as production builds them,
 * so what is stored is what the site's own switch reads back, and the
 * installer's "no" is read from the server's environment, where the project's
 * `.env` puts it.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { buildAuthRouterDeps } from "../../../auth/handlers/deps-bridge";
import { handleSetup, handleSetupStatus } from "../../../auth/handlers/setup";
import { generateSqliteCoreTableStatements } from "../../../database/sqlite-core-tables";
import {
  createTestNextly,
  getConfiguredTestDialects,
  type TestDialect,
  type TestNextly,
} from "../../../plugins/test-nextly";
import type { MetaService } from "../../meta/services/meta-service";
import { USAGE_META_KEYS } from "../keys";
import { readUsageSwitch } from "../switch";

/**
 * Whether the super-admin seeding step, which runs after the account and its
 * role are committed, reports a failure, as it does when the database errors
 * under it. Off unless a test turns it on.
 */
const seeding = vi.hoisted(() => ({ fails: false }));
vi.mock("../../../database/seeders/super-admin", async importOriginal => {
  const actual =
    await importOriginal<
      typeof import("../../../database/seeders/super-admin")
    >();
  return {
    ...actual,
    seedSuperAdmin: (...args: Parameters<typeof actual.seedSuperAdmin>) =>
      seeding.fails
        ? Promise.resolve({
            success: false,
            errorMessages: ["the database went away while seeding"],
          })
        : actual.seedSuperAdmin(...args),
  };
});

const ORIGIN = "http://localhost:3000";
/** The variables this file sets on the server's environment, restored after each test. */
const VARIABLES = [
  "NEXTLY_USAGE_DATA_START",
  "NEXTLY_TELEMETRY_DISABLED",
  "DO_NOT_TRACK",
] as const;

let current: TestNextly | undefined;
let saved: Partial<Record<(typeof VARIABLES)[number], string>> = {};
beforeEach(() => {
  saved = {};
  for (const name of VARIABLES) {
    if (process.env[name] !== undefined) saved[name] = process.env[name];
    delete process.env[name];
  }
});
afterEach(async () => {
  seeding.fails = false;
  for (const name of VARIABLES) {
    if (saved[name] === undefined) delete process.env[name];
    else process.env[name] = saved[name];
  }
  await current?.destroy();
  current = undefined;
});

async function boot(dialect: TestDialect): Promise<TestNextly> {
  current = await createTestNextly(dialect === "sqlite" ? {} : { dialect });
  if (dialect === "sqlite") {
    for (const statement of generateSqliteCoreTableStatements()) {
      await current.adapter.executeQuery(statement);
    }
  }
  return current;
}

/** The setup routes as production builds them, with no usage-data dependency. */
function routes(t: TestNextly) {
  return buildAuthRouterDeps(
    t.getService as unknown as (name: string) => unknown
  );
}

function setupRequest(
  email: string,
  extra: Record<string, unknown> = {}
): Request {
  return new Request(`${ORIGIN}/admin/api/auth/setup`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Origin: ORIGIN,
      cookie: "nextly_csrf=tok",
    },
    body: JSON.stringify({
      csrfToken: "tok",
      email,
      name: "Owner",
      password: "Str0ng-P@ssw0rd!",
      ...extra,
    }),
  });
}

const meta = (t: TestNextly) =>
  t.getService("metaService") as unknown as MetaService;

async function stored(t: TestNextly): Promise<unknown> {
  const entry = await meta(t).getEntry(USAGE_META_KEYS.enabled);
  return entry.present ? entry.value : undefined;
}

async function startingState(t: TestNextly): Promise<unknown> {
  const res = await handleSetupStatus(
    new Request(`${ORIGIN}/admin/api/auth/setup-status`),
    routes(t)
  );
  return ((await res.json()) as { usageData?: unknown }).usageData;
}

describe.each(getConfiguredTestDialects())(
  "the first administrator's usage data choice (%s)",
  (dialect: TestDialect) => {
    it("stores an untick as off, which the switch then reads", async () => {
      const t = await boot(dialect);
      expect(await startingState(t)).toEqual({
        startsOn: true,
        lockedBy: null,
      });
      // Control: nothing is stored before the account is made.
      expect(await stored(t)).toBeUndefined();

      const res = await handleSetup(
        setupRequest("owner@example.com", { shareUsageData: false }),
        routes(t)
      );
      expect(res.status).toBe(201);
      expect(await stored(t)).toMatchObject({
        enabled: false,
        via: "first-admin",
        changedBy: null,
      });
      expect((await readUsageSwitch(meta(t), process.env)).enabled).toBe(false);
    });

    it("starts unticked on the installer's no, and stores a tick over it as on", async () => {
      process.env.NEXTLY_USAGE_DATA_START = "off";
      const t = await boot(dialect);
      expect(await startingState(t)).toEqual({
        startsOn: false,
        lockedBy: null,
      });
      const res = await handleSetup(
        setupRequest("owner@example.com", { shareUsageData: true }),
        routes(t)
      );
      expect(res.status).toBe(201);
      expect(await stored(t)).toMatchObject({ enabled: true });
    });

    it("stores the installer's no when the request carries no choice", async () => {
      process.env.NEXTLY_USAGE_DATA_START = "off";
      const t = await boot(dialect);
      const res = await handleSetup(
        setupRequest("owner@example.com"),
        routes(t)
      );
      expect(res.status).toBe(201);
      expect(await stored(t)).toMatchObject({ enabled: false });
    });

    it("names the lock on the screen, and stores where the switch starts, not the forced off", async () => {
      process.env.NEXTLY_TELEMETRY_DISABLED = "1";
      const t = await boot(dialect);
      expect(await startingState(t)).toEqual({
        startsOn: true,
        lockedBy: "NEXTLY_TELEMETRY_DISABLED",
      });
      const res = await handleSetup(
        setupRequest("owner@example.com", { shareUsageData: false }),
        routes(t)
      );
      expect(res.status).toBe(201);
      expect(await stored(t)).toMatchObject({ enabled: true });
    });

    it("takes the choice back when the account is not made", async () => {
      const t = await boot(dialect);
      // Past every check setup makes itself, refused where the account is made.
      const res = await handleSetup(
        setupRequest("not-an-email", { shareUsageData: false }),
        routes(t)
      ).catch((error: unknown) => error);
      expect(res instanceof Response ? res.status : 500).not.toBe(201);
      expect(await stored(t)).toBeUndefined();
      // And the next setup is the one that decides.
      const next = await handleSetup(
        setupRequest("owner@example.com", { shareUsageData: false }),
        routes(t)
      );
      expect(next.status).toBe(201);
      expect(await stored(t)).toMatchObject({ enabled: false });
    });

    it("keeps the choice when the account is made and a later step fails", async () => {
      const t = await boot(dialect);
      seeding.fails = true;
      const res = await handleSetup(
        setupRequest("owner@example.com", { shareUsageData: false }),
        routes(t)
      ).catch((error: unknown) => error);
      expect(res instanceof Response ? res.status : 500).not.toBe(201);
      // The account exists, made with this choice, so the choice stays.
      expect(await routes(t).hasAdministrator()).toBe(true);
      expect(await stored(t)).toMatchObject({
        enabled: false,
        via: "first-admin",
      });
    });

    it("leaves the stored choice alone when setup is refused once done", async () => {
      const t = await boot(dialect);
      const first = await handleSetup(
        setupRequest("owner@example.com", { shareUsageData: false }),
        routes(t)
      );
      expect(first.status).toBe(201);
      const before = await stored(t);

      const again = await handleSetup(
        setupRequest("stranger@example.com", { shareUsageData: true }),
        routes(t)
      );
      expect(again.status).toBe(403);
      expect(await stored(t)).toEqual(before);
      // And setup-status no longer speaks of it.
      expect(await startingState(t)).toBeUndefined();
    });
  }
);
