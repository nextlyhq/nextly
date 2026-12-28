/**
 * `GET` and `PATCH /api/ai-access`, through the REST catch-all, as real
 * people with real roles, API keys and an agent pass, with a provider that
 * captures every email the site sends.
 *
 * - A fresh site reads Off, never changed and not locked, with nothing
 *   stored.
 * - A person holding Manage AI access changes it: an owner, and a person
 *   whose custom role was given the permission. Each change stores the level
 *   with who and when, writes one `ai-access` activity row naming the person
 *   and the two levels, and emails every active owner once, the changer
 *   included: Off to Drafts and Full to Off. A deactivated owner gets none.
 * - Refused, with nothing stored, recorded or emailed: an editor and a
 *   person with the Admin preset role (which does not take Manage AI
 *   access), an API key holding the permission, a super-admin's full-access
 *   key, an agent pass, the CLI's sign-in, and a change from another site's
 *   page.
 * - The Admin preset role is seeded without the permission, and a boot's
 *   re-sync of the presets does not give it; owners hold it by their
 *   bypass, as their own changes above show.
 * - Under `NEXTLY_AI=off`, and under the config's `ai: "off"`, as a boot
 *   records each: the read is Off and names the switch, keeping the stored
 *   Full beside it; a change is refused naming the switch, and nothing
 *   moves; once a boot records no lock, Full reads again.
 * - A change made from a level someone else has changed since is refused,
 *   and of two changes sent at once from the same level, exactly one lands.
 * - A change whose owners' email cannot be queued is undone whole: no level,
 *   no activity row and no queued email are left, on the real transaction.
 *
 * - Who may connect AI apps is read and changed under the same path by a
 *   person who manages AI access alone, who gets the site's role names; a
 *   person who may only read settings gets nothing of it.
 *
 * Every refusal is also checked against the stored record, the rows and the
 * emails, so a refusal that came after the write fails here rather than
 * passing on its status.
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
import { seedRolePresets } from "../../database/seeders/role-presets";
import { AI_APP_CONNECTORS_DEFAULT } from "../../domains/ai/ai-contract";
import { forgetAILock, recordAILock } from "../../domains/ai/ai-switch";
import type {
  ApiKeyService,
  ApiKeyTokenType,
} from "../../domains/auth/services/api-key-service";
import { PUBLIC_ROLE_SLUG } from "../../domains/auth/services/public-role";
import { recordAIAccessChange } from "../../domains/command-door/ai-access-activity";
import { AI_ACCESS_META_KEY } from "../../domains/command-door/ai-access-level";
import {
  ownerEmailAudience,
  queueOwnerEmails,
} from "../../domains/command-door/ai-access-owner-email";
import {
  changeAIAccess,
  type AIAccessChangeDeps,
} from "../../domains/command-door/ai-access-setting";
import { AI_APP_CONNECTORS_META_KEY } from "../../domains/command-door/ai-app-connectors";
import { defineEmailProvider } from "../../domains/email/provider-definition";
import type { EmailService } from "../../domains/email/services/email-service";
import type { EmailProviderAdapter } from "../../domains/email/types";
import { MetaService } from "../../domains/meta/services/meta-service";
import { seedAllPermissions } from "../../init/seed-permissions";
import { definePlugin } from "../../plugins/plugin-context";
import {
  createTestNextly,
  getConfiguredTestDialects,
  type TestNextly,
} from "../../plugins/test-nextly";
import { createDynamicHandlers } from "../../routeHandler";
import { SUPER_ADMIN_SLUG } from "../../services/access/super-admin";
import { ServiceContainer } from "../../services/index";
import { _resetEnvCache } from "../../shared/lib/env";
import { consoleLogger } from "../../shared/types";

const ORIGIN = "http://localhost";
const SECRET = process.env.NEXTLY_SECRET ?? "";

type Headers = Record<string, string>;
type SentOptions = Parameters<EmailProviderAdapter["send"]>[0];

/** Every email the capturing provider was handed, in order. */
const sent: SentOptions[] = [];

/** A provider that records every email and delivers it. */
const capturing = defineEmailProvider<Record<string, never>>({
  type: "capturing-ai-access",
  label: "Capturing",
  configFields: [],
  parseConfig: () => ({}),
  createAdapter: () => ({
    acceptsIdempotencyKey: true,
    send: async (options: SentOptions) => {
      sent.push(options);
      return { success: true, messageId: `captured-${sent.length}` };
    },
  }),
});

interface ActivityRow {
  id: string;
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
  origin: string = ORIGIN,
  path: string[] = ["ai-access"]
): Promise<Answer> {
  const req = new Request(`${ORIGIN}/api/${path.join("/")}`, {
    method,
    headers: {
      origin,
      ...(body !== undefined ? { "content-type": "application/json" } : {}),
      ...headers,
    },
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
  });
  const res = await createDynamicHandlers()[method](req, {
    params: Promise.resolve({ params: path }),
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

const errorOf = (answer: Answer) =>
  (answer.body.error ?? {}) as { code?: string; message?: string };

/** The addresses the captured emails went to, sorted. */
const sentTo = (): string[] => sent.flatMap(email => [email.to].flat()).sort();

for (const dialect of getConfiguredTestDialects()) {
  describe(`/api/ai-access — ${dialect}`, () => {
    let t: TestNextly;
    let meta: MetaService;
    /** The first account, an owner. */
    let owner: { headers: Headers; id: string; email: string };
    /** A second owner. */
    let secondOwner: { headers: Headers; id: string; email: string };
    /** A deactivated owner, who is told nothing. */
    let formerOwner: { id: string; email: string };
    /** A person whose custom role was given Manage AI access. */
    let steward: {
      headers: Headers;
      id: string;
      email: string;
      roleId: string;
    };
    /** A person with the seeded Admin preset role. */
    let admin: { headers: Headers; id: string };
    /** A person with the seeded Editor preset role. */
    let editor: { headers: Headers; id: string };
    /** A person who may read settings and nothing of AI access. */
    let settingsReader: { headers: Headers; id: string };
    /** A role-based key whose role holds Manage AI access. */
    let stewardKey: string;
    /** The owner's full-access key. */
    let ownerKey: string;
    /** An agent pass minted for the owner. */
    let agentPass: string;
    /** A CLI sign-in (what `nextly login` holds) minted for the owner. */
    let cliSignIn: string;

    async function roleIdOf(slug: string): Promise<string> {
      const [row] = await t.adapter.select<{ id: unknown }>("roles", {
        columns: ["id"],
        where: { and: [{ column: "slug", op: "=", value: slug }] },
      });
      expect(row, `the ${slug} role`).toBeDefined();
      return String(row.id);
    }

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

    async function sessionOf(id: string, name: string, roleId: string) {
      const token = await signAccessToken(
        await buildClaims({
          userId: id,
          email: `${name}@ai-access.test`,
          name,
          image: null,
          roleIds: [roleId],
          sessionEpoch: 0,
        }),
        SECRET
      );
      return { cookie: `nextly_session=${token}` };
    }

    async function person(
      services: ServiceContainer,
      name: string,
      roleId: string,
      isActive = true
    ) {
      const email = `${name}@ai-access.test`;
      const made = await t.nextly.users.create({
        email,
        password: "Password123!",
        data: { name, isActive },
      });
      const id = String((made.item as { id: string | number }).id);
      await services.userRoles.assignRoleToUser(id, roleId);
      return { headers: await sessionOf(id, name, roleId), id, email };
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
    async function accessRows(): Promise<ActivityRow[]> {
      const rows = await t.adapter.select<ActivityRow>("activity_log");
      return rows.filter(row => row.collection === "ai-access");
    }

    /**
     * The one row written since `before` was read, found by id: a table's
     * rows come back in no order the dialects agree on.
     */
    async function rowAddedSince(before: ActivityRow[]): Promise<ActivityRow> {
      const seen = new Set(before.map(row => String(row.id)));
      const added = (await accessRows()).filter(
        row => !seen.has(String(row.id))
      );
      expect(added).toHaveLength(1);
      return added[0];
    }

    const factsOf = (row: ActivityRow): Record<string, unknown> =>
      (typeof row.metadata === "string"
        ? JSON.parse(row.metadata)
        : row.metadata) as Record<string, unknown>;

    /** The stored record, as the database holds it. */
    async function stored(): Promise<unknown> {
      const entry = await meta.getEntry(AI_ACCESS_META_KEY);
      return entry.present ? entry.value : undefined;
    }

    /** Set the level as an owner, and forget what that sent. */
    async function setTo(level: string): Promise<void> {
      const now = (await rest("GET", owner.headers)).body.storedLevel;
      if (now !== level) {
        const answer = await rest("PATCH", owner.headers, {
          from: now,
          to: level,
        });
        expect(answer.status, answer.text).toBe(200);
      }
      sent.length = 0;
    }

    /** Record a boot's AI lock as the environment and the config set it. */
    function bootWith(variable: string | undefined, configuration = false) {
      vi.stubEnv("NEXTLY_AI", variable);
      // The admin's public origin, which the owners' email links to and
      // names the site by while Settings names none.
      vi.stubEnv("NEXT_PUBLIC_APP_URL", ORIGIN);
      _resetEnvCache();
      recordAILock({ environment: process.env, configuration });
    }

    beforeAll(async () => {
      bootWith(undefined);
      t = await createTestNextly({
        dialect,
        plugins: [
          definePlugin({
            name: "ai-access-mail",
            version: "1.0.0",
            nextly: ">=0.0.0",
            contributes: { emailProviders: [capturing] },
          } as never),
        ],
      });
      await t.nextly.emailProviders.create({
        data: {
          name: "Capturing",
          type: "capturing-ai-access",
          fromEmail: "site@ai-access.test",
          configuration: {},
          isDefault: true,
        },
      });
      const services = new ServiceContainer(t.adapter);
      await seedAllPermissions();
      await seedRolePresets(t.adapter, consoleLogger);
      // The first user an install makes is its owner.
      const root = await t.nextly.users.create({
        email: "root@ai-access.test",
        password: "Password123!",
        data: { name: "Root Owner", isActive: true },
      });
      const rootId = String((root.item as { id: string | number }).id);
      const superAdminRole = await roleIdOf(SUPER_ADMIN_SLUG);
      owner = {
        id: rootId,
        email: "root@ai-access.test",
        headers: await sessionOf(rootId, "root", superAdminRole),
      };
      secondOwner = await person(services, "second-owner", superAdminRole);
      formerOwner = await person(
        services,
        "former-owner",
        superAdminRole,
        false
      );
      const stewardRole = await t.nextly.roles.create({
        data: {
          name: "aa-steward",
          slug: "aa-steward",
          permissionIds: await permissionIds(["manage-ai-access"]),
        },
      });
      const stewardRoleId = String(stewardRole.item.id);
      steward = {
        ...(await person(services, "steward", stewardRoleId)),
        roleId: stewardRoleId,
      };
      admin = await person(services, "admin-preset", await roleIdOf("admin"));
      editor = await person(
        services,
        "editor-preset",
        await roleIdOf("editor")
      );
      const readerRole = await t.nextly.roles.create({
        data: {
          name: "aa-reader",
          slug: "aa-reader",
          permissionIds: await permissionIds(["read-settings"]),
        },
      });
      settingsReader = await person(
        services,
        "settings-reader",
        String(readerRole.item.id)
      );
      stewardKey = await keyOf(steward.id, "role-based", stewardRoleId);
      ownerKey = await keyOf(rootId, "full-access");
      const ownerClaims = await buildClaims({
        userId: rootId,
        email: "root@ai-access.test",
        name: "root",
        image: null,
        roleIds: [superAdminRole],
        sessionEpoch: 0,
      });
      agentPass = await signAccessToken(ownerClaims, SECRET, 900, "agentPass");
      cliSignIn = await signAccessToken(ownerClaims, SECRET, 900, "cliSignIn");
      meta = new MetaService(t.adapter, consoleLogger);
    }, 180_000);

    afterAll(async () => {
      await t?.destroy();
      forgetAILock();
    });

    // Each case starts unlocked, at nothing stored, with no email sent.
    beforeEach(async () => {
      bootWith(undefined);
      await meta.delete(AI_ACCESS_META_KEY);
      await meta.delete(AI_APP_CONNECTORS_META_KEY);
      sent.length = 0;
    });

    afterEach(() => {
      vi.unstubAllEnvs();
      _resetEnvCache();
    });

    it("reads Off on a fresh site, never changed and not locked, with nothing stored", async () => {
      expect(await stored()).toBeUndefined();
      const answer = await rest("GET", owner.headers);
      expect(answer.status).toBe(200);
      expect(answer.body).toEqual({
        level: "off",
        storedLevel: "off",
        lockedBy: null,
        changedAt: null,
      });
      // A person who may read settings reads it too.
      expect((await rest("GET", settingsReader.headers)).body).toEqual(
        answer.body
      );
    });

    it("moves Off to Drafts for an owner: stored with who and when, one row, one email per active owner", async () => {
      const before = await accessRows();
      const answer = await rest("PATCH", owner.headers, {
        from: "off",
        to: "drafts",
      });
      expect(answer.status, answer.text).toBe(200);
      expect(answer.body.message).toBe("AI access changed to Drafts.");
      expect(answer.body.item).toMatchObject({
        level: "drafts",
        storedLevel: "drafts",
        lockedBy: null,
      });
      expect(await stored()).toMatchObject({
        level: "drafts",
        changedBy: { type: "user", id: owner.id },
        via: "settings",
      });

      const row = await rowAddedSince(before);
      expect(row).toMatchObject({
        actorType: "user",
        userId: owner.id,
        collection: "ai-access",
        action: "update",
        entryId: "ai-access",
        entryTitle: "AI access",
      });
      expect(factsOf(row)).toEqual({
        from: "off",
        to: "drafts",
        changedFields: ["level"],
      });

      // Every active owner, the changer among them, once; not the
      // deactivated owner, nor the steward, who is not an owner.
      expect(sentTo()).toEqual([owner.email, secondOwner.email].sort());
      expect(sentTo()).not.toContain(formerOwner.email);
      for (const email of sent) {
        expect(email.subject).toBe("AI access changed to Drafts on localhost");
        expect(email.text).toContain(
          "Changed by: Root Owner (root@ai-access.test)"
        );
        expect(email.text).toContain("From: Off");
        expect(email.text).toContain("To: Drafts");
        expect(email.text).toMatch(
          /When: \d{1,2} \w{3} \d{4}, \d{2}:\d{2} UTC/
        );
      }
      const queued = await t.adapter.select<{ id: unknown }>("email_queue");
      expect(queued.length).toBeGreaterThanOrEqual(2);
    });

    it("moves Full to Off for a person whose role was given Manage AI access, emailing the owners", async () => {
      await setTo("full");
      const before = await accessRows();
      const answer = await rest("PATCH", steward.headers, {
        from: "full",
        to: "off",
      });
      expect(answer.status, answer.text).toBe(200);
      expect(answer.body.message).toBe("AI access changed to Off.");
      expect(await stored()).toMatchObject({
        level: "off",
        changedBy: { type: "user", id: steward.id },
      });
      const row = await rowAddedSince(before);
      expect(row).toMatchObject({ userId: steward.id });
      expect(factsOf(row)).toMatchObject({
        from: "full",
        to: "off",
      });
      expect(sentTo()).toEqual([owner.email, secondOwner.email].sort());
      for (const email of sent) {
        expect(email.subject).toBe("AI access changed to Off on localhost");
        expect(email.text).toContain("From: Full");
        expect(email.text).toContain("Changed by: steward");
      }
    });

    it("changes, records and emails nothing for a level already stored", async () => {
      await setTo("drafts");
      const before = (await accessRows()).length;
      const answer = await rest("PATCH", owner.headers, {
        from: "drafts",
        to: "drafts",
      });
      expect(answer.status).toBe(200);
      expect(answer.body.message).toBe("AI access is already Drafts.");
      expect(await accessRows()).toHaveLength(before);
      expect(sent).toEqual([]);
    });

    it("undoes the whole change when an owner's email cannot be queued: no level, no row, no email", async () => {
      const email = t.getService("emailService") as unknown as EmailService;
      const audience = await ownerEmailAudience(t.adapter, owner.id);
      /** The route's own parts, with the email step failing when asked to. */
      const deps = (failing: boolean): AIAccessChangeDeps => ({
        meta,
        transaction: work => t.adapter.transaction(work),
        recordChange: recordAIAccessChange,
        notifyOwners: async (moved, tx) => {
          await queueOwnerEmails(email, tx, {
            change: moved,
            audience,
            site: { name: "AI access test", origin: ORIGIN, timezone: null },
          });
          // After every owner's email is queued: all of it must go.
          if (failing) throw new Error("the email queue refused");
        },
      });
      const change = {
        from: "off",
        to: "full",
        actor: { type: "user", id: owner.id },
      } as const;
      const rowsBefore = (await accessRows()).length;
      const queuedBefore = (await t.adapter.select("email_queue")).length;

      await expect(changeAIAccess(deps(true), change)).rejects.toThrow(
        "the email queue refused"
      );
      expect(await stored()).toBeUndefined();
      expect(await accessRows()).toHaveLength(rowsBefore);
      expect(await t.adapter.select("email_queue")).toHaveLength(queuedBefore);
      expect(sent).toEqual([]);

      // The control: the same parts, the email step passing, leave all three.
      const done = await changeAIAccess(deps(false), change);
      expect(done.changed).toBe(true);
      expect(await stored()).toMatchObject({ level: "full" });
      expect(await accessRows()).toHaveLength(rowsBefore + 1);
      expect(await t.adapter.select("email_queue")).toHaveLength(
        queuedBefore + audience.owners.length
      );
      expect(sentTo()).toEqual([owner.email, secondOwner.email].sort());
    });

    it("keeps Manage AI access from the Admin preset role, through a boot's re-sync of the presets", async () => {
      const [permission] = await t.adapter.select<{ id: unknown }>(
        "permissions",
        {
          columns: ["id"],
          where: {
            and: [{ column: "slug", op: "=", value: "manage-ai-access" }],
          },
        }
      );
      expect(permission).toBeDefined();
      const holders = async (slug: string) =>
        (
          await t.adapter.select<{ permissionId: unknown }>(
            "role_permissions",
            {
              columns: ["permissionId"],
              where: {
                and: [
                  { column: "roleId", op: "=", value: await roleIdOf(slug) },
                ],
              },
            }
          )
        ).map(row => String(row.permissionId));
      expect(await holders("admin")).not.toContain(String(permission.id));
      // The control: the Admin preset holds other system permissions.
      expect((await holders("admin")).length).toBeGreaterThan(0);
      // A boot's re-sync of the presets gives it to no existing Admin role.
      await seedRolePresets(t.adapter, consoleLogger);
      expect(await holders("admin")).not.toContain(String(permission.id));
    });

    it.each([
      ["an editor", () => editor.headers, 403],
      ["a person with the Admin preset role", () => admin.headers, 403],
      [
        "a person who may only read settings",
        () => settingsReader.headers,
        403,
      ],
      ["no one signed in", () => ({}), 401],
    ])(
      "refuses a change from %s, and nothing moves",
      async (_name, headers, status) => {
        const before = (await accessRows()).length;
        const answer = await rest("PATCH", headers(), {
          from: "off",
          to: "full",
        });
        expect(answer.status).toBe(status);
        expect(await stored()).toBeUndefined();
        expect(await accessRows()).toHaveLength(before);
        expect(sent).toEqual([]);
      }
    );

    it("names AI access when it refuses an admin", async () => {
      const answer = await rest("PATCH", admin.headers, {
        from: "off",
        to: "full",
      });
      expect(errorOf(answer).message).toContain("AI access");
    });

    it.each([
      ["an API key whose role holds Manage AI access", () => stewardKey],
      ["an owner's full-access key", () => ownerKey],
    ])(
      "refuses %s, reading or changing, and nothing moves",
      async (_name, key) => {
        const headers = { authorization: `Bearer ${key()}` };
        const read = await rest("GET", headers);
        expect(read.status).toBe(403);
        expect(errorOf(read).message).toBe(
          "Only a signed-in person can see AI access."
        );
        const change = await rest("PATCH", headers, {
          from: "off",
          to: "full",
        });
        expect(change.status).toBe(403);
        expect(errorOf(change).message).toBe(
          "Only a signed-in person can manage AI access."
        );
        expect(await stored()).toBeUndefined();
        expect(sent).toEqual([]);
      }
    );

    it.each([
      ["an agent pass", () => agentPass],
      ["the CLI's sign-in", () => cliSignIn],
    ])(
      "refuses %s, as a bearer token or the session cookie, and nothing moves",
      async (_name, token) => {
        for (const headers of [
          { authorization: `Bearer ${token()}` } as Headers,
          { cookie: `nextly_session=${token()}` },
        ]) {
          expect((await rest("GET", headers)).status).toBe(401);
          expect(
            (await rest("PATCH", headers, { from: "off", to: "full" })).status
          ).toBe(401);
        }
        expect(await stored()).toBeUndefined();
        expect(sent).toEqual([]);
      }
    );

    it("refuses a change from another site's page before anything moves", async () => {
      const before = (await accessRows()).length;
      const answer = await rest(
        "PATCH",
        owner.headers,
        { from: "off", to: "full" },
        "https://elsewhere.example"
      );
      expect(answer.status).toBe(403);
      expect(errorOf(answer).code).toBe("CSRF_FAILED");
      expect(await stored()).toBeUndefined();
      expect(await accessRows()).toHaveLength(before);
      expect(sent).toEqual([]);
    });

    it.each([
      ["a level it does not know", { from: "off", to: "everything" }],
      ["no level it came from", { to: "full" }],
      ["a field it does not take", { from: "off", to: "full", by: "me" }],
    ])("refuses %s, and nothing moves", async (_name, body) => {
      const answer = await rest("PATCH", owner.headers, body);
      expect(answer.status).toBe(400);
      expect(await stored()).toBeUndefined();
    });

    it.each([
      [
        "NEXTLY_AI=off",
        "off",
        false,
        "NEXTLY_AI=off",
        "where the site is deployed",
      ],
      [
        'the config\'s ai: "off"',
        undefined,
        true,
        'ai: "off"',
        "Nextly config",
      ],
    ] as const)(
      "reads Off under %s, naming it and keeping the stored Full; refuses a change; reads Full again once unlocked",
      async (_name, variable, configuration, lockedBy, where) => {
        await setTo("full");
        const record = await stored();
        const rowsBefore = (await accessRows()).length;
        bootWith(variable, configuration);

        const read = await rest("GET", owner.headers);
        expect(read.status).toBe(200);
        expect(read.body).toMatchObject({
          level: "off",
          storedLevel: "full",
          lockedBy,
        });

        for (const to of ["off", "drafts"]) {
          const change = await rest("PATCH", owner.headers, {
            from: "full",
            to,
          });
          expect(change.status).toBe(409);
          expect(errorOf(change).message).toContain(lockedBy);
          expect(errorOf(change).message).toContain(where);
        }
        expect(await stored()).toEqual(record);
        expect(await accessRows()).toHaveLength(rowsBefore);
        expect(sent).toEqual([]);

        bootWith(undefined);
        expect((await rest("GET", owner.headers)).body).toMatchObject({
          level: "full",
          storedLevel: "full",
          lockedBy: null,
        });
      }
    );

    it("refuses a change made from a level someone else has changed since", async () => {
      await setTo("drafts");
      const before = (await accessRows()).length;
      const answer = await rest("PATCH", secondOwner.headers, {
        from: "off",
        to: "full",
      });
      expect(answer.status).toBe(409);
      expect(errorOf(answer).message).toBe(
        "AI access was changed to Drafts by someone else. Reload to see it, then choose again."
      );
      expect(await stored()).toMatchObject({ level: "drafts" });
      expect(await accessRows()).toHaveLength(before);
      expect(sent).toEqual([]);
    });

    it("lands exactly one of two changes sent at once from the same level, the other refused", async () => {
      // Both read Off; on a first change neither has a row to lock, and on
      // MySQL each locked read takes a gap lock the other's insert waits on.
      // Several rounds, since which way a race falls varies.
      for (let round = 0; round < 6; round++) {
        await meta.delete(AI_ACCESS_META_KEY);
        sent.length = 0;
        const rowsBefore = (await accessRows()).length;
        const answers = await Promise.all([
          rest("PATCH", owner.headers, { from: "off", to: "drafts" }),
          rest("PATCH", secondOwner.headers, { from: "off", to: "full" }),
        ]);
        const statuses = answers.map(answer => answer.status).sort();
        expect(
          statuses,
          `round ${round}: ${answers.map(answer => answer.text).join(" | ")}`
        ).toEqual([200, 409]);
        const winner = answers.find(answer => answer.status === 200);
        const level = (winner?.body.item as { level: string }).level;
        expect(await stored()).toMatchObject({ level });
        expect(await accessRows(), `round ${round}`).toHaveLength(
          rowsBefore + 1
        );
        expect(sentTo()).toEqual([owner.email, secondOwner.email].sort());
      }
    });

    describe("who may connect AI apps", () => {
      const who = (
        method: "GET" | "PATCH",
        headers: Headers,
        body?: unknown,
        origin?: string
      ) =>
        rest(method, headers, body, origin, ["ai-access", "who-may-connect"]);
      const storedWho = async () =>
        (await meta.getEntry(AI_APP_CONNECTORS_META_KEY)).present;
      const toSuperAdmins = { version: null, to: { who: "super-admins" } };

      it("names the site's own roles a fresh site leaves out, to a person who manages AI access", async () => {
        const answer = await who("GET", steward.headers);
        expect(answer.status, answer.text).toBe(200);
        expect(answer.body).toMatchObject({
          choice: { who: "default" },
          version: null,
          changedAt: null,
        });
        const names = (key: "roles" | "leftOut") =>
          (answer.body[key] as { name: string }[]).map(({ name }) => name);
        expect(names("leftOut")).toEqual(
          AI_APP_CONNECTORS_DEFAULT.letsIn({ isSystem: false })
            ? []
            : ["aa-reader", "aa-steward"]
        );
        expect(names("roles")).toEqual(
          expect.arrayContaining(["Admin", "Editor", "aa-reader"])
        );
        expect(names("roles")).not.toContain("Public");
      });

      it.each([
        ["a person who may only read settings", () => settingsReader.headers],
        ["a person with the Admin preset role", () => admin.headers],
        [
          "an API key whose role holds Manage AI access",
          () => ({ authorization: `Bearer ${stewardKey}` }),
        ],
        [
          "an owner's full-access key",
          () => ({ authorization: `Bearer ${ownerKey}` }),
        ],
      ])(
        "is neither read nor changed by %s",
        async (_name, headers: () => Headers) => {
          const read = await who("GET", headers());
          expect(read.status).toBe(403);
          expect(read.text).not.toContain("aa-steward");
          expect((await who("PATCH", headers(), toSuperAdmins)).status).toBe(
            403
          );
          expect(await storedWho()).toBe(false);
          expect(sent).toEqual([]);
        }
      );

      it("is not changed from another site's page", async () => {
        const answer = await who(
          "PATCH",
          owner.headers,
          toSuperAdmins,
          "https://elsewhere.example"
        );
        expect(answer.status).toBe(403);
        expect(errorOf(answer).code).toBe("CSRF_FAILED");
        expect(await storedWho()).toBe(false);
      });

      it("moves to a chosen role: stored, one row with its id, one email per active owner with its name", async () => {
        const before = await accessRows();
        const answer = await who("PATCH", owner.headers, {
          version: null,
          to: { who: "chosen", roleIds: [steward.roleId] },
        });
        expect(answer.status, answer.text).toBe(200);
        expect(answer.body.message).toBe(
          "Who may connect AI apps changed to Chosen roles (aa-steward)."
        );
        const row = await rowAddedSince(before);
        expect(row).toMatchObject({
          userId: owner.id,
          entryId: "who-may-connect",
          entryTitle: "Who may connect AI apps",
        });
        expect(factsOf(row)).toEqual({
          setting: "who-may-connect",
          from: "default",
          to: "chosen",
          fromRoles: [],
          toRoles: [steward.roleId],
          changedFields: ["who-may-connect"],
        });
        expect(sentTo()).toEqual([owner.email, secondOwner.email].sort());
        expect(sent[0]?.subject).toContain("Chosen roles (aa-steward)");
      });

      it("refuses the Public role, and nothing moves", async () => {
        // The built-in role visitors are judged by, as a start makes it.
        const now = new Date();
        await t.adapter.insert("roles", {
          id: "aa-public",
          name: "Public",
          slug: PUBLIC_ROLE_SLUG,
          level: 0,
          isSystem: true,
          createdAt: now,
          updatedAt: now,
        });
        const answer = await who("PATCH", owner.headers, {
          version: null,
          to: { who: "chosen", roleIds: ["aa-public"] },
        });
        expect(answer.status).toBe(400);
        expect(await storedWho()).toBe(false);
      });

      it("lands exactly one of two changes sent at once, the other refused", async () => {
        for (let round = 0; round < 4; round++) {
          await meta.delete(AI_APP_CONNECTORS_META_KEY);
          const before = (await accessRows()).length;
          const answers = await Promise.all([
            who("PATCH", owner.headers, toSuperAdmins),
            who("PATCH", secondOwner.headers, {
              version: null,
              to: { who: "chosen", roleIds: [steward.roleId] },
            }),
          ]);
          expect(
            answers.map(answer => answer.status).sort(),
            `round ${round}: ${answers.map(answer => answer.text).join(" | ")}`
          ).toEqual([200, 409]);
          expect(await accessRows()).toHaveLength(before + 1);
        }
      });
    });

    it("answers a verb it does not serve as not allowed", async () => {
      const req = new Request(`${ORIGIN}/api/ai-access`, {
        method: "DELETE",
        headers: { origin: ORIGIN, ...owner.headers },
      });
      const res = await createDynamicHandlers().DELETE(req, {
        params: Promise.resolve({ params: ["ai-access"] }),
      });
      expect(res.status).toBe(405);
      expect(await stored()).toBeUndefined();
    });
  });
}
