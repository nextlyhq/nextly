/**
 * No row of any kind stores a value, content, a password, a token or a key,
 * and no real writer loses a fact it writes.
 *
 * Every declared kind is written by a driver of its own, through its real
 * call site wherever this harness reaches one: an entry's and a Single's
 * saves, every settings recorder, a sign-in and a failed one, a password
 * change and a change refused by the cross-site check (through the auth
 * router), a preview link made and revoked one way and every way (REST), a
 * role given and taken, an API key made, changed and revoked, an account
 * deleted, a collection closed to owners from the configuration, and a
 * plugin's `ctx.audit`. Only the private-file download is written through the
 * security writer with the event its call site builds, as the harness serves
 * no private files. Markers go into every input that is a value: a field's
 * content, a password, a key's description. A few writes through the seams
 * add facts no kind declares, some credential-shaped, to show the seams drop
 * them. Then every column of every row of both trails is searched for the
 * marker.
 *
 * Every fact-drop warning the run gives is held to exactly the deliberate
 * ones, so a real call site whose fact is dropped fails here.
 *
 * Names, ids, counts and titles are a row's own facts and carry no marker
 * here. The one exception is the short list of safe settings whose before
 * and after a row keeps: the role driver renames a role with a marked name,
 * so exactly that pair, `values.name` on the role's own row, holds the
 * marker, and the search skips exactly it. The suite fails when a declared kind has no driver, so a kind added
 * later is held to this too.
 *
 * @module domains/audit/__tests__/no-values-in-rows.integration.test
 */
// Sessions sign with `env.NEXTLY_SECRET`; set before any module reads env.
process.env.NEXTLY_SECRET =
  process.env.NEXTLY_SECRET ??
  "test-secret-must-be-at-least-32-characters-long!!";

import { randomUUID } from "node:crypto";

import {
  afterAll,
  afterEach,
  beforeAll,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import { z } from "zod";

import { buildAuthRouterDeps } from "../../../auth/handlers/deps-bridge";
import { routeAuthRequest } from "../../../auth/handlers/router";
import { defineCollection, defineSingle, text } from "../../../config";
import { recordDeclaredClosedMarks } from "../../../init/record-declared-closed-marks";
import { getNextlyLogger } from "../../../observability/logger";
import { runWithRequestCaller } from "../../../auth/caller-scope";
import { createPluginAudit } from "../../../plugins/plugin-audit-provider";
import { definePlugin } from "../../../plugins/plugin-context";
import {
  createTestNextly,
  getConfiguredTestDialects,
  type TestDialect,
  type TestNextly,
} from "../../../plugins/test-nextly";
import { createDynamicHandlers } from "../../../routeHandler";
import { _resetEnvCache } from "../../../shared/lib/env";
import { writeOperation } from "../../../operations/__tests__/fixtures";
import type { OperationRunContext } from "../../../operations/definition";
import { assembleOperationList } from "../../../operations/list";
import { SITE_ACTIVITY_LOG } from "../../../operations/run/activity";
import { LOCAL_AND_DEPLOY_APPROVALS } from "../../../operations/run/approval";
import { LOCAL_SITE } from "../../../operations/run/local-site";
import type { RunCaller } from "../../../operations/run/request";
import {
  EXTERNAL_IDENTITIES_TABLE,
  externalIdentityKeyDigest,
} from "../../../schemas/external-identities";
import { ServiceContainer } from "../../../services/index";
import { container } from "../../../di/container";
import { defineJob, type JobRegistry } from "../../jobs/job-registry";
import { JobsRepository } from "../../jobs/jobs-repository";
import { recordAddressSearch } from "../../email/address-search-activity";
import { defineSuperAdminEmail } from "../../email/plugin-super-admin-email";
import { recordProviderActivity } from "../../email/provider-activity";
import { recordQueuedEmailActivity } from "../../email/queued-email-activity";
import { recordTemplateActivity } from "../../email/template-activity";
import { MemoryPrivateStorage } from "../../files/__tests__/memory-private-storage";
import { valueFingerprint } from "../../i18n/provenance/value-fingerprint";
import { submitSuggestion } from "../../i18n/pipeline/suggestions";
import { fieldUnit } from "../../i18n/pipeline/unit-address";
import { announcePluginSettingsChange } from "../../plugins/settings-activity";
import { recordSchemaSave } from "../../schema/builder-save/schema-activity";
import type { WebhookEndpointService } from "../../webhooks/services/webhook-endpoint-service";
import { buildAuditLogWriter, type AuditEvent } from "../audit-log-writer";
import { CONTENT_ACTIVITY_KINDS } from "../record-activity";
import { recordSettingsActivity } from "../record-settings-activity";
import { resolveAuditRetentionConfig } from "../retention-config";
import {
  checkTransaction,
  recordRetentionWindowChange,
} from "../retention-window-check";
import { SECURITY_KINDS, type SecurityKind } from "../security-kinds";
import {
  finishSystemRun,
  forgetRecordedSystemWrites,
  openSystemRun,
  recordSystemRun,
  runInSystemRun,
  systemRunTargetFor,
} from "../system-run";
import {
  SETTINGS_ACTIVITY_KINDS,
  type SettingsActivityNamespace,
} from "../settings-activity-namespaces";

import {
  makeRole,
  makeUser,
  rest,
  sessionCookie,
} from "./security-rows-fixture";

/** An origin to read a path-only invite link against: the site has no address set. */
const SITE = "http://site.invalid";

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
  /** An entry a preview link is made for. */
  page: { collection: string; entryId: string };
  /** A page whose fields are marked, for a release to hold. */
  marked: { collection: string; entryId: string };
  /** The private files the files collection keeps. */
  storage: MemoryPrivateStorage;
}

/** A collection whose entries are private files. */
const FILES = "contracts";
/** A collection translated into Spanish, whose translations are reviewed. */
const NOTES = "notes";

/** A plugin declaring one email to the site's owners. */
const OWNER_MAIL_PLUGIN = definePlugin({
  name: "@test/owner-mail",
  version: "1.0.0",
  nextly: ">=0.0.0",
  contributes: {
    superAdminEmails: [
      defineSuperAdminEmail({
        event: "providers-changed",
        label: "Providers changed",
        why: "Content may go somewhere new.",
      }),
    ],
  },
});

async function boot(dialect: TestDialect): Promise<Install> {
  const storage = new MemoryPrivateStorage();
  const t = await createTestNextly({
    dialect,
    storagePlugins: [storage.plugin([FILES])],
    // A plugin that may email the owners, so its event can be turned off.
    plugins: [OWNER_MAIL_PLUGIN],
    localization: { locales: ["en", "es"], defaultLocale: "en" },
    collections: [
      defineCollection({
        slug: FILES,
        files: {
          visibility: "private" as const,
          accept: ["application/pdf"],
          maxSize: 64 * 1024,
        },
        fields: [text({ name: "note" })],
      }),
      defineCollection({
        slug: NOTES,
        localized: true,
        fields: [text({ name: "title", localized: true })],
      }),
      defineCollection({
        slug: "posts",
        fields: [text({ name: "title" }), text({ name: "body" })],
      }),
      // Kept in drafts with a preview, so a preview link can be made for it.
      defineCollection({
        slug: "pages",
        status: true,
        versions: { drafts: true },
        fields: [text({ name: "slug" }), text({ name: "title" })],
        admin: { preview: { url: entry => `/pages/${String(entry.slug)}` } },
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
  const page = await t.getService("collectionsHandler").createEntry(
    {
      collectionName: "pages",
      overrideAccess: true,
      user: { id: admin, email: "admin@example.com" },
      actor: { type: "user", id: admin },
    },
    { slug: "about", title: "About" }
  );
  const marked = await t.getService("collectionsHandler").createEntry(
    {
      collectionName: "pages",
      overrideAccess: true,
      user: { id: admin, email: "admin@example.com" },
      actor: { type: "user", id: admin },
    },
    { slug: VALUE, title: "Marked page" }
  );
  return {
    t,
    admin,
    marked: {
      collection: "pages",
      entryId: (marked.data as { id: string }).id,
    },
    person: String(person.id),
    personEmail,
    role: await makeRole(t, "desk-editor"),
    page: {
      collection: "pages",
      entryId: (page.data as { id: string }).id,
    },
    storage,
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

/** The origin the auth router's requests come from, its own. */
const ORIGIN = "http://localhost";

// The invite driver's link needs the site's address. These requests carry no
// address the site has said is its own (no Host, and not under `next dev`),
// so the address is set as a site behind such requests would set it. The
// environment is validated once and cached, so the cache is dropped around it.
beforeAll(() => {
  vi.stubEnv("NEXT_PUBLIC_APP_URL", ORIGIN);
  _resetEnvCache();
});
afterAll(() => {
  vi.unstubAllEnvs();
  _resetEnvCache();
});

/**
 * A password change through the auth router, as the admin's form sends it:
 * signed in as the person, with the cross-site token pair when `csrf`.
 */
async function changePassword(i: Install, csrf: boolean): Promise<Response> {
  const session = await sessionCookie(i.person);
  const response = await routeAuthRequest(
    new Request(`${ORIGIN}/admin/api/auth/change-password`, {
      method: "PATCH",
      headers: {
        "content-type": "application/json",
        origin: ORIGIN,
        cookie: csrf ? `${session}; nextly_csrf=tok` : session,
      },
      body: JSON.stringify({
        ...(csrf ? { csrfToken: "tok" } : {}),
        currentPassword: PASSWORD,
        newPassword: `${PASSWORD}-next`,
      }),
    }),
    "change-password",
    buildAuthRouterDeps(name =>
      i.t.getService(name as Parameters<TestNextly["getService"]>[0])
    )
  );
  expect(response).not.toBeNull();
  return response as Response;
}

/** A preview-links call through the route handler, as the admin makes it. */
async function previewLinks(
  i: Install,
  segments: string[],
  body: unknown
): Promise<Response> {
  const path = ["preview-links", ...segments];
  return createDynamicHandlers().POST(
    new Request(`${ORIGIN}/api/${path.join("/")}`, {
      method: "POST",
      headers: {
        cookie: await sessionCookie(i.admin),
        origin: ORIGIN,
        "content-type": "application/json",
      },
      body: JSON.stringify(body),
    }),
    { params: Promise.resolve({ params: path }) }
  );
}

/** The link the mint driver made, revoked by the next driver. */
let mintedLink = { id: "", token: "" };

/** A logger that says nothing, for a start step that takes one. */
const silentLogger = {
  debug: () => {},
  info: () => {},
  warn: () => {},
  error: () => {},
};

/** One REST call as the admin's session sends it, with the origin a cookie needs. */
async function adminCall(
  i: Install,
  method: "POST" | "PATCH" | "DELETE",
  path: string[],
  body?: unknown
): Promise<Response> {
  return createDynamicHandlers()[method](
    new Request(`${ORIGIN}/api/${path.join("/")}`, {
      method,
      headers: {
        cookie: await sessionCookie(i.admin),
        origin: ORIGIN,
        ...(body === undefined ? {} : { "content-type": "application/json" }),
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    }),
    { params: Promise.resolve({ params: path }) }
  );
}

/** One driver per declared security kind, in the order they run. */
const SECURITY_DRIVERS: Record<SecurityKind, Driver> = {
  // A change refused by the cross-site check: the router records it.
  "csrf-failed": async i => {
    expect((await changePassword(i, false)).status).toBe(403);
  },
  "login-failed": async i => {
    await expect(
      i.t.nextly.login({ email: i.personEmail, password: `${PASSWORD}-wrong` })
    ).rejects.toBeDefined();
  },
  "login-succeeded": async i => {
    await i.t.nextly.login({ email: i.personEmail, password: PASSWORD });
  },
  // After both sign-ins, which use the password this changes.
  "password-changed": async i => {
    await expectStatus(await changePassword(i, true), 200);
  },
  "preview-link-minted": async i => {
    const res = await expectStatus(await previewLinks(i, [], i.page), 200);
    const { item } = (await res.json()) as {
      item: { id: string; token: string };
    };
    mintedLink = { id: item.id, token: item.token };
  },
  "preview-link-revoked": async i => {
    await expectStatus(
      await previewLinks(i, [mintedLink.id, "revoke"], i.page),
      200
    );
  },
  // Both of its call sites: one document's links, then every link.
  "preview-links-revoked": async i => {
    await expectStatus(await previewLinks(i, ["revoke"], i.page), 200);
    await expectStatus(await previewLinks(i, ["revoke"], {}), 200);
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
  // searched for below.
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
  // After the preview drivers: it closes their collection to owners.
  "collection-super-admin-access-changed": async i => {
    await recordDeclaredClosedMarks(
      i.t.adapter as never,
      silentLogger,
      [{ slug: "pages", closedToSuperAdmin: true }],
      () => i.t.adapter as never
    );
  },
  // The start's check, with a window other than the default: a first start
  // that records a custom window writes the row.
  "audit-retention-changed": async i => {
    await recordRetentionWindowChange(
      {
        meta: i.t.getService("metaService"),
        transaction: checkTransaction(i.t.adapter as never),
        audit: auditWriter(i.t),
      },
      resolveAuditRetentionConfig({ activityMaxAgeMs: 7 * 24 * 60 * 60 * 1000 })
    );
  },
  // Through the security writer, with the event its call site builds: the
  // harness serves no private files. It also carries the facts no kind
  // declares, and a credential in a declared fact, which the writer drops.
  "file.downloaded": async i => {
    await auditWriter(i.t).write(
      seamEvent(
        "file.downloaded",
        { collection: "posts", id: TOKEN, delivery: "redirect" },
        { actorUserId: i.admin, actorKind: "staff" }
      )
    );
  },
  // A private file named and noted with the marker, its bytes holding it,
  // uploaded and confirmed through the file routes.
  "file.uploaded": async i => {
    const bytes = Buffer.from(
      `%PDF-1.4\n% ${VALUE}\n1 0 obj << >> endobj\ntrailer << >>\n%%EOF\n`
    );
    const started = (await (
      await expectStatus(
        await adminCall(i, "POST", ["files", FILES, "uploads"], {
          filename: "marker-7f3c.pdf",
          mimeType: "application/pdf",
          size: bytes.length,
          data: { note: VALUE },
        }),
        201
      )
    ).json()) as {
      item: {
        id: string;
        upload: Parameters<MemoryPrivateStorage["browserPut"]>[0];
      };
    };
    expect(i.storage.browserPut(started.item.upload, bytes).ok).toBe(true);
    await expectStatus(
      await adminCall(i, "POST", [
        "files",
        FILES,
        "uploads",
        started.item.id,
        "complete",
      ]),
      200
    );
  },
  // An account added and one invited, each with a marked address and name.
  "user-created": async i => {
    await expectStatus(
      await rest({ session: i.admin }, "POST", ["users"], {
        email: "marker7f3c-added@example.com",
        name: VALUE,
        password: PASSWORD,
      }),
      201
    );
  },
  "user-invited": async i => {
    const res = await expectStatus(
      await rest({ session: i.admin }, "POST", ["users"], {
        email: "marker7f3c-invited@example.com",
        name: VALUE,
      }),
      201
    );
    const { item } = (await res.json()) as {
      item: { invite: { link: string } };
    };
    inviteToken = String(
      new URL(item.invite.link, SITE).searchParams.get("token")
    );
  },
  // The invitation just made, taken up with a marked password.
  "user-invite-accepted": async i => {
    await new ServiceContainer(i.t.adapter).auth.acceptInvite(
      inviteToken,
      PASSWORD
    );
  },
  "user-updated": async i => {
    await expectStatus(
      await rest({ session: i.admin }, "PATCH", ["users", i.person], {
        name: VALUE,
      }),
      200
    );
  },
  "user-deactivated": async i => {
    await expectStatus(
      await rest({ session: i.admin }, "PATCH", ["users", i.person], {
        isActive: false,
      }),
      200
    );
  },
  "user-reactivated": async i => {
    await expectStatus(
      await rest({ session: i.admin }, "PATCH", ["users", i.person], {
        isActive: true,
      }),
      200
    );
  },
  // A role made with a marked name and description, holding a permission
  // made for it; changed, its permissions taken, and deleted.
  "role-created": async i => {
    const permission = randomUUID();
    await i.t.adapter.insert("permissions", {
      id: permission,
      name: VALUE,
      slug: "read-widgets",
      action: "read",
      resource: "widgets",
    });
    const res = await expectStatus(
      await rest({ session: i.admin }, "POST", ["roles"], {
        name: VALUE,
        slug: "desk-lead",
        description: VALUE,
        permissionIds: [permission],
      }),
      201
    );
    madeRole = ((await res.json()) as { item: { id: string } }).item.id;
  },
  "role-updated": async i => {
    await expectStatus(
      await rest({ session: i.admin }, "PATCH", ["roles", madeRole], {
        name: `${VALUE} renamed`,
        description: `${VALUE} changed`,
        childRoleIds: [i.role],
      }),
      200
    );
  },
  "role-permissions-changed": async i => {
    await expectStatus(
      await rest(
        { session: i.admin },
        "PATCH",
        ["roles", madeRole, "permissions"],
        { permissionIds: [] }
      ),
      200
    );
  },
  "role-deleted": async i => {
    await expectStatus(
      await rest({ session: i.admin }, "DELETE", ["roles", madeRole]),
      200
    );
  },
  // A permission's definition made with a marked name and description,
  // changed, and deleted, through the permissions routes.
  "permission-created": async i => {
    const res = await expectStatus(
      await rest({ session: i.admin }, "POST", ["permissions"], {
        action: "delete",
        resource: "widgets",
        name: VALUE,
        slug: "delete-widgets",
        description: VALUE,
      }),
      200
    );
    madePermission = ((await res.json()) as { item: { id: string } }).item.id;
  },
  "permission-updated": async i => {
    await expectStatus(
      await rest(
        { session: i.admin },
        "PATCH",
        ["permissions", madePermission],
        {
          name: `${VALUE} renamed`,
          description: `${VALUE} changed`,
        }
      ),
      200
    );
  },
  "permission-deleted": async i => {
    await expectStatus(
      await rest({ session: i.admin }, "DELETE", [
        "permissions",
        madePermission,
      ]),
      200
    );
  },
  // An identity whose subject and address hold the marker, unlinked from the
  // person through the users route.
  "identity-unlinked": async i => {
    const id = randomUUID();
    await i.t.adapter.insert(EXTERNAL_IDENTITIES_TABLE, {
      id,
      providerKey: "acme-sso",
      issuer: "https://sso.example.com",
      subject: TOKEN,
      keyDigest: externalIdentityKeyDigest(
        "acme-sso",
        "https://sso.example.com",
        TOKEN
      ),
      address: "marker7f3c-linked@example.com",
      userId: i.person,
      createdAt: new Date("2020-01-01T00:00:00Z"),
    });
    await expectStatus(
      await adminCall(i, "DELETE", ["users", i.person, "identities", id]),
      200
    );
  },
  // Through the export route, as the admin's Export button asks it. Its
  // facts are the format and the filters, both the reader's own choices.
  "activity-log-exported": async i => {
    const path = ["activity-log", "export"];
    const response = await createDynamicHandlers().POST(
      new Request(`${ORIGIN}/api/${path.join("/")}`, {
        method: "POST",
        headers: {
          cookie: await sessionCookie(i.admin),
          origin: ORIGIN,
          "content-type": "application/json",
        },
        body: JSON.stringify({ format: "csv", filters: { type: "security" } }),
      }),
      { params: Promise.resolve({ params: path }) }
    );
    await (await expectStatus(response, 200)).text();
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
/** The invitation the invite driver made, taken up by the next driver. */
let inviteToken = "";
/** The role the role drivers make, change and delete. */
let madeRole = "";
/** The permission the permission drivers make, change and delete. */
let madePermission = "";

/** The admin, as each settings recorder is handed its actor. */
const adminActor = (i: Install) => ({ type: "user" as const, id: i.admin });

/**
 * Runs of an operation through the run path, as the local door makes them:
 * one that writes a marked post as the admin, one refused for a permission
 * it lacks, and one whose marked input does not parse. None of the input
 * reaches a row.
 */
async function driveOperationRuns(i: Install): Promise<void> {
  const op = writeOperation({
    id: "posts.write",
    command: ["posts", "write"],
    level: "draft",
    input: z.object({ body: z.string().max(80) }),
    examples: [{ summary: "A post", input: { body: "Spring" } }],
    permission: { kind: "permission", name: "create-posts" },
    plan: (_context, input) =>
      Promise.resolve({
        steps: [`Write "${(input as { body: string }).body}"`],
        triggers: [],
        target: { body: (input as { body: string }).body },
      }),
    run: async (context: OperationRunContext, input: unknown) => {
      if (context.site === null) throw new Error("no site data");
      await context.site.nextly.create({
        collection: "posts",
        data: { title: "Run", body: (input as { body: string }).body },
      });
      return { id: "written" };
    },
  });
  const list = await assembleOperationList({ core: [op] });
  const admin = (holds: boolean): RunCaller => ({
    kind: "person",
    person: { id: i.admin, name: "Admin" },
    holds: () => Promise.resolve(holds),
    isSuperAdmin: () => Promise.resolve(holds),
  });
  const deps = {
    activity: SITE_ACTIVITY_LOG,
    approval: LOCAL_AND_DEPLOY_APPROVALS,
    site: LOCAL_SITE,
  };
  for (const [caller, input] of [
    [admin(true), { body: VALUE }],
    [admin(false), { body: VALUE }],
    [admin(true), { body: `${VALUE} `.repeat(10) }],
  ] as const) {
    await list.run({ operation: op.id, input, door: "local", caller }, deps);
  }
}

/** One driver per declared settings namespace, each its real recorder. */
const SETTINGS_DRIVERS: Record<SettingsActivityNamespace, Driver> = {
  "email-providers": async i => {
    await recordProviderActivity({
      action: "update",
      providerId: "p1",
      providerName: "Main SMTP",
      providerType: "smtp",
      changedFields: ["host", "password"],
      actor: adminActor(i),
    });
  },
  "email-templates": async i => {
    await recordTemplateActivity({
      action: "update",
      templateId: "t1",
      templateName: "Welcome",
      templateKind: "auth",
      changedFields: ["subject"],
      operation: "override",
      actor: adminActor(i),
    });
  },
  settings: async i => {
    await announcePluginSettingsChange({
      plugin: "seo",
      changedKeys: ["apiKey", "siteName"],
      actor: adminActor(i),
    });
  },
  // A release a person makes with a marked description, gives a page whose
  // fields are marked, schedules, takes the page out of, gives a new marked
  // description and renames, and a draft they delete, each recorded in its
  // own transaction.
  "content-releases": async i => {
    const as = { userId: i.admin, overrideAccess: false as const };
    const release = await i.t.nextly.releases.create({
      title: "Autumn launch",
      description: VALUE,
      ...as,
    });
    const member = await i.t.nextly.releases.addMember({
      releaseId: release.id,
      scopeKind: "collection",
      scopeSlug: i.marked.collection,
      entryId: i.marked.entryId,
      locale: null,
      action: "publish",
      ...as,
    });
    await i.t.nextly.releases.schedule({
      id: release.id,
      at: new Date(Date.now() + 7 * 24 * 60 * 60 * 1000),
      timezone: "UTC",
      ...as,
    });
    await i.t.nextly.releases.removeMember({
      releaseId: release.id,
      memberId: member.id,
      ...as,
    });
    await i.t.nextly.releases.update({
      id: release.id,
      title: "Autumn launch, renamed",
      description: `${VALUE} again`,
      ...as,
    });
    const draft = await i.t.nextly.releases.create({
      title: "Dropped",
      description: VALUE,
      ...as,
    });
    await i.t.nextly.releases.delete({ id: draft.id, ...as });
  },
  // An endpoint made with a marked address and header, changed, switched off
  // and its secret turned over, through the endpoint service.
  webhooks: async i => {
    const endpoints = i.t.getService(
      "webhookEndpointService"
    ) as unknown as WebhookEndpointService;
    const { endpoint } = await endpoints.createEndpoint(
      {
        name: "Orders",
        url: `https://93.184.216.34/marker-7f3c?token=${TOKEN}`,
        eventTypes: ["entry.updated"],
        headers: { authorization: TOKEN },
      } as never,
      i.admin,
      adminActor(i)
    );
    await endpoints.updateEndpoint(
      endpoint.id,
      { url: `https://93.184.216.34/marker-7f3c/next`, enabled: false },
      adminActor(i)
    );
    await endpoints.rotateSecret(endpoint.id, {}, adminActor(i));
  },
  // A Builder save of a collection whose fields carry marked values, as the
  // save writer records it, made as the admin's request.
  schema: async i => {
    const field = (name: string, value: string) => ({
      name,
      type: "text",
      defaultValue: value,
      admin: { description: value },
    });
    await runWithRequestCaller({ userId: i.admin, actor: adminActor(i) }, () =>
      recordSchemaSave(i.t.adapter as never, {
        slug: "posts",
        change: "update",
        previous: {
          slug: "posts",
          labels: { singular: "Post", plural: "Posts" },
          fields: [field("title", VALUE)],
        } as never,
        entity: {
          slug: "posts",
          labels: { singular: "Post", plural: "Posts" },
          fields: [field("title", `${VALUE} 2`), field("body", VALUE)],
        } as never,
      })
    );
  },
  // A seed run writing a marked entry, and the site's own write outside any
  // run: both are counted, never copied.
  "system-runs": async i => {
    const target = systemRunTargetFor(i.t.adapter);
    if (target === undefined) throw new Error("no run target");
    const handler = i.t.getService("collectionsHandler");
    await recordSystemRun(
      { kind: "seed", title: "Seed", actor: { kind: "system" } },
      target,
      async () => {
        await handler.createEntry(
          { collectionName: "posts", overrideAccess: true },
          { title: "Seeded", body: VALUE }
        );
      }
    );
    forgetRecordedSystemWrites();
    await handler.createEntry(
      { collectionName: "posts", overrideAccess: true },
      { title: "By the site", body: VALUE }
    );
  },
  // A job's run, as the person it runs as, writing a marked entry.
  "background-jobs": async i => {
    const target = systemRunTargetFor(i.t.adapter);
    if (target === undefined) throw new Error("no run target");
    const handler = i.t.getService("collectionsHandler");
    const run = await openSystemRun(
      {
        kind: "job",
        title: "Import posts",
        actor: { kind: "automation", userId: i.admin },
      },
      target,
      { marker: "none" }
    );
    await runInSystemRun(run, async () => {
      await handler.createEntry(
        { collectionName: "posts", ...AS_ADMIN(i) },
        { title: "Imported", body: VALUE }
      );
    });
    await finishSystemRun(run, "finished", { facts: { attempts: 1 } });
    // A person's Retry of a job whose input and last error are marked, and
    // their Cancel of it.
    const registry = container.get<JobRegistry>("jobRegistry");
    if (registry.get("test:marked-job") === undefined) {
      registry.register(
        defineJob({ slug: "test:marked-job", handler: async () => {} })
      );
    }
    const { id } = await new JobsRepository(i.t.adapter).enqueue({
      slug: "test:marked-job",
      input: { note: VALUE, token: TOKEN },
      runAt: new Date(Date.now() + 7 * 24 * 60 * 60 * 1000),
      runAsUserId: null,
      dedupeKey: null,
      now: new Date(),
    });
    await i.t.adapter.update(
      "nextly_jobs",
      { state: "failed", attempt_count: 1, last_error: VALUE },
      { and: [{ column: "id", op: "=", value: id }] }
    );
    const checked = { user: { id: i.admin }, overrideAccess: false as const };
    await i.t.nextly.jobs.retry({ id, ...checked });
    await i.t.nextly.jobs.cancel({ id, ...checked });
  },
  "operation-runs": driveOperationRuns,
  // The AI access setting turned from Off to Drafts and back by the admin,
  // through its route: each row keeps the two levels and no value. Then who
  // may connect AI apps moved to a role named by the marked value: its row
  // keeps the role's id and never its name.
  "ai-access": async i => {
    for (const change of [
      { from: "off", to: "drafts" },
      { from: "drafts", to: "off" },
    ]) {
      await expectStatus(
        await adminCall(i, "PATCH", ["ai-access"], change),
        200
      );
    }
    const { items } = await i.t.nextly.permissions.find({ limit: 1 });
    const made = await i.t.nextly.roles.create({
      data: {
        name: `${VALUE} connects`,
        slug: "connects-ai-apps",
        permissionIds: items.map(permission => String(permission.id)),
      },
    });
    await expectStatus(
      await adminCall(i, "PATCH", ["ai-access", "who-may-connect"], {
        version: null,
        to: { who: "chosen", roleIds: [String(made.item.id)] },
      }),
      200
    );
  },
  // An owner turning a plugin's email off and on again, through its route:
  // each row keeps the plugin, the event and the choice, never a value.
  "plugin-super-admin-emails": async i => {
    for (const enabled of [false, true]) {
      await expectStatus(
        await adminCall(i, "PATCH", ["plugin-super-admin-emails"], {
          plugin: "@test/owner-mail",
          event: "providers-changed",
          enabled,
        }),
        200
      );
    }
  },
  // Both of its writers: a search by address, and a queued email retried.
  "email-deliveries": async i => {
    await recordAddressSearch({ actor: adminActor(i), found: 2 });
    await recordQueuedEmailActivity({
      operation: "retry",
      queuedId: "q1",
      changedFields: ["status"],
      actor: adminActor(i),
    });
  },
};

/**
 * The settings recorder's seam, handed the facts no kind declares beside a
 * namespace's own, which it drops.
 */
const settingsSeamDriver: Driver = async i => {
  await recordSettingsActivity({
    action: "update",
    collection: "email-providers",
    entityId: "p2",
    entityTitle: "Backup SMTP",
    changedFields: ["host"],
    metadata: { providerType: "smtp", ...UNDECLARED },
    actor: adminActor(i),
    required: true,
  });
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

/**
 * The real call sites of the rows filed under a namespace or a content kind
 * another driver already covers, each with marked values: the user fields
 * (under `settings`), and a translation's suggestion dismissed and kept as
 * it is (on the entry). The languages, which this site's configuration
 * locks, are driven on a site of their own (below).
 */
const AREA_DRIVERS: readonly Driver[] = [
  // A user field made with a marked label, changed, moved and deleted.
  async i => {
    const made = async (name: string) =>
      (
        (await (
          await expectStatus(
            await adminCall(i, "POST", ["user-fields"], {
              name,
              label: VALUE,
              type: "text",
              placeholder: VALUE,
            }),
            201
          )
        ).json()) as { item: { id: string } }
      ).item.id;
    const phone = await made("deskPhone");
    const pager = await made("pager");
    await expectStatus(
      await adminCall(i, "PATCH", ["user-fields", phone], {
        label: `${VALUE} changed`,
        description: VALUE,
      }),
      200
    );
    await expectStatus(
      await adminCall(i, "PATCH", ["user-fields", "reorder"], {
        fieldIds: [pager, phone],
      }),
      200
    );
    await expectStatus(
      await adminCall(i, "DELETE", ["user-fields", pager]),
      200
    );
  },
  // A suggestion holding the marker, dismissed; then a marked translation
  // kept as it is after its source changed.
  async i => {
    const created = (await i.t.nextly.create({
      collection: NOTES,
      locale: "en",
      data: { title: "Hi" },
    } as never)) as unknown as { item: { id: string } };
    const document = {
      kind: "collection" as const,
      slug: NOTES,
      id: created.item.id,
    };
    const handler = i.t.getService("collectionsHandler");
    const saveIn = async (locale: string, title: string) => {
      const result = await handler.updateEntry(
        {
          collectionName: NOTES,
          entryId: document.id,
          overrideAccess: true,
          locale,
        },
        { title, _overwrite: true }
      );
      expect(result.success, result.message).toBe(true);
    };
    await saveIn("es", VALUE);
    const suggestion = await submitSuggestion(
      document,
      { overrideAccess: true },
      {
        locale: "es",
        address: fieldUnit("title"),
        value: `${VALUE} suggested`,
        origin: "machine",
        engine: "e1",
        sourceLocale: "en",
        sourceFingerprint: valueFingerprint("Hi"),
      }
    );
    const path = ["collections", NOTES, "entries", document.id];
    await expectStatus(
      await adminCall(
        i,
        "POST",
        [...path, "suggestions", suggestion, "dismiss"],
        {
          locale: "es",
        }
      ),
      200
    );
    await saveIn("en", "Hello");
    await expectStatus(
      await adminCall(i, "POST", [...path, "keep-current"], {
        locale: "es",
        field: "title",
        valueFingerprint: valueFingerprint(VALUE),
        sourceFingerprint: valueFingerprint("Hello"),
      }),
      200
    );
  },
];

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
  // Twice, with the same undeclared key: an older plugin's undeclared facts
  // are reported once per kind, not on every write.
  for (let write = 0; write < 2; write += 1) {
    await audit.write({
      kind: OLDER_KIND,
      actorUserId: i.admin,
      targetUserId: i.admin,
      metadata: { provider: "github", note: VALUE },
    });
  }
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
/**
 * A row less the one pair the short list of safe settings lets it keep with
 * a marked value: a role's name before and after, on the role's own row.
 * Every other part of the row, its other pairs included, is still searched.
 */
function withoutListedPair(
  table: string,
  row: Record<string, unknown>
): Record<string, unknown> {
  if (table !== "audit_log" || row.kind !== "role-updated") return row;
  const metadata = decoded(row.metadata);
  const values = metadata?.values as Record<string, unknown> | undefined;
  if (values === undefined || !Object.hasOwn(values, "name")) return row;
  const { name: _listed, ...others } = values;
  return { ...row, metadata: JSON.stringify({ ...metadata, values: others }) };
}

async function storedText(t: TestNextly, table: string): Promise<string[]> {
  const rows = await t.adapter.select<Record<string, unknown>>(table);
  return rows.map(row =>
    Object.values(withoutListedPair(table, row))
      .map(value =>
        typeof value === "string" ? value : JSON.stringify(value ?? null)
      )
      .join("\n")
  );
}

/** Run `work`, returning every warning the core logger received meanwhile. */
async function warningsDuring(work: () => Promise<void>): Promise<unknown[]> {
  const warnings: unknown[] = [];
  const logger = getNextlyLogger();
  const originalWarn = logger.warn.bind(logger);
  logger.warn = (payload: unknown) => {
    warnings.push(payload);
    return originalWarn(payload as never);
  };
  try {
    await work();
  } finally {
    logger.warn = originalWarn;
  }
  return warnings;
}

/** One fact-drop warning, as the run gave it. */
interface FactDrop {
  trail: string;
  activityKind: string;
  reason: string;
  facts: string[];
  unnamedFacts?: number;
}

/** The fact-drop warnings among `warnings`. */
function factDrops(warnings: unknown[]): FactDrop[] {
  return warnings
    .filter(w => (w as { kind?: string }).kind === "activity-fact-dropped")
    .map(w => {
      const { kind: _kind, ...drop } = w as FactDrop & { kind: string };
      return drop;
    });
}

/** The marker keys the seams were handed, which no kind declares. */
const UNDECLARED_KEYS = Object.keys(UNDECLARED);

/**
 * Every fact-drop warning the run must give, and no other: the seams' marker
 * keys (the settings recorder's, the security writer's, two plugins'), the
 * credential in the download's declared `id`, the older plugin's undeclared
 * key once although it was written twice, and the key its bare kind is
 * handed.
 */
const EXPECTED_DROPS: readonly FactDrop[] = [
  {
    trail: "activity",
    activityKind: "email-providers",
    reason: "undeclared",
    facts: UNDECLARED_KEYS,
  },
  {
    trail: "audit",
    activityKind: "file.downloaded",
    reason: "undeclared",
    facts: UNDECLARED_KEYS,
  },
  {
    trail: "audit",
    activityKind: "file.downloaded",
    reason: "credential",
    facts: ["id"],
  },
  {
    trail: "audit",
    activityKind: PLUGIN_KIND,
    reason: "undeclared",
    facts: ["note"],
  },
  {
    trail: "audit",
    activityKind: "acme-legacy.linked",
    reason: "undeclared",
    facts: ["note"],
  },
  // The older plugin's kind that declared no keys drops the one it is
  // handed, as it always has.
  {
    trail: "audit",
    activityKind: "acme-legacy.unlinked",
    reason: "undeclared",
    facts: ["provider"],
  },
];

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
      const warnings = await warningsDuring(async () => {
        for (const drive of [
          ...Object.values(CONTENT_DRIVERS),
          ...Object.values(SETTINGS_DRIVERS),
          settingsSeamDriver,
          ...AREA_DRIVERS,
          pluginDriver,
          olderPluginDriver,
          ...Object.values(SECURITY_DRIVERS),
        ]) {
          await drive(i);
        }
      });

      // Every fact dropped was dropped on purpose: the undeclared marker keys
      // the seams were handed, and the credential put in a declared fact. A
      // real call site whose fact its kind does not declare adds a warning
      // this does not expect.
      const drops = factDrops(warnings);
      expect(drops).toEqual(expect.arrayContaining([...EXPECTED_DROPS]));
      expect(drops).toHaveLength(EXPECTED_DROPS.length);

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
      // The area drivers' rows were written too, so the search covers them:
      // the user fields under the site's settings, and the translation
      // reviews on their entry.
      const metadata = (
        await i.t.adapter.select<{ collection: string; metadata: unknown }>(
          "activity_log"
        )
      ).map(
        (row): Record<string, unknown> => ({
          collection: row.collection,
          ...decoded(row.metadata),
        })
      );
      for (const [collection, fact, value] of [
        ["settings", "area", "user-fields"],
        [NOTES, "translation", "suggestion-dismissed"],
        [NOTES, "translation", "kept-as-is"],
      ] as const) {
        expect(
          metadata.some(
            row => row.collection === collection && row[fact] === value
          ),
          `${collection} ${value}`
        ).toBe(true);
      }

      for (const table of ["activity_log", "audit_log"]) {
        const text = await storedText(i.t, table);
        expect(
          text.filter(row => MARKER.test(row)),
          table
        ).toEqual([]);
        expect(createdKey).not.toBe("");
        // The secret is all of the key after `nx_live_<hex id>_`. It is
        // base64url and may itself hold an underscore, so splitting on the
        // last one could leave a fragment short enough to turn up inside any
        // random id; its full 43 characters are what must never be stored.
        const secret = createdKey.replace(/^nx_live_[0-9a-f]+_/, "");
        expect(secret).toHaveLength(43);
        expect(
          text.filter(row => row.includes(createdKey) || row.includes(secret)),
          table
        ).toEqual([]);
        // Nor the preview link's own token, which only its holder keeps.
        expect(mintedLink.token).not.toBe("");
        expect(
          text.filter(row => row.includes(mintedLink.token)),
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
      // The marked name the search skipped is exactly the role's own pair,
      // and its description, changed in the same save, kept no pair.
      expect(metadataOf("role-updated")?.values).toEqual({
        name: { before: VALUE, after: `${VALUE} renamed` },
      });
      expect(metadataOf(PLUGIN_KIND)).toEqual({ provider: "google" });
      // A plugin declaring its kinds the older way keeps what it kept before:
      // its declared keys, and none on a kind that declared none.
      expect(metadataOf(OLDER_KIND)).toEqual({ provider: "github" });
      expect(metadataOf(OLDER_BARE_KIND) ?? {}).toEqual({});

      // A person's change to a release keeps the document it names, by id,
      // and a person's action on a job keeps the action and its attempts.
      const kept = (
        await i.t.adapter.select<{
          collection: string;
          action: string;
          metadata: unknown;
        }>("activity_log")
      ).map(row => ({ ...row, facts: decoded(row.metadata) ?? {} }));
      expect(
        kept.find(
          row =>
            row.collection === "content-releases" &&
            row.facts.operation === "member-added"
        )?.facts
      ).toMatchObject({
        member: {
          scopeSlug: i.marked.collection,
          entryId: i.marked.entryId,
        },
      });
      expect(
        kept
          .filter(
            row =>
              row.collection === "background-jobs" && row.action === "update"
          )
          .map(row => row.facts)
          .sort((a, b) =>
            String(a.operation).localeCompare(String(b.operation))
          )
      ).toEqual([
        { operation: "cancelled", attempts: 0 },
        { operation: "retried", attempts: 1 },
      ]);
    });

    // The languages are changed only where no configuration declares them,
    // so on a site of their own: a language added with a marked label, and
    // its label changed, through the languages route.
    it("stores no marker in a languages row", async () => {
      const t = await createTestNextly({ dialect });
      current = t;
      const admin = await makeUser(t, "admin@example.com");
      for (const change of [
        { kind: "add", code: "de", label: VALUE },
        { kind: "update", code: "de", label: `${VALUE} changed` },
      ]) {
        await expectStatus(
          await adminCall({ admin } as Install, "POST", ["languages"], change),
          200
        );
      }
      const rows = await t.adapter.select<{ metadata: unknown }>(
        "activity_log"
      );
      // The control: both changes wrote their row.
      expect(
        rows.filter(row => decoded(row.metadata)?.area === "languages")
      ).toHaveLength(2);
      expect(
        (await storedText(t, "activity_log")).filter(row => MARKER.test(row))
      ).toEqual([]);
    });
  }
);
