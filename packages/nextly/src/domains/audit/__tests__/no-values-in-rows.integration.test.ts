/**
 * No row of any kind stores a value, content, a password, a token or a key.
 *
 * Every declared kind is written once, by a driver of its own: through its
 * real path where this harness reaches it (an entry's and a Single's saves, a
 * role given and taken, an API key made, changed and revoked, an account
 * deleted, a sign-in and a failed one), and otherwise through the writer its
 * call site uses (the security writer, the settings recorder, a plugin's
 * `ctx.audit`) with the event its call site builds. Each is handed a marker
 * in every input that is a value: a field's content, a password, a key's
 * description, and facts its kind does not declare, some shaped as a
 * credential. Then every column of every row of both trails is searched for
 * the marker.
 *
 * Names, ids, counts and titles are a row's own facts and carry no marker
 * here. The suite fails when a declared kind has no driver, so a kind added
 * later is held to this too.
 *
 * @module domains/audit/__tests__/no-values-in-rows.integration.test
 */
// Sessions sign with `env.NEXTLY_SECRET`; set before any module reads env.
process.env.NEXTLY_SECRET =
  process.env.NEXTLY_SECRET ??
  "test-secret-must-be-at-least-32-characters-long!!";

import { afterEach, describe, expect, it } from "vitest";

import { defineCollection, defineSingle, text } from "../../../config";
import { createPluginAudit } from "../../../plugins/plugin-audit-provider";
import {
  createTestNextly,
  getConfiguredTestDialects,
  type TestDialect,
  type TestNextly,
} from "../../../plugins/test-nextly";
import { ServiceContainer } from "../../../services/index";
import { buildAuditLogWriter, type AuditEvent } from "../audit-log-writer";
import { CONTENT_ACTIVITY_KINDS } from "../record-activity";
import { recordSettingsActivity } from "../record-settings-activity";
import { SECURITY_KINDS, type SecurityKind } from "../security-kinds";
import {
  SETTINGS_ACTIVITY_KINDS,
  type SettingsActivityNamespace,
} from "../settings-activity-namespaces";

import { makeRole, makeUser, rest } from "./security-rows-fixture";

/** What no stored column may hold, in any spelling the inputs use. */
const MARKER = /marker-?7f3c/i;
/** A value marked so a row holding any part of it is found. */
const VALUE = "marker-7f3c the content of a field";
/** A credential's shape, holding the marker: dropped even where declared. */
const TOKEN = "ghp_marker7f3cABCDEFGHIJKLMNOP0123456789";
/** A password holding the marker. */
const PASSWORD = "Str0ng-marker-7f3c-P@ss!";

let current: TestNextly | undefined;
afterEach(async () => {
  await current?.destroy();
  current = undefined;
});

/** Who and what each driver acts on. */
interface Install {
  t: TestNextly;
  admin: string;
  person: string;
  personEmail: string;
  role: string;
}

async function boot(dialect: TestDialect): Promise<Install> {
  const t = await createTestNextly({
    dialect,
    collections: [
      defineCollection({
        slug: "posts",
        fields: [text({ name: "title" }), text({ name: "body" })],
      }),
    ],
    singles: [
      defineSingle({
        slug: "site",
        label: { singular: "Site" },
        fields: [text({ name: "siteName" }), text({ name: "footer" })],
      }),
    ],
  });
  current = t;
  // The install's first account is made super-admin by its creation.
  const admin = await makeUser(t, "admin@example.com");
  const personEmail = "person@example.com";
  const person = await new ServiceContainer(t.adapter).users.createLocalUser({
    email: personEmail,
    name: "Person",
    password: PASSWORD,
    isActive: true,
    emailVerification: "admin-vouched",
  });
  return {
    t,
    admin,
    person: String(person.id),
    personEmail,
    role: await makeRole(t, "desk-editor"),
  };
}

function auditWriter(t: TestNextly) {
  return buildAuditLogWriter(name =>
    t.getService(name as Parameters<TestNextly["getService"]>[0])
  );
}

/** Facts no kind declares, holding the marker, one of them credential-shaped. */
const UNDECLARED = { note: VALUE, token: TOKEN, password: PASSWORD };

/**
 * A security event as its call site builds it, with the undeclared facts
 * beside its own and the credential in a declared fact too.
 */
function seamEvent(
  kind: SecurityKind,
  own: Record<string, unknown>,
  parties: Partial<AuditEvent> = {}
): AuditEvent {
  return { kind, ...parties, metadata: { ...own, ...UNDECLARED } };
}

/** Assert a REST call answered `status`. */
async function expectStatus(res: Response, status: number): Promise<Response> {
  expect(res.status, await res.clone().text()).toBe(status);
  return res;
}

type Driver = (i: Install) => Promise<void>;

/** A settings row of `namespace`, with its own facts and the undeclared ones. */
function settingsDriver(
  namespace: SettingsActivityNamespace,
  own: Record<string, unknown>
): Driver {
  return async i => {
    await recordSettingsActivity({
      action: "update",
      collection: namespace,
      entityId: "e1",
      entityTitle: "Settings entry",
      changedFields: ["host"],
      metadata: { ...own, ...UNDECLARED },
      actor: { type: "user", id: i.admin },
      required: true,
    });
  };
}

const PREVIEW_SCOPE = {
  scope: "collection",
  collection: "posts",
  entryId: "p1",
};

/** One driver per declared security kind. */
const SECURITY_DRIVERS: Record<SecurityKind, Driver> = {
  "csrf-failed": async i => {
    await auditWriter(i.t).write(
      seamEvent("csrf-failed", { path: "auth/login", method: "POST" })
    );
  },
  "login-failed": async i => {
    await expect(
      i.t.nextly.login({ email: i.personEmail, password: `${PASSWORD}-wrong` })
    ).rejects.toBeDefined();
  },
  "login-succeeded": async i => {
    await i.t.nextly.login({ email: i.personEmail, password: PASSWORD });
  },
  "password-changed": async i => {
    await auditWriter(i.t).write(
      seamEvent(
        "password-changed",
        {},
        { actorUserId: i.person, targetUserId: i.person }
      )
    );
  },
  "preview-link-minted": async i => {
    await auditWriter(i.t).write(
      seamEvent(
        "preview-link-minted",
        { ...PREVIEW_SCOPE, linkId: TOKEN, generation: 1 },
        { actorUserId: i.admin }
      )
    );
  },
  "preview-link-revoked": async i => {
    await auditWriter(i.t).write(
      seamEvent(
        "preview-link-revoked",
        { ...PREVIEW_SCOPE, linkId: "l1" },
        { actorUserId: i.admin }
      )
    );
  },
  "preview-links-revoked": async i => {
    await auditWriter(i.t).write(
      seamEvent(
        "preview-links-revoked",
        { generation: 2, authMethod: "session" },
        { actorUserId: i.admin }
      )
    );
  },
  "role-assigned": async i => {
    await expectStatus(
      await rest({ session: i.admin }, "POST", ["users", i.person, "roles"], {
        roleId: i.role,
      }),
      200
    );
  },
  "role-revoked": async i => {
    await expectStatus(
      await rest({ session: i.admin }, "DELETE", [
        "users",
        i.person,
        "roles",
        i.role,
      ]),
      200
    );
  },
  // The key's own three rows: made with a marked description, changed to
  // another, and revoked. The key itself, which the create answers with, is
  // searched for by `keyParts` below.
  "api-key-created": async i => {
    const res = await expectStatus(
      await rest({ session: i.admin }, "POST", ["api-keys"], {
        name: "build key",
        description: VALUE,
        tokenType: "read-only",
        expiresIn: "30d",
      }),
      201
    );
    const { item } = (await res.json()) as {
      item: { key: string; doc: { id: string } };
    };
    createdKey = item.key;
    createdKeyId = item.doc.id;
  },
  "api-key-updated": async i => {
    await expectStatus(
      await rest({ session: i.admin }, "PATCH", ["api-keys", createdKeyId], {
        description: `${VALUE} changed`,
      }),
      200
    );
  },
  "api-key-revoked": async i => {
    await expectStatus(
      await rest({ session: i.admin }, "DELETE", ["api-keys", createdKeyId]),
      200
    );
  },
  "collection-super-admin-access-changed": async i => {
    await auditWriter(i.t).write(
      seamEvent(
        "collection-super-admin-access-changed",
        {
          collection: "posts",
          before: "open",
          after: "closed",
          source: "admin",
        },
        { actorUserId: i.admin }
      )
    );
  },
  "file.downloaded": async i => {
    await auditWriter(i.t).write(
      seamEvent(
        "file.downloaded",
        { collection: "posts", id: "f1", delivery: "redirect" },
        { actorUserId: i.admin, actorKind: "staff" }
      )
    );
  },
  // Last: the account it deletes is the one the drivers above act on.
  "user-deleted": async i => {
    await expectStatus(
      await rest({ session: i.admin }, "DELETE", ["users", i.person]),
      200
    );
  },
};

/** The key the create driver made, searched for in every row. */
let createdKey = "";
let createdKeyId = "";

/** One driver per declared settings namespace. */
const SETTINGS_DRIVERS: Record<SettingsActivityNamespace, Driver> = {
  "email-providers": settingsDriver("email-providers", {
    providerType: "smtp",
  }),
  "email-templates": settingsDriver("email-templates", {
    templateKind: "auth",
  }),
  settings: settingsDriver("settings", { plugin: "seo" }),
  "content-releases": settingsDriver("content-releases", { state: "draft" }),
  "email-deliveries": settingsDriver("email-deliveries", { found: true }),
};

const AS_ADMIN = (i: Install) => ({
  overrideAccess: true as const,
  user: { id: i.admin, email: "admin@example.com" },
  actor: { type: "user" as const, id: i.admin },
});

/** One driver per content kind, each saving a marked field and changing it. */
const CONTENT_DRIVERS: Record<keyof typeof CONTENT_ACTIVITY_KINDS, Driver> = {
  collection: async i => {
    const handler = i.t.getService("collectionsHandler");
    const created = await handler.createEntry(
      { collectionName: "posts", ...AS_ADMIN(i) },
      { title: "A post", body: VALUE }
    );
    const id = (created.data as { id: string }).id;
    await handler.updateEntry(
      { collectionName: "posts", entryId: id, ...AS_ADMIN(i) },
      { body: `${VALUE} edited`, _overwrite: true }
    );
  },
  single: async i => {
    const singles = i.t.getService("singleEntryService");
    const user = { id: i.admin, name: "Admin", email: "admin@example.com" };
    await singles.update(
      "site",
      { siteName: "Acme", footer: VALUE, _overwrite: true },
      { overrideAccess: true, user }
    );
    await singles.update(
      "site",
      { footer: `${VALUE} edited`, _overwrite: true },
      { overrideAccess: true, user }
    );
  },
};

/** A plugin's own kind, written through its `ctx.audit`. */
const PLUGIN_KIND = "acme-auth.identity-linked";
const pluginDriver: Driver = async i => {
  const audit = createPluginAudit({
    name: "@acme/auth",
    version: "1.0.0",
    nextly: "*",
    contributes: {
      audit: {
        kinds: [
          {
            kind: PLUGIN_KIND,
            type: "security",
            label: "Identity linked",
            metadataKeys: ["provider", "subject"],
          },
        ],
      },
    },
  });
  await audit.write({
    kind: PLUGIN_KIND,
    actorUserId: i.admin,
    targetUserId: i.admin,
    metadata: { provider: "google", subject: TOKEN, note: VALUE },
  });
};

/**
 * A plugin declaring its kinds the older way, without a Type: one kind with
 * keys and one without, written through its `ctx.audit`.
 */
const OLDER_KIND = "acme-legacy.linked";
const OLDER_BARE_KIND = "acme-legacy.unlinked";
const olderPluginDriver: Driver = async i => {
  const audit = createPluginAudit({
    name: "@acme/legacy",
    version: "1.0.0",
    nextly: "*",
    contributes: {
      audit: {
        kinds: [
          { kind: OLDER_KIND, metadataKeys: ["provider"] },
          { kind: OLDER_BARE_KIND },
        ],
      },
    },
  });
  await audit.write({
    kind: OLDER_KIND,
    actorUserId: i.admin,
    targetUserId: i.admin,
    metadata: { provider: "github", note: VALUE },
  });
  await audit.write({
    kind: OLDER_BARE_KIND,
    actorUserId: i.admin,
    targetUserId: i.admin,
    metadata: { provider: "github" },
  });
};

/** A stored row's metadata, decoded: JSON on PostgreSQL and MySQL, text on SQLite. */
function decoded(metadata: unknown): Record<string, unknown> | null {
  return typeof metadata === "string"
    ? (JSON.parse(metadata) as Record<string, unknown>)
    : ((metadata as Record<string, unknown> | null) ?? null);
}

/** Every column of every row of `table`, as text. */
async function storedText(t: TestNextly, table: string): Promise<string[]> {
  const rows = await t.adapter.select<Record<string, unknown>>(table);
  return rows.map(row =>
    Object.values(row)
      .map(value =>
        typeof value === "string" ? value : JSON.stringify(value ?? null)
      )
      .join("\n")
  );
}

describe("every declared kind has a driver", () => {
  it("covers each security kind, settings namespace and content kind", () => {
    expect(Object.keys(SECURITY_DRIVERS).sort()).toEqual(
      Object.keys(SECURITY_KINDS).sort()
    );
    expect(Object.keys(SETTINGS_DRIVERS).sort()).toEqual(
      Object.keys(SETTINGS_ACTIVITY_KINDS).sort()
    );
    expect(Object.keys(CONTENT_DRIVERS).sort()).toEqual(
      Object.keys(CONTENT_ACTIVITY_KINDS).sort()
    );
  });
});

describe.each(getConfiguredTestDialects())(
  "no value, content or secret in any row (%s)",
  dialect => {
    it("stores no marker in any column of any row, of every kind", async () => {
      const i = await boot(dialect);
      for (const drive of [
        ...Object.values(CONTENT_DRIVERS),
        ...Object.values(SETTINGS_DRIVERS),
        pluginDriver,
        olderPluginDriver,
        ...Object.values(SECURITY_DRIVERS),
      ]) {
        await drive(i);
      }

      // The control: each kind wrote its row, so the search below is over
      // rows that exist rather than satisfied by their absence.
      const audit = await i.t.adapter.select<{ kind: string }>("audit_log");
      expect(new Set(audit.map(row => row.kind))).toEqual(
        new Set([
          ...Object.keys(SECURITY_KINDS),
          PLUGIN_KIND,
          OLDER_KIND,
          OLDER_BARE_KIND,
        ])
      );
      const activity = await i.t.adapter.select<{
        collection: string;
        subjectKind: string | null;
      }>("activity_log");
      const filed = new Set(
        activity.map(row =>
          row.subjectKind === "settings" ? row.collection : row.subjectKind
        )
      );
      for (const kind of [
        ...Object.keys(SETTINGS_ACTIVITY_KINDS),
        ...Object.keys(CONTENT_ACTIVITY_KINDS),
      ]) {
        expect(filed, kind).toContain(kind);
      }

      for (const table of ["activity_log", "audit_log"]) {
        const text = await storedText(i.t, table);
        expect(
          text.filter(row => MARKER.test(row)),
          table
        ).toEqual([]);
        expect(createdKey).not.toBe("");
        const secret = createdKey.split("_").at(-1) ?? createdKey;
        expect(
          text.filter(row => row.includes(createdKey) || row.includes(secret)),
          table
        ).toEqual([]);
      }

      // And the facts each kind does declare were kept: a writer that dropped
      // every fact would pass the search above.
      const stored = await i.t.adapter.select<{
        kind: string;
        metadata: unknown;
      }>("audit_log");
      const metadataOf = (kind: string) =>
        decoded(stored.find(row => row.kind === kind)?.metadata);
      expect(metadataOf("role-assigned")).toMatchObject({
        roleId: i.role,
        role: "desk-editor",
      });
      expect(metadataOf(PLUGIN_KIND)).toEqual({ provider: "google" });
      // A plugin declaring its kinds the older way keeps what it kept before:
      // its declared keys, and none on a kind that declared none.
      expect(metadataOf(OLDER_KIND)).toEqual({ provider: "github" });
      expect(metadataOf(OLDER_BARE_KIND) ?? {}).toEqual({});
    });
  }
);
