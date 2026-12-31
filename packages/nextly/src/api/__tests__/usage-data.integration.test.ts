/**
 * `GET` and `PATCH /api/usage-data`, through the REST catch-all, as real
 * people with real roles, an API key and an agent pass.
 *
 * - Reading asks `read-settings` and changing asks `update-settings`, as the
 *   general settings do; only a signed-in person may do either, so an API key
 *   holding those permissions, a super-admin's full-access key and an agent
 *   pass are each refused, and nothing moves.
 * - A change from another site's page is refused before anything moves.
 * - While `NEXTLY_TELEMETRY_DISABLED` or `DO_NOT_TRACK` is set on the server
 *   the switch is locked, in both directions, and the read names the
 *   variable; `0` locks nothing.
 * - The read is the state, the lock and when and how it changed: never the
 *   site ID, the install ID or who changed it.
 * - Each change writes one activity row in its own transaction, under the
 *   site's settings with the area `usage-data`, naming the person and the
 *   changed field and no value; a change to what it already is writes none,
 *   and a row that cannot be written leaves the switch as it was. The row is
 *   shown to a log reader who may read settings, and not to one who may not.
 *
 * Every refusal is also checked against the stored switch, so a refusal that
 * came after the write would fail here rather than pass on its status.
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

import { buildClaims } from "../../auth/jwt/claims";
import { signAccessToken } from "../../auth/jwt/sign";
import type {
  ApiKeyService,
  ApiKeyTokenType,
} from "../../domains/auth/services/api-key-service";
import { MetaService } from "../../domains/meta/services/meta-service";
import { USAGE_META_KEYS } from "../../domains/usage-data/keys";
import { ensureSiteId } from "../../domains/usage-data/site-id";
import { seedAllPermissions } from "../../init/seed-permissions";
import {
  createTestNextly,
  getConfiguredTestDialects,
  type TestNextly,
} from "../../plugins/test-nextly";
import { createDynamicHandlers } from "../../routeHandler";
import type { ActivityLogService } from "../../services/dashboard/activity-log-service";
import { ServiceContainer } from "../../services/index";
import { _resetEnvCache } from "../../shared/lib/env";
import { consoleLogger } from "../../shared/types";

const ORIGIN = "http://localhost";
const SECRET = process.env.NEXTLY_SECRET ?? "";
const INSTALL_ID = "0123456789abcdef0123456789abcdef";

type Headers = Record<string, string>;

interface ActivityRow {
  actorType: string | null;
  userId: string;
  collection: string;
  action: string;
  entryId: string | null;
  entryTitle: string | null;
  metadata: unknown;
}

interface Answer {
  status: number;
  text: string;
  body: Record<string, unknown>;
}

/** One request through the REST catch-all. */
async function rest(
  method: "GET" | "PATCH",
  headers: Headers,
  body?: unknown,
  origin: string = ORIGIN
): Promise<Answer> {
  const req = new Request(`${ORIGIN}/api/usage-data`, {
    method,
    headers: {
      origin,
      ...(body !== undefined ? { "content-type": "application/json" } : {}),
      ...headers,
    },
    ...(body !== undefined
      ? { body: typeof body === "string" ? body : JSON.stringify(body) }
      : {}),
  });
  const res = await createDynamicHandlers()[method](req, {
    params: Promise.resolve({ params: ["usage-data"] }),
  });
  const text = await res.text();
  let parsed: Record<string, unknown> = {};
  try {
    parsed = JSON.parse(text) as Record<string, unknown>;
  } catch {
    // Not JSON: the status says enough.
  }
  return { status: res.status, text, body: parsed };
}

/** One page of the Activity log as `headers` reads it, as its raw text. */
async function readLog(
  headers: Headers
): Promise<{ status: number; text: string }> {
  const req = new Request(`${ORIGIN}/api/activity-log`, {
    method: "GET",
    headers: { origin: ORIGIN, ...headers },
  });
  const res = await createDynamicHandlers().GET(req, {
    params: Promise.resolve({ params: ["activity-log"] }),
  });
  return { status: res.status, text: await res.text() };
}

const errorOf = (answer: Answer) =>
  (answer.body.error ?? {}) as { code?: string; message?: string };

for (const dialect of getConfiguredTestDialects()) {
  describe(`/api/usage-data — ${dialect}`, () => {
    let t: TestNextly;
    let meta: MetaService;
    let siteId: string;
    /** May read and change general settings. */
    let updater: { headers: Headers; id: string };
    /** May read general settings. */
    let reader: { headers: Headers; id: string };
    /** May read users and nothing of settings. */
    let stranger: { headers: Headers; id: string };
    /** May open the Activity log, and read settings. */
    let settingsLogReader: { headers: Headers; id: string };
    /** May open the Activity log, and nothing of settings. */
    let logReader: { headers: Headers; id: string };
    /** A role-based key whose role reads and changes settings. */
    let settingsKey: string;
    /** The super-admin's full-access key. */
    let superAdminKey: string;
    /** An agent pass minted for the updater. */
    let agentPass: string;

    async function permissionIds(slugs: string[]): Promise<string[]> {
      const ids: string[] = [];
      for (let page = 1; ; page++) {
        const found = await t.nextly.permissions.find({ limit: 100, page });
        ids.push(
          ...found.items
            .filter(p => slugs.includes(p.slug))
            .map(p => String(p.id))
        );
        if (!found.meta.hasNext) break;
      }
      expect(ids).toHaveLength(slugs.length);
      return ids;
    }

    async function claimsFor(id: string, name: string, roleId: string) {
      return buildClaims({
        userId: id,
        email: `${name}@usage-data.test`,
        name,
        image: null,
        roleIds: [roleId],
        sessionEpoch: 0,
      });
    }

    async function person(
      services: ServiceContainer,
      name: string,
      slugs: string[]
    ): Promise<{ headers: Headers; id: string; roleId: string }> {
      const role = await t.nextly.roles.create({
        data: { name, slug: name, permissionIds: await permissionIds(slugs) },
      });
      const roleId = String(role.item.id);
      const made = await t.nextly.users.create({
        email: `${name}@usage-data.test`,
        password: "Password123!",
        data: { name, isActive: true },
      });
      const id = String((made.item as { id: string | number }).id);
      await services.userRoles.assignRoleToUser(id, roleId);
      const token = await signAccessToken(
        await claimsFor(id, name, roleId),
        SECRET
      );
      return { headers: { cookie: `nextly_session=${token}` }, id, roleId };
    }

    async function keyOf(
      userId: string,
      tokenType: ApiKeyTokenType,
      roleId?: string
    ): Promise<string> {
      const keys = t.getService("apiKeyService") as unknown as ApiKeyService;
      const { key } = await keys.createApiKey(userId, {
        name: `${tokenType} key`,
        tokenType,
        ...(roleId ? { roleId } : {}),
        expiresIn: "unlimited",
      });
      return key;
    }

    /** The switch's activity rows, as the database holds them. */
    async function usageRows(): Promise<ActivityRow[]> {
      const rows = await t.adapter.select<ActivityRow>("activity_log");
      return rows.filter(row => row.entryId === "usage-data");
    }

    const factsOf = (row: ActivityRow): Record<string, unknown> =>
      (typeof row.metadata === "string"
        ? JSON.parse(row.metadata)
        : row.metadata) as Record<string, unknown>;

    /** The stored switch, as the database holds it. */
    async function storedSwitch(): Promise<unknown> {
      const entry = await meta.getEntry(USAGE_META_KEYS.enabled);
      return entry.present ? entry.value : undefined;
    }

    beforeAll(async () => {
      t = await createTestNextly({ dialect });
      const services = new ServiceContainer(t.adapter);
      await seedAllPermissions();
      // The first user an install makes is its super-admin.
      const root = await t.nextly.users.create({
        email: "root@usage-data.test",
        password: "Password123!",
        data: { name: "root", isActive: true },
      });
      const rootId = String((root.item as { id: string | number }).id);
      const made = await person(services, "ud-updater", [
        "read-settings",
        "update-settings",
      ]);
      updater = made;
      reader = await person(services, "ud-reader", ["read-settings"]);
      stranger = await person(services, "ud-stranger", ["read-users"]);
      settingsLogReader = await person(services, "ud-settings-log-reader", [
        "read-activity-log",
        "read-settings",
      ]);
      logReader = await person(services, "ud-log-reader", [
        "read-activity-log",
      ]);
      settingsKey = await keyOf(made.id, "role-based", made.roleId);
      superAdminKey = await keyOf(rootId, "full-access");
      agentPass = await signAccessToken(
        await claimsFor(made.id, "ud-updater", made.roleId),
        SECRET,
        900,
        "agentPass"
      );
      meta = new MetaService(t.adapter, consoleLogger);
      // A site ID and an install ID are stored, so a read that leaked
      // either would carry it.
      siteId = (await ensureSiteId(meta)) ?? "";
      expect(siteId).toMatch(/^[0-9a-f]{32}$/);
      await meta.insertIfAbsent(USAGE_META_KEYS.installId, INSTALL_ID);
    }, 180_000);

    afterAll(async () => {
      await t?.destroy();
    });

    // The route reads the server's environment on every request, so a shell
    // that exports a lock or the installer's answer would change every case:
    // each starts unlocked and with no installer answer, and a case sets what
    // it needs. Empty is neither a lock nor an answer.
    beforeEach(() => {
      vi.stubEnv("NEXTLY_TELEMETRY_DISABLED", "");
      vi.stubEnv("DO_NOT_TRACK", "");
      vi.stubEnv("NEXTLY_USAGE_DATA_START", "");
      _resetEnvCache();
    });

    afterEach(async () => {
      vi.unstubAllEnvs();
      _resetEnvCache();
      await meta.delete(USAGE_META_KEYS.enabled);
    });

    it("reads as on and never changed for a person who may read settings, with no IDs and no one named", async () => {
      const answer = await rest("GET", reader.headers);
      expect(answer.status).toBe(200);
      expect(answer.body).toEqual({
        enabled: true,
        lockedBy: null,
        changedAt: null,
        via: null,
      });
      expect(answer.text).not.toContain(siteId);
      expect(answer.text).not.toContain(INSTALL_ID);
    });

    it("refuses a read without read-settings, and without a session", async () => {
      expect((await rest("GET", stranger.headers)).status).toBe(403);
      expect((await rest("GET", {})).status).toBe(401);
    });

    it("turns off for a person who may change settings, storing who and when, and reads it back without them", async () => {
      const before = Date.now();
      const answer = await rest("PATCH", updater.headers, { enabled: false });
      expect(answer.status).toBe(200);
      expect(answer.body.message).toBe("Usage data turned off.");
      const item = answer.body.item as Record<string, unknown>;
      expect(item).toMatchObject({
        enabled: false,
        lockedBy: null,
        via: "settings",
      });
      expect(new Date(String(item.changedAt)).getTime()).toBeGreaterThanOrEqual(
        before - 1000
      );
      expect(await storedSwitch()).toMatchObject({
        enabled: false,
        changedBy: { type: "user", id: updater.id },
        via: "settings",
      });

      const read = await rest("GET", reader.headers);
      expect(read.body).toEqual(item);
      expect(read.text).not.toContain(updater.id);
      expect(read.text).not.toContain(siteId);
    });

    it("writes one activity row per change, naming the person, the area and the field and no value, and none for a change to what it already is", async () => {
      const before = (await usageRows()).length;
      expect(
        (await rest("PATCH", updater.headers, { enabled: false })).status
      ).toBe(200);
      const afterOff = await usageRows();
      expect(afterOff).toHaveLength(before + 1);
      const row = afterOff[afterOff.length - 1];
      expect(row).toMatchObject({
        actorType: "user",
        userId: updater.id,
        collection: "settings",
        action: "update",
        entryId: "usage-data",
        entryTitle: "Usage data",
      });
      // The changed field and the area, and nothing that says which way.
      expect(factsOf(row)).toEqual({
        area: "usage-data",
        changedFields: ["enabled"],
      });

      // Already off: changes and records nothing.
      const again = await rest("PATCH", updater.headers, { enabled: false });
      expect(again.status).toBe(200);
      expect(again.body.message).toBe("Usage data is already off.");
      expect(await usageRows()).toHaveLength(before + 1);

      expect(
        (await rest("PATCH", updater.headers, { enabled: true })).status
      ).toBe(200);
      expect(await usageRows()).toHaveLength(before + 2);
    });

    it("leaves the switch as it was when the change's activity row cannot be written", async () => {
      // The row is written on the change's own transaction; failing it there
      // undoes the change. A row written after the change committed would
      // leave the switch moved and unrecorded.
      const log = t.getService(
        "activityLogService"
      ) as unknown as ActivityLogService;
      const before = (await usageRows()).length;
      const refuse = vi
        .spyOn(log, "logActivityInTx")
        .mockRejectedValueOnce(new Error("the activity log is full"));
      try {
        const answer = await rest("PATCH", updater.headers, {
          enabled: false,
        });
        expect(answer.status).toBe(500);
        expect(refuse).toHaveBeenCalledTimes(1);
      } finally {
        refuse.mockRestore();
      }
      expect(await storedSwitch()).toBeUndefined();
      expect(await usageRows()).toHaveLength(before);
    });

    it("shows the row to a log reader who may read settings, and not to one who may not", async () => {
      expect(
        (await rest("PATCH", updater.headers, { enabled: false })).status
      ).toBe(200);
      // The control: the reader who may read settings sees it, so the read
      // reaches the row at all.
      const seen = await readLog(settingsLogReader.headers);
      expect(seen.status).toBe(200);
      expect(seen.text).toContain("usage-data");
      const unseen = await readLog(logReader.headers);
      expect(unseen.status).toBe(200);
      expect(unseen.text).not.toContain("usage-data");
    });

    it("settles two first changes sent at once: one changes and records, the other is told it is already so or to reload, never a server error", async () => {
      // Both find the switch unset, so neither has a row to lock; on MySQL
      // each locked read takes a gap lock the other's insert then waits on.
      // Several rounds, since which way a race falls varies.
      for (let round = 0; round < 8; round++) {
        await meta.delete(USAGE_META_KEYS.enabled);
        const rowsBefore = (await usageRows()).length;
        const answers = await Promise.all([
          rest("PATCH", updater.headers, { enabled: false }),
          rest("PATCH", updater.headers, { enabled: false }),
        ]);
        const statuses = answers.map(answer => answer.status).sort();
        expect(
          statuses.every(status => status === 200 || status === 409),
          `round ${round}: ${statuses.join(", ")} ${answers.map(answer => answer.text).join(" | ")}`
        ).toBe(true);
        const turned = answers.filter(
          answer => answer.body.message === "Usage data turned off."
        );
        expect(turned, `round ${round}`).toHaveLength(1);
        expect(await usageRows(), `round ${round}`).toHaveLength(
          rowsBefore + 1
        );
        expect(await storedSwitch()).toMatchObject({ enabled: false });
      }
    });

    it("refuses a change from a person who may only read settings, and nothing moves", async () => {
      const answer = await rest("PATCH", reader.headers, { enabled: false });
      expect(answer.status).toBe(403);
      expect(await storedSwitch()).toBeUndefined();
    });

    it.each([
      [
        "an API key holding read-settings and update-settings",
        () => settingsKey,
      ],
      ["a super-admin's full-access key", () => superAdminKey],
    ])(
      "refuses %s, reading or changing, and nothing moves",
      async (_name, key) => {
        const headers = { authorization: `Bearer ${key()}` };
        const read = await rest("GET", headers);
        expect(read.status).toBe(403);
        expect(errorOf(read).message).toBe(
          "Only a signed-in person can manage usage data."
        );
        const change = await rest("PATCH", headers, { enabled: false });
        expect(change.status).toBe(403);
        expect(errorOf(change).message).toBe(
          "Only a signed-in person can manage usage data."
        );
        expect(await storedSwitch()).toBeUndefined();
      }
    );

    it.each([
      ["as a bearer token", () => ({ authorization: `Bearer ${agentPass}` })],
      [
        "as the session cookie",
        () => ({ cookie: `nextly_session=${agentPass}` }),
      ],
    ])(
      "refuses an agent pass %s, and nothing moves",
      async (_name, headers) => {
        expect((await rest("GET", headers())).status).toBe(401);
        expect(
          (await rest("PATCH", headers(), { enabled: false })).status
        ).toBe(401);
        expect(await storedSwitch()).toBeUndefined();
      }
    );

    it("refuses a change from another site's page before anything moves", async () => {
      const rowsBefore = (await usageRows()).length;
      const answer = await rest(
        "PATCH",
        updater.headers,
        { enabled: false },
        "https://elsewhere.example"
      );
      expect(answer.status).toBe(403);
      expect(errorOf(answer).code).toBe("CSRF_FAILED");
      expect(await storedSwitch()).toBeUndefined();
      expect(await usageRows()).toHaveLength(rowsBefore);
    });

    it.each(["NEXTLY_TELEMETRY_DISABLED", "DO_NOT_TRACK"])(
      "is locked by %s in both directions, and the read names it",
      async variable => {
        vi.stubEnv(variable, "1");
        const rowsBefore = (await usageRows()).length;
        for (const enabled of [true, false]) {
          const answer = await rest("PATCH", updater.headers, { enabled });
          expect(answer.status).toBe(409);
          expect(errorOf(answer).message).toContain(variable);
        }
        expect(await storedSwitch()).toBeUndefined();
        expect(await usageRows()).toHaveLength(rowsBefore);
        expect((await rest("GET", reader.headers)).body).toMatchObject({
          lockedBy: variable,
        });
      }
    );

    it("is not locked by NEXTLY_TELEMETRY_DISABLED=0", async () => {
      vi.stubEnv("NEXTLY_TELEMETRY_DISABLED", "0");
      const answer = await rest("PATCH", updater.headers, { enabled: false });
      expect(answer.status).toBe(200);
      expect(await storedSwitch()).toMatchObject({ enabled: false });
    });

    it.each([
      ["a value that is not a boolean", { enabled: "no" }],
      ["a field it does not take", { enabled: false, siteId: "mine" }],
      ["no field", {}],
      ["text that is not JSON", "{"],
    ])("refuses %s, and nothing moves", async (_name, body) => {
      const answer = await rest("PATCH", updater.headers, body);
      expect(answer.status).toBe(400);
      expect(await storedSwitch()).toBeUndefined();
    });

    it("answers a verb it does not serve as not allowed", async () => {
      const req = new Request(`${ORIGIN}/api/usage-data`, {
        method: "DELETE",
        headers: { origin: ORIGIN, ...updater.headers },
      });
      const res = await createDynamicHandlers().DELETE(req, {
        params: Promise.resolve({ params: ["usage-data"] }),
      });
      expect(res.status).toBe(405);
    });
  });
}
