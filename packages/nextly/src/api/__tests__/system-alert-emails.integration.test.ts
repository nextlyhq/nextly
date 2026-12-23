/**
 * `GET` and `PATCH /api/jobs/alert-emails`, the "Email system alerts"
 * setting, through the REST catch-all, as real people with real roles, API
 * keys and an agent pass.
 *
 * - Reading and changing both ask what a system alert's recipients hold,
 *   "Receive system alerts" AND `manage-background-jobs`: a person with
 *   either alone is refused, as is no one signed in. A super admin, who
 *   holds both by the bypass, may do either.
 * - A change takes `{ "enabled": boolean }` and nothing else: anything else
 *   is refused as invalid before anything moves.
 * - Only a signed-in person may do either: an API key whose role holds both,
 *   a super-admin's full-access key and an agent pass are each refused.
 * - A change from another site's page is refused before anything moves.
 * - While `NEXTLY_SYSTEM_ALERT_EMAILS=off` is set on the server, the read
 *   names it and a change either way is refused.
 * - A change writes one activity row under the site's settings, with the
 *   area `system-alert-emails`; a change to what it already is writes none.
 *
 * Every refusal is also checked against the stored setting, so a refusal
 * that came after the write would fail here rather than pass on its status.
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
import { SYSTEM_ALERTS_META_PREFIX } from "../../domains/notices/system-alert-emails";
import { seedAllPermissions } from "../../init/seed-permissions";
import {
  createTestNextly,
  getConfiguredTestDialects,
  type TestNextly,
} from "../../plugins/test-nextly";
import { createDynamicHandlers } from "../../routeHandler";
import { ServiceContainer } from "../../services/index";
import { _resetEnvCache } from "../../shared/lib/env";
import { consoleLogger } from "../../shared/types";

const ORIGIN = "http://localhost";
const SECRET = process.env.NEXTLY_SECRET ?? "";
/** Where the setting is stored (`notices/system-alert-emails`). */
const STORED_KEY = `${SYSTEM_ALERTS_META_PREFIX}emails`;
const PERSON_ONLY =
  "Only a signed-in person can change whether system alerts are emailed.";

type Headers = Record<string, string>;

interface Answer {
  status: number;
  body: Record<string, unknown>;
}

/** One request through the REST catch-all. */
async function rest(
  method: "GET" | "PATCH",
  headers: Headers,
  body?: unknown,
  origin: string = ORIGIN
): Promise<Answer> {
  const req = new Request(`${ORIGIN}/api/jobs/alert-emails`, {
    method,
    headers: {
      origin,
      ...(body !== undefined ? { "content-type": "application/json" } : {}),
      ...headers,
    },
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
  });
  const res = await createDynamicHandlers()[method](req, {
    params: Promise.resolve({ params: ["jobs", "alert-emails"] }),
  });
  const text = await res.text();
  let parsed: Record<string, unknown> = {};
  try {
    parsed = JSON.parse(text) as Record<string, unknown>;
  } catch {
    // Not JSON: the status says enough.
  }
  return { status: res.status, body: parsed };
}

const errorOf = (answer: Answer) =>
  (answer.body.error ?? {}) as { code?: string; message?: string };

for (const dialect of getConfiguredTestDialects()) {
  describe(`/api/jobs/alert-emails — ${dialect}`, () => {
    let t: TestNextly;
    let meta: MetaService;
    /** Receives system alerts and may manage background jobs. */
    let recipient: { headers: Headers; id: string; roleId: string };
    /** May manage background jobs, as the Admin role may, and no more. */
    let jobsManager: { headers: Headers; id: string };
    /** Receives system alerts, and may not open the jobs screen. */
    let receiverOnly: { headers: Headers; id: string };
    /** The install's first account, its super admin, signed in. */
    let superAdmin: { headers: Headers; id: string };
    /** A role-based key whose role holds both. */
    let recipientKey: string;
    /** The super-admin's full-access key. */
    let superAdminKey: string;
    /** An agent pass minted for the recipient. */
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
        email: `${name}@alert-emails.test`,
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
        email: `${name}@alert-emails.test`,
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

    /** The setting's activity rows, as the database holds them. */
    async function settingRows(): Promise<unknown[]> {
      const rows = await t.adapter.select<{ entryId: string | null }>(
        "activity_log"
      );
      return rows.filter(row => row.entryId === "system-alert-emails");
    }

    /** The stored setting, as the database holds it. */
    async function storedSetting(): Promise<unknown> {
      const entry = await meta.getEntry(STORED_KEY);
      return entry.present ? entry.value : undefined;
    }

    beforeAll(async () => {
      t = await createTestNextly({ dialect });
      const services = new ServiceContainer(t.adapter);
      await seedAllPermissions();
      // The first user an install makes is its super-admin.
      const root = await t.nextly.users.create({
        email: "root@alert-emails.test",
        password: "Password123!",
        data: { name: "root", isActive: true },
      });
      const rootId = String((root.item as { id: string | number }).id);
      recipient = await person(services, "ae-recipient", [
        "receive-system-alerts",
        "manage-background-jobs",
      ]);
      jobsManager = await person(services, "ae-jobs-manager", [
        "manage-background-jobs",
      ]);
      receiverOnly = await person(services, "ae-receiver-only", [
        "receive-system-alerts",
      ]);
      const superRole = await services.roles.ensureSuperAdminRole();
      superAdmin = {
        headers: {
          cookie: `nextly_session=${await signAccessToken(
            await claimsFor(rootId, "root", superRole.id),
            SECRET
          )}`,
        },
        id: rootId,
      };
      recipientKey = await keyOf(recipient.id, "role-based", recipient.roleId);
      superAdminKey = await keyOf(rootId, "full-access");
      agentPass = await signAccessToken(
        await claimsFor(recipient.id, "ae-recipient", recipient.roleId),
        SECRET,
        900,
        "agentPass"
      );
      meta = new MetaService(t.adapter, consoleLogger);
    }, 180_000);

    afterAll(async () => {
      await t?.destroy();
    });

    // The route reads the server's environment on every request, so a shell
    // that exports the override would change every case: each starts with it
    // unset, and a case sets what it needs.
    beforeEach(() => {
      vi.stubEnv("NEXTLY_SYSTEM_ALERT_EMAILS", "");
      _resetEnvCache();
    });

    afterEach(async () => {
      vi.unstubAllEnvs();
      _resetEnvCache();
      await meta.delete(STORED_KEY);
    });

    it("reads as on and never changed for a person who receives system alerts and may manage background jobs", async () => {
      const answer = await rest("GET", recipient.headers);
      expect(answer.status).toBe(200);
      expect(answer.body).toEqual({
        enabled: true,
        setting: true,
        lockedBy: null,
        changedAt: null,
      });
    });

    it("turns off for that person, writing one activity row, and none for a change to what it already is", async () => {
      const answer = await rest("PATCH", recipient.headers, {
        enabled: false,
      });
      expect(answer.status).toBe(200);
      expect(answer.body.message).toBe("System alert emails turned off.");
      expect(answer.body.item).toMatchObject({
        enabled: false,
        setting: false,
        lockedBy: null,
      });
      expect(await storedSetting()).toMatchObject({
        enabled: false,
        changedBy: { type: "user", id: recipient.id },
      });
      expect(await settingRows()).toHaveLength(1);

      const again = await rest("PATCH", recipient.headers, { enabled: false });
      expect(again.status).toBe(200);
      expect(again.body.message).toBe("System alert emails are already off.");
      expect(await settingRows()).toHaveLength(1);
      expect((await rest("GET", recipient.headers)).body).toMatchObject({
        enabled: false,
        setting: false,
      });
    });

    it.each([
      ["may manage background jobs and does not receive system alerts", 0],
      ["receives system alerts and may not open the jobs screen", 1],
    ] as const)(
      "refuses a person who %s, reading or changing, and nothing moves",
      async (_name, which) => {
        const { headers } = which === 0 ? jobsManager : receiverOnly;
        expect((await rest("GET", headers)).status).toBe(403);
        const change = await rest("PATCH", headers, { enabled: false });
        expect(change.status).toBe(403);
        expect(await storedSetting()).toBeUndefined();
      }
    );

    it("lets a super admin's session read and change it", async () => {
      expect((await rest("GET", superAdmin.headers)).status).toBe(200);
      const answer = await rest("PATCH", superAdmin.headers, {
        enabled: false,
      });
      expect(answer.status).toBe(200);
      expect(await storedSetting()).toMatchObject({
        enabled: false,
        changedBy: { type: "user", id: superAdmin.id },
      });
    });

    it.each([
      ["a value that is not a boolean", { enabled: "no" }],
      ["a field it does not take", { enabled: false, extra: true }],
    ])("refuses %s as invalid, and nothing moves", async (_name, body) => {
      const rowsBefore = (await settingRows()).length;
      const answer = await rest("PATCH", recipient.headers, body);
      expect(answer.status).toBe(400);
      expect(await storedSetting()).toBeUndefined();
      expect(await settingRows()).toHaveLength(rowsBefore);
    });

    it("refuses no one signed in", async () => {
      expect((await rest("GET", {})).status).toBe(401);
      expect((await rest("PATCH", {}, { enabled: false })).status).toBe(401);
      expect(await storedSetting()).toBeUndefined();
    });

    it.each([
      [
        "an API key whose role receives system alerts and may manage background jobs",
        () => recipientKey,
      ],
      ["a super-admin's full-access key", () => superAdminKey],
    ])(
      "refuses %s, reading or changing, and nothing moves",
      async (_name, key) => {
        const headers = { authorization: `Bearer ${key()}` };
        const read = await rest("GET", headers);
        expect(read.status).toBe(403);
        expect(errorOf(read).message).toBe(PERSON_ONLY);
        const change = await rest("PATCH", headers, { enabled: false });
        expect(change.status).toBe(403);
        expect(errorOf(change).message).toBe(PERSON_ONLY);
        expect(await storedSetting()).toBeUndefined();
      }
    );

    it("refuses an agent pass, and nothing moves", async () => {
      const headers = { authorization: `Bearer ${agentPass}` };
      expect((await rest("GET", headers)).status).toBe(401);
      expect((await rest("PATCH", headers, { enabled: false })).status).toBe(
        401
      );
      expect(await storedSetting()).toBeUndefined();
    });

    it("refuses a change from another site's page before anything moves", async () => {
      // Activity rows outlive a case, so each is counted from where it began.
      const rowsBefore = (await settingRows()).length;
      const answer = await rest(
        "PATCH",
        recipient.headers,
        { enabled: false },
        "https://elsewhere.example"
      );
      expect(answer.status).toBe(403);
      expect(errorOf(answer).code).toBe("CSRF_FAILED");
      expect(await storedSetting()).toBeUndefined();
      expect(await settingRows()).toHaveLength(rowsBefore);
    });

    it("is held off by NEXTLY_SYSTEM_ALERT_EMAILS=off: the read names it, and a change either way is refused", async () => {
      vi.stubEnv("NEXTLY_SYSTEM_ALERT_EMAILS", "off");
      _resetEnvCache();
      const rowsBefore = (await settingRows()).length;
      expect((await rest("GET", recipient.headers)).body).toMatchObject({
        enabled: false,
        setting: true,
        lockedBy: "NEXTLY_SYSTEM_ALERT_EMAILS",
      });
      for (const enabled of [true, false]) {
        const answer = await rest("PATCH", recipient.headers, { enabled });
        expect(answer.status).toBe(409);
        expect(errorOf(answer).message).toContain("NEXTLY_SYSTEM_ALERT_EMAILS");
      }
      expect(await storedSetting()).toBeUndefined();
      expect(await settingRows()).toHaveLength(rowsBefore);
    });
  });
}
