/**
 * Every operation that changes the site's state writes a row saying so.
 *
 * The population is read from the structures that route a request, never
 * from a list kept here:
 *
 * - the one operation list (`CORE_OPERATIONS`): every operation whose level,
 *   or a level it raises to, is `draft` or above, by its id;
 * - every service the REST dispatcher serves (`DISPATCHED_SERVICES`) and every
 *   one the route handler serves itself (`DIRECT_DISPATCH_SERVICES`): by
 *   method where the service dispatches from a map that names its methods
 *   (`*_METHOD_NAMES`), and as the service where it branches in code;
 * - the few writers a request reaches outside both, named in
 *   {@link ROUTE_WRITERS}: the one hand-kept part, said so.
 *
 * Every member must be in {@link LEDGER}, and every ledger entry a member, so
 * a new operation, method or service fails here until it says what it
 * records. An entry that records or reads is run against a fixture site by
 * the probe (`helpers/operation-records-probe`), which compares every table
 * before and after: one that changed a table must have written a row of what
 * it declares, and one declared to read must have changed nothing. An entry
 * not run is exempt, with a category from {@link EXEMPT_CATEGORIES} and its
 * reason, or pending, with what it follows.
 *
 * The check's own controls run on members and operations planted for it: a
 * service the ledger does not name, an operation list holding one operation
 * that records and one that does not, and the probe's own verdicts.
 */

// Sessions sign with `env.NEXTLY_SECRET`; set before any module reads env.
process.env.NEXTLY_SECRET =
  process.env.NEXTLY_SECRET ??
  "test-secret-must-be-at-least-32-characters-long!!";

import { randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import { join } from "node:path";

import { afterEach, describe, expect, it } from "vitest";
import { z } from "zod";

import { siteActorFor } from "../api/command-door/site-actor";
import { runWithRequestCaller } from "../auth/caller-scope";
import { defineCollection, text } from "../config";
import { container } from "../di/container";
import { appPasswordDigester } from "../di/password-digester";
import { ServiceDispatcher } from "../dispatcher";
import { DISPATCHED_SERVICES } from "../dispatcher/dispatcher";
import {
  AUTH_METHOD_NAMES,
  IDENTITY_METHOD_NAMES,
  RBAC_METHOD_NAMES,
} from "../dispatcher/handlers/auth-dispatcher";
import { dispatchPluginSettings } from "../dispatcher/handlers/plugin-settings-dispatcher";
import { USER_METHOD_NAMES } from "../dispatcher/handlers/user-dispatcher";
import { USER_FIELDS_METHOD_NAMES } from "../dispatcher/handlers/user-field-dispatcher";
import { recordSettingsActivity } from "../domains/audit/record-settings-activity";
import { defineJob, type JobRegistry } from "../domains/jobs/job-registry";
import { JobsRepository } from "../domains/jobs/jobs-repository";
import type { MetaService } from "../domains/meta/services/meta-service";
import { recordUsageSwitchChange } from "../domains/usage-data/activity";
import {
  changeUsageSwitch,
  usageSwitchTransaction,
} from "../domains/usage-data/switch";
import type { WebhookEndpointService } from "../domains/webhooks/services/webhook-endpoint-service";
import { CORE_OPERATIONS } from "../operations/core";
import type { OperationDefinition, RiskLevel } from "../operations/definition";
import { levelRank } from "../operations/levels";
import { assembleOperationList } from "../operations/list";
import { MemoryPrivateStorage } from "../domains/files/__tests__/memory-private-storage";
import type { UserFieldDefinitionService } from "../domains/users/services/user-field-definition-service";
import { definePlugin } from "../plugins/plugin-context";
import {
  createTestNextly,
  getConfiguredTestDialects,
  type TestDialect,
  type TestNextly,
} from "../plugins/test-nextly";
import {
  createDynamicHandlers,
  DIRECT_DISPATCH_SERVICES,
} from "../routeHandler";
import {
  EXTERNAL_IDENTITIES_TABLE,
  externalIdentityKeyDigest,
} from "../schemas/external-identities";
import { TRASH_TABLE } from "../schemas/trash";
import { ServiceContainer } from "../services";
import type { GeneralSettingsService } from "../services/general-settings/general-settings-service";
import type { ServiceType } from "../dispatcher/types";

import {
  probeOperations,
  type Declared,
  type ProbedOperation,
} from "./helpers/operation-records-probe";
import {
  makeRole,
  makeUser,
  sessionCookie,
} from "../domains/audit/__tests__/security-rows-fixture";

let handle: TestNextly | undefined;
afterEach(async () => {
  await handle?.destroy();
  handle = undefined;
});

const PASSWORD = "Str0ng-P@ssw0rd!";
const PLUGIN = "acme-settings";

/** The fixture site every runner acts on. */
interface Site {
  t: TestNextly;
  admin: string;
  person: string;
  /** An account a runner deletes. */
  doomed: string;
  role: string;
  otherRole: string;
  read: string;
  update: string;
  /** A permission no role holds, which a runner deletes by id. */
  spare: string;
  /** An identity at a login provider, linked to `person`, which a runner unlinks. */
  identity: string;
  /** Three user fields: one a runner changes, one it deletes, one it moves. */
  fields: { changed: string; doomed: string; moved: string };
  /** The private files the files collection keeps. */
  storage: MemoryPrivateStorage;
}

/** A collection whose entries are private files. */
const FILES = "contracts";

/**
 * Why an operation is not run by this check:
 * - `read-only`: it changes nothing;
 * - `no-door`: no request, Direct API call or operation reaches it;
 * - `personal`: it changes only the caller's own view (pins, a layout, a
 *   notice read), which no one else sees;
 * - `transient`: a claim that lapses on its own (an advisory lock);
 * - `own-suite`: it records, and `suite` holds it to that;
 * - `machine-only`: it changes a file on the machine that runs it, never the
 *   site's database, so there is no site state to record.
 */
const EXEMPT_CATEGORIES = [
  "read-only",
  "no-door",
  "personal",
  "transient",
  "own-suite",
  "machine-only",
] as const;

type ExemptCategory = (typeof EXEMPT_CATEGORIES)[number];

/** What one operation does, as this check holds it to. */
type Entry =
  | (Declared & {
      readonly run: (site: Site) => Promise<void>;
      /** Made ready before the tables are read, so the run alone is judged. */
      readonly prepare?: (site: Site) => Promise<void>;
    })
  | {
      readonly exempt: {
        readonly category: ExemptCategory;
        readonly reason: string;
        /** For `own-suite`: the suite, from the package root. */
        readonly suite?: string;
      };
    }
  | { readonly pending: { readonly follows: string; readonly reason: string } };

const exempt = (
  category: ExemptCategory,
  reason: string,
  suite?: string
): Entry => ({
  exempt: suite ? { category, reason, suite } : { category, reason },
});

const pending = (follows: string, reason: string): Entry => ({
  pending: { follows, reason },
});

/** Dispatch one method as the admin's request, as REST dispatches it. */
async function dispatch(
  site: Site,
  service: ServiceType,
  method: string,
  params: Record<string, string> = {},
  body?: unknown
): Promise<void> {
  await runWithRequestCaller(
    { userId: site.admin, actor: { type: "user", id: site.admin } },
    async () => {
      const result = await new ServiceDispatcher().dispatch({
        service,
        operation: "update",
        method,
        params,
        body,
      });
      if (!result.success) {
        throw new Error(
          `${service}.${method} answered ${result.status}: ${String(result.error?.message ?? result.message)}`
        );
      }
    }
  );
}

const reads = (
  service: ServiceType,
  method: string,
  params: (site: Site) => Record<string, string> = () => ({}),
  body?: (site: Site) => unknown
): Entry => ({
  reads: true,
  run: site => dispatch(site, service, method, params(site), body?.(site)),
});

const records = (
  rows: readonly string[],
  service: ServiceType,
  method: string,
  params: (site: Site) => Record<string, string> = () => ({}),
  body?: (site: Site) => unknown
): Entry => ({
  records: rows,
  run: site => dispatch(site, service, method, params(site), body?.(site)),
});

/** One REST call as the admin's session sends it, refused unless it answers `status`. */
async function adminRest(
  site: Site,
  method: "GET" | "POST",
  path: string[],
  body?: unknown,
  status = 200,
  query = ""
): Promise<Response> {
  const handlers = createDynamicHandlers();
  const response = await handlers[method](
    new Request(`http://localhost/api/${path.join("/")}${query}`, {
      method,
      headers: {
        cookie: await sessionCookie(site.admin),
        origin: "http://localhost",
        ...(body === undefined ? {} : { "content-type": "application/json" }),
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    }),
    { params: Promise.resolve({ params: path }) }
  );
  if (response.status !== status) {
    throw new Error(
      `${method} /${path.join("/")} answered ${response.status}: ${await response.text()}`
    );
  }
  return response;
}

/** A small file that is a PDF by its bytes. */
const PDF = Buffer.from(
  "%PDF-1.4\n1 0 obj << >> endobj\ntrailer << >>\n%%EOF\n"
);

/** The upload the files entry's preparation started, which its run confirms. */
let startedUpload = "";

/**
 * `entry`, held to rows that keep `facts` as well: the area a settings row is
 * about, which the namespace alone does not say.
 */
const keeping = (facts: Record<string, unknown>, entry: Entry): Entry => ({
  ...entry,
  withFacts: facts,
});

/** No transport reaches the auth method map: no REST route, Direct API call or operation names its service. */
const NO_DOOR =
  "No door reaches it: the route parser maps no request to the `auth` service, so only server code calling the dispatcher itself does, as the site's own work. A person's sign-up, password change, reset and verification go through the auth router, whose handlers record them.";

/** A collection with a publish lifecycle, whose entries a release can hold. */
const LEDGER_POSTS = "ledger-posts";

/** What the data run steering's pending entries follow. */
const DATA_RUN_FOLLOW_UP =
  "the follow-up change that records a data run's cancel and resume";

/** The trash record the trash entry's preparation made, which its run empties. */
let trashRecord = "";

/** The entry the content change's preparation made, with the revision its run names. */
let toChange: { id: string; rev: unknown } = { id: "", rev: undefined };

/** Runs the operation `id` through the site's door, as the admin's own command-line sign-in. */
async function runAsAdmin(
  { t, admin }: Site,
  id: string,
  input: unknown
): Promise<void> {
  const [list, actor] = await Promise.all([
    assembleOperationList({ core: CORE_OPERATIONS }),
    siteActorFor(t.adapter as unknown as Parameters<typeof siteActorFor>[0])({
      kind: "cli",
      credential: {
        purpose: "cli-sign-in",
        userId: admin,
        credentialId: "ledger-sign-in",
      },
    } as unknown as Parameters<ReturnType<typeof siteActorFor>>[0]),
  ]);
  const { status, error } = await list.run(
    { operation: id, input, door: "site", caller: actor.caller },
    {
      activity: actor.activity,
      approval: { decide: () => Promise.resolve({ kind: "run" }) },
      site: actor.site,
    }
  );
  if (status !== "done") {
    throw new Error(`${id} ended ${status}`, { cause: error });
  }
}

/**
 * What each operation records, keyed `<service>.<method>`, or why it is
 * exempt or pending. Runners act on the fixture site in this order.
 */
const LEDGER: Record<string, Entry> = {
  // A person's account.
  "users.listUsers": reads("users", "listUsers"),
  "users.getUserById": reads("users", "getUserById", s => ({
    userId: s.person,
  })),
  "users.getCurrentUser": reads("users", "getCurrentUser", s => ({
    userId: s.admin,
  })),
  "users.findByEmail": reads("users", "findByEmail", () => ({
    email: "person@example.com",
  })),
  "users.hasPassword": reads("users", "hasPassword", s => ({
    userId: s.person,
  })),
  "users.getUserPasswordHashById": reads(
    "users",
    "getUserPasswordHashById",
    s => ({ userId: s.person })
  ),
  "users.getCurrentUserPermissions": reads(
    "users",
    "getCurrentUserPermissions",
    s => ({ userId: s.admin })
  ),
  "users.getCurrentUserCapabilities": reads(
    "users",
    "getCurrentUserCapabilities",
    s => ({ userId: s.admin })
  ),
  "users.createLocalUser": records(
    ["user-created"],
    "users",
    "createLocalUser",
    () => ({}),
    () => ({ email: "made@example.com", name: "Made", password: PASSWORD })
  ),
  "users.updateUser": records(
    ["user-updated"],
    "users",
    "updateUser",
    s => ({ userId: s.person }),
    () => ({ name: "Person Renamed" })
  ),
  "users.updateCurrentUser": records(
    ["user-updated"],
    "users",
    "updateCurrentUser",
    s => ({ userId: s.admin }),
    () => ({ name: "Admin Renamed" })
  ),
  "users.updatePasswordHash": {
    records: ["password-changed"],
    run: async site =>
      dispatch(
        site,
        "users",
        "updatePasswordHash",
        { userId: site.person },
        { passwordHash: await appPasswordDigester().hash(`${PASSWORD}-x`) }
      ),
  },
  "users.deleteUser": records(["user-deleted"], "users", "deleteUser", s => ({
    userId: s.doomed,
  })),

  // Roles and what they grant.
  "rbac.listRoles": reads("rbac", "listRoles"),
  "rbac.getRoleById": reads("rbac", "getRoleById", s => ({ roleId: s.role })),
  "rbac.getRoleByName": reads("rbac", "getRoleByName", () => ({
    name: "desk-editor",
  })),
  "rbac.listPermissions": reads("rbac", "listPermissions"),
  "rbac.getPermissionById": reads("rbac", "getPermissionById", s => ({
    permissionId: s.read,
  })),
  "rbac.listRolePermissions": reads("rbac", "listRolePermissions", s => ({
    roleId: s.role,
  })),
  "rbac.listUserRoles": reads("rbac", "listUserRoles", s => ({
    userId: s.person,
  })),
  "rbac.listUserRoleNames": reads("rbac", "listUserRoleNames", s => ({
    userId: s.person,
  })),
  "rbac.listAncestorRoles": reads("rbac", "listAncestorRoles", s => ({
    roleId: s.role,
  })),
  "rbac.listDescendantRoles": reads("rbac", "listDescendantRoles", s => ({
    roleId: s.role,
  })),
  "rbac.createRole": records(
    ["role-created"],
    "rbac",
    "createRole",
    () => ({}),
    s => ({ name: "Desk lead", slug: "desk-lead", permissionIds: [s.read] })
  ),
  "rbac.updateRole": records(
    ["role-updated"],
    "rbac",
    "updateRole",
    s => ({ roleId: s.otherRole }),
    () => ({ description: "Reviews the desk" })
  ),
  "rbac.setRolePermissions": records(
    ["role-permissions-changed"],
    "rbac",
    "setRolePermissions",
    s => ({ roleId: s.role }),
    s => ({ permissionIds: [s.read] })
  ),
  "rbac.addPermissionToRole": records(
    ["role-permissions-changed"],
    "rbac",
    "addPermissionToRole",
    s => ({ roleId: s.role }),
    () => ({ action: "update", resource: "widgets" })
  ),
  "rbac.removePermissionFromRole": records(
    ["role-permissions-changed"],
    "rbac",
    "removePermissionFromRole",
    s => ({ roleId: s.role, permissionId: s.update })
  ),
  "rbac.addRoleInheritance": records(
    ["role-updated"],
    "rbac",
    "addRoleInheritance",
    s => ({ parentRoleId: s.role }),
    s => ({ childRoleId: s.otherRole })
  ),
  "rbac.removeRoleInheritance": records(
    ["role-updated"],
    "rbac",
    "removeRoleInheritance",
    s => ({ parentRoleId: s.role, childRoleId: s.otherRole })
  ),
  "rbac.assignRoleToUser": records(
    ["role-assigned"],
    "rbac",
    "assignRoleToUser",
    s => ({ userId: s.person }),
    s => ({ roleId: s.role })
  ),
  "rbac.unassignRoleFromUser": records(
    ["role-revoked"],
    "rbac",
    "unassignRoleFromUser",
    s => ({ userId: s.person, roleId: s.role })
  ),
  "rbac.deleteRole": records(["role-deleted"], "rbac", "deleteRole", s => ({
    roleId: s.otherRole,
  })),
  "rbac.ensurePermission": records(
    ["permission-created"],
    "rbac",
    "ensurePermission",
    () => ({}),
    () => ({
      action: "delete",
      resource: "widgets",
      name: "Delete widgets",
      slug: "delete-widgets",
    })
  ),
  "rbac.updatePermission": records(
    ["permission-updated"],
    "rbac",
    "updatePermission",
    s => ({ permissionId: s.read }),
    () => ({ description: "Reads widgets" })
  ),
  // The permission the ensure above made, deleted by its action and resource.
  "rbac.deletePermission": records(
    ["permission-deleted"],
    "rbac",
    "deletePermission",
    () => ({ action: "delete", resource: "widgets" })
  ),
  "rbac.deletePermissionById": records(
    ["permission-deleted"],
    "rbac",
    "deletePermissionById",
    s => ({ permissionId: s.spare })
  ),

  // A person's external identities.
  "identities.listUserIdentities": reads(
    "identities",
    "listUserIdentities",
    s => ({ userId: s.person })
  ),
  "identities.unlinkUserIdentity": records(
    ["identity-unlinked"],
    "identities",
    "unlinkUserIdentity",
    s => ({ userId: s.person, identityId: s.identity })
  ),

  // The auth method map, which no door reaches.
  "auth.registerUser": exempt("no-door", NO_DOOR),
  "auth.verifyCredentials": exempt("no-door", NO_DOOR),
  "auth.changePassword": exempt("no-door", NO_DOOR),
  "auth.generatePasswordResetToken": exempt("no-door", NO_DOOR),
  "auth.resetPasswordWithToken": exempt("no-door", NO_DOOR),
  "auth.generateEmailVerificationToken": exempt("no-door", NO_DOOR),
  "auth.verifyEmail": exempt("no-door", NO_DOOR),
  "auth.cleanupExpiredTokens": exempt("no-door", NO_DOOR),

  // The user fields, a settings area of their own.
  "userFields.listUserFields": exempt("read-only", "Lists the user fields."),
  "userFields.getField": exempt("read-only", "Reads one user field."),
  "userFields.createField": keeping(
    { area: "user-fields" },
    records(
      ["settings"],
      "userFields",
      "createField",
      () => ({}),
      () => ({ name: "deskPhone", label: "Desk phone", type: "text" })
    )
  ),
  "userFields.updateField": keeping(
    { area: "user-fields" },
    records(
      ["settings"],
      "userFields",
      "updateField",
      s => ({ fieldId: s.fields.changed }),
      () => ({ label: "Office" })
    )
  ),
  "userFields.deleteField": keeping(
    { area: "user-fields" },
    records(["settings"], "userFields", "deleteField", s => ({
      fieldId: s.fields.doomed,
    }))
  ),
  "userFields.reorderFields": keeping(
    { area: "user-fields" },
    records(
      ["settings"],
      "userFields",
      "reorderFields",
      () => ({}),
      s => ({ fieldIds: [s.fields.moved, s.fields.changed] })
    )
  ),

  // A plugin's settings, saved by a person through the plugin settings route.
  "pluginSettings.updatePluginSettings": {
    records: ["settings"],
    run: async site =>
      runWithRequestCaller(
        { userId: site.admin, actor: { type: "user", id: site.admin } },
        async () => {
          await dispatchPluginSettings(
            { adapter: site.t.adapter } as unknown as ServiceContainer,
            { plugins: [settingsPlugin] } as never,
            "updatePluginSettings",
            { plugin: PLUGIN },
            { apiKey: "changed" }
          );
        }
      ),
  },
  "pluginSettings.getPluginSettings": {
    reads: true,
    run: async site => {
      await dispatchPluginSettings(
        { adapter: site.t.adapter } as unknown as ServiceContainer,
        { plugins: [settingsPlugin] } as never,
        "getPluginSettings",
        { plugin: PLUGIN },
        undefined
      );
    },
  },

  // The services the route handler serves itself, and the dispatcher's that
  // branch in code rather than from a named map: one entry each.
  "webhooks.*": {
    records: ["webhooks"],
    run: async site => {
      const endpoints = site.t.getService(
        "webhookEndpointService"
      ) as unknown as WebhookEndpointService;
      await endpoints.createEndpoint(
        {
          name: "Orders",
          url: "https://93.184.216.34/hooks",
          eventTypes: ["entry.updated"],
        } as never,
        site.admin,
        { type: "user", id: site.admin }
      );
    },
  },
  "generalSettings.*": {
    records: ["settings"],
    run: async site => {
      await (
        site.t.getService(
          "generalSettingsService"
        ) as unknown as GeneralSettingsService
      ).updateSettings(
        { applicationName: "Acme" },
        { type: "user", id: site.admin }
      );
    },
  },
  // The "Share anonymous usage data" switch, turned off as the route turns it
  // (`api/usage-data`), with no server variable locking it.
  "usageData.*": {
    records: ["settings"],
    run: async site => {
      await changeUsageSwitch(
        {
          meta: site.t.getService("metaService") as unknown as MetaService,
          transaction: usageSwitchTransaction(site.t.adapter),
          recordChange: recordUsageSwitchChange,
        },
        { enabled: false, actor: { type: "user", id: site.admin }, env: {} }
      );
    },
  },
  "adminMeta.sidebarGroups": {
    records: ["settings"],
    run: async site => {
      await (
        site.t.getService(
          "generalSettingsService"
        ) as unknown as GeneralSettingsService
      ).updateCustomSidebarGroups([{ slug: "shop", name: "Shop" }], {
        type: "user",
        id: site.admin,
      });
    },
  },
  "collections.*": exempt(
    "own-suite",
    "An entry's writes are recorded by the content trail, and a collection's Schema Builder save by the save writer, each held by its suite.",
    "src/domains/audit/__tests__/mutation-activity.integration.test.ts"
  ),
  "singles.*": exempt(
    "own-suite",
    "As `collections.*`, for a Single.",
    "src/domains/audit/__tests__/single-save-activity.integration.test.ts"
  ),
  "field-groups.*": exempt(
    "own-suite",
    "A component's Schema Builder save goes through the save writer, which records every save of the three kinds.",
    "src/domains/schema/builder-save/__tests__/schema-save-activity.integration.test.ts"
  ),
  "schema.*": exempt(
    "own-suite",
    "As `field-groups.*`: every Schema Builder save, through the save writer.",
    "src/domains/schema/builder-save/__tests__/schema-save-activity.integration.test.ts"
  ),
  "emailProviders.*": exempt(
    "own-suite",
    "A provider made, changed or deleted is recorded after it commits.",
    "src/domains/email/__tests__/provider-activity.test.ts"
  ),
  "emailTemplates.*": exempt(
    "own-suite",
    "A template changed or reset is recorded after it commits.",
    "src/domains/email/__tests__/template-activity.test.ts"
  ),
  "apiKeys.*": exempt(
    "own-suite",
    "A key made, changed or revoked writes its security row in its transaction.",
    "src/domains/auth/__tests__/api-key-audit-rows.integration.test.ts"
  ),
  "previewLinks.*": exempt(
    "own-suite",
    "A preview link made or revoked writes its security row.",
    "src/api/__tests__/preview-links-recorded.integration.test.ts"
  ),
  "workflows.*": exempt(
    "own-suite",
    "A workflow's settings saved are recorded under `settings`.",
    "src/domains/workflows/__tests__/workflow-settings-api.integration.test.ts"
  ),
  // A person's Retry of a failed job, through the Direct API as REST calls
  // it; the Cancel is probed on its own below.
  "jobs.*": {
    records: ["background-jobs"],
    run: async site => {
      const id = await failedJob(site);
      await site.t.nextly.jobs.retry({ id, ...checkedAs(site.admin) });
    },
  },
  "languages.*": {
    records: ["settings"],
    withFacts: { area: "languages" },
    run: async site => {
      await adminRest(site, "POST", ["languages"], {
        kind: "add",
        code: "de",
        label: "Deutsch",
      });
    },
  },
  // A release made by a person; every other change to one is probed on its
  // own below.
  "releases.*": {
    records: ["content-releases"],
    run: async site => {
      await site.t.nextly.releases.create({
        title: "Ledger launch",
        userId: site.admin,
        overrideAccess: false,
      });
    },
  },
  // The translation worklist, one of the two reads this service serves, in
  // the language the languages entry above added.
  // A suggestion dismissed and a translation kept as it is are reached
  // through an entry's or a Single's routes, and run by this probe in their
  // own suite.
  "translations.*": {
    reads: true,
    run: async site => {
      await adminRest(
        site,
        "GET",
        ["translations"],
        undefined,
        200,
        "?locale=de"
      );
    },
  },
  // A private file's upload confirmed, as the uploader confirms it: the
  // start and the bytes sent to storage are made ready first, so the confirm
  // alone is judged. A files collection is hidden in the admin, so its
  // entry's writes have no activity row; the confirm writes its security row.
  "files.*": {
    records: ["file.uploaded"],
    prepare: async site => {
      const response = await adminRest(
        site,
        "POST",
        ["files", FILES, "uploads"],
        { filename: "note.pdf", mimeType: "application/pdf", size: PDF.length },
        201
      );
      const { item } = (await response.json()) as {
        item: {
          id: string;
          upload: {
            url: string;
            method: string;
            headers: Record<string, string>;
          };
        };
      };
      startedUpload = item.id;
      if (!site.storage.browserPut(item.upload as never, PDF).ok) {
        throw new Error("the upload's bytes were refused");
      }
    },
    run: async site => {
      await adminRest(site, "POST", [
        "files",
        FILES,
        "uploads",
        startedUpload,
        "complete",
      ]);
    },
  },
  // The trash emptied by a person, as the admin empties it through REST: the
  // entry is made and moved to the trash first, so the emptying alone is
  // judged. It records each entry it removed as a delete of that entry by
  // the person, marked as emptied. A restore records through the content
  // trail as the entry's create, held by
  // `src/domains/trash/__tests__/restore-and-empty.integration.test.ts`;
  // the list only reads.
  "trash.*": {
    records: [LEDGER_POSTS],
    withFacts: { trash: "emptied" },
    prepare: async site => {
      const made = await site.t.nextly.create({
        collection: LEDGER_POSTS as never,
        data: { title: "Trashed", status: "draft" } as never,
      });
      const id = String(made.item.id);
      await site.t.nextly.delete({ collection: LEDGER_POSTS as never, id });
      const [record] = await site.t.adapter.select<{ id: string }>(
        TRASH_TABLE,
        {
          columns: ["id"],
          where: { and: [{ column: "itemId", op: "=", value: id }] },
        }
      );
      trashRecord = String(record?.id);
    },
    run: async site => {
      await adminRest(site, "POST", ["trash", "empty"], {
        collection: LEDGER_POSTS,
        ids: [trashRecord],
      });
    },
  },
  // The site's AI access level and who may connect AI apps, each changed by a
  // person through its own route.
  "aiAccess.*": exempt(
    "own-suite",
    "A change of the AI access level, or of who may connect AI apps, writes its `ai-access` activity row in its own transaction.",
    "src/api/__tests__/ai-access.integration.test.ts"
  ),
  // An owner turning a plugin's email to the owners off or on.
  "pluginSuperAdminEmails.*": exempt(
    "own-suite",
    "An owner's choice to turn a plugin's email off or on writes one activity row naming the plugin, the event and the choice; reading the list changes nothing.",
    "src/domains/email/__tests__/plugin-super-admin-email.integration.test.ts"
  ),
  // The command line's browser sign-in, finished or refused.
  "cliSignIn.*": exempt(
    "own-suite",
    "A finished sign-in writes its `login-succeeded` security row, and a refused one its `login-failed` row, through the audit writer.",
    "src/api/__tests__/cli-sign-in.test.ts"
  ),
  // The approval page's read and decision on a held request.
  "approvalPage.*": exempt(
    "own-suite",
    "An approval's run writes each operation's `operation-runs` row naming the approval; the decision itself is the request's own record, kept on it, and its Inbox item is taken away.",
    "src/api/__tests__/approval-decision.integration.test.ts"
  ),
  // The caller withdrawing its own waiting approval request.
  "approvals.reject": exempt(
    "own-suite",
    "Withdraws the caller's own waiting request: the change is the request's own record, kept on it, and its Inbox item is taken away.",
    "src/api/__tests__/approvals-operations.integration.test.ts"
  ),
  // An agent's request for an API key, made by its person on the approval page.
  "api-keys.request": exempt(
    "own-suite",
    "The key it makes writes its `api-key-created` security row, naming the person, the agent that asked and the request; the run itself writes its `operation-runs` row naming the approval.",
    "src/api/__tests__/api-key-requests.integration.test.ts"
  ),
  // The media library written from the command line.
  "media.upload": exempt(
    "own-suite",
    "The run writes its `operation-runs` row, naming the person and the door, in the site's Activity log.",
    "src/operations/core/media/__tests__/media-operations.integration.test.ts"
  ),
  "media.delete": exempt(
    "own-suite",
    "As `media.upload`.",
    "src/operations/core/media/__tests__/media-operations.integration.test.ts"
  ),
  // Content saved as a draft from the command line, recorded as any save of an entry is.
  "content.create": {
    records: [LEDGER_POSTS],
    run: site =>
      runAsAdmin(site, "content.create", {
        collection: LEDGER_POSTS,
        fields: { title: "Made by a command" },
      }),
  },
  "content.update": {
    records: [LEDGER_POSTS],
    prepare: async site => {
      const { item } = await site.t.nextly.create({
        collection: LEDGER_POSTS as never,
        data: { title: "To change", status: "draft" } as never,
      });
      const { id, _rev: rev } = item as { id: unknown; _rev?: unknown };
      toChange = { id: String(id), rev };
    },
    run: site =>
      runAsAdmin(site, "content.update", {
        collection: LEDGER_POSTS,
        ...toChange,
        fields: { title: "Changed by a command" },
      }),
  },
  // The sites a project knows, kept in its own file.
  "sites.add": exempt(
    "machine-only",
    "Adds a site to the project's `nextly.sites.json` on this machine; the site's database is never opened."
  ),
  "sites.remove": exempt(
    "machine-only",
    "Removes a site from the project's `nextly.sites.json` on this machine; the site's database is never opened."
  ),
  // The upgrade moves the project's packages; `nextly migrate` is what brings
  // the database after it.
  upgrade: exempt(
    "machine-only",
    "Changes the project's package.json, lockfile and installed packages on this machine; the site's database is never opened."
  ),
  // A background data run steered from the operation list, not a job of the
  // queue the Direct API's `jobs.*` reaches.
  "jobs.cancel": pending(
    DATA_RUN_FOLLOW_UP,
    "Asks a data run to stop by changing its row, and records nothing yet; recording it comes next."
  ),
  "jobs.resume": pending(
    DATA_RUN_FOLLOW_UP,
    "Restarts a paused or stopped data run by changing its row, and records nothing yet; recording it comes next."
  ),
  "notices.*": exempt(
    "personal",
    "A notice read or dismissed is the reader's own; no one else sees it."
  ),
  "dashboard.*": exempt(
    "personal",
    "Pins, the widget layout and the setup card are the person's own view."
  ),
  "mePreferences.*": exempt(
    "personal",
    "Folded groups, the last list opened and the editor panel are the person's own view."
  ),
  "meRecent.*": exempt(
    "personal",
    "The entries and Singles a person opened last are their own view."
  ),
  // Telemetry is this machine's own setting, kept in a file beside the
  // project, and its operations open no database.
  "telemetry.enable": exempt(
    "machine-only",
    "Turns on usage data for this machine, in a file; the site's database is never opened."
  ),
  "telemetry.disable": exempt(
    "machine-only",
    "Turns off usage data for this machine, in a file; the site's database is never opened."
  ),
  "telemetry.reset": exempt(
    "machine-only",
    "Replaces this machine's anonymous ID, in a file; the site's database is never opened."
  ),
  "documentLock.*": exempt(
    "transient",
    "An advisory claim on a document that lapses on its own and refuses no write."
  ),
  "ai.*": exempt(
    "read-only",
    "Answers whether AI is configured and what the caller may do with it."
  ),
  "previewUrl.*": exempt("read-only", "Answers a document's preview address."),
  "environment.*": exempt(
    "read-only",
    "Answers whether the site is held, what waits, and whom to ask."
  ),
  "contentEvents.*": exempt("read-only", "Reads a subject's content events."),
  "activityLogRead.listActivityLog": exempt(
    "read-only",
    "The activity log's one read of activity and security rows together."
  ),
  "activityLogRead.getActivityLogFilters": exempt(
    "read-only",
    "The choices the activity log's filters offer this reader."
  ),
  "activityLogRead.getActivityLogRow": exempt(
    "read-only",
    "One row of the activity log, as its reader may see it."
  ),
  // A read of the log that records it was made, as the admin's Export button
  // asks for it: it changes no table, and writes its own security row.
  "activityLogRead.exportActivityLog": {
    reads: true,
    recordsItself: ["activity-log-exported"],
    run: async site => {
      const path = ["activity-log", "export"];
      const response = await createDynamicHandlers().POST(
        new Request(`http://localhost/api/${path.join("/")}`, {
          method: "POST",
          headers: {
            cookie: await sessionCookie(site.admin),
            origin: "http://localhost",
            "content-type": "application/json",
          },
          body: JSON.stringify({ format: "csv", filters: {} }),
        }),
        { params: Promise.resolve({ params: path }) }
      );
      if (response.status !== 200) {
        throw new Error(`the export answered ${response.status}`);
      }
      await response.text();
    },
  },
  "scheduledWork.*": exempt(
    "read-only",
    "Answers whether scheduled work runs."
  ),
  "contentViews.*": exempt(
    "read-only",
    "Answers the Content panel's Views and their numbers, read as the person."
  ),
  "rolesScreen.*": exempt(
    "read-only",
    "Answers what the roles screen shows for each collection and Single."
  ),
  "email.*": exempt(
    "read-only",
    "The Email hub's delivery log reads; a search by address records itself."
  ),
  "authRouter.*": exempt(
    "own-suite",
    "Sign-ins, sign-ups, password changes and refused cross-site requests are recorded by the auth router's handlers.",
    "src/domains/audit/__tests__/no-values-in-rows.integration.test.ts"
  ),
};

/** A job type of the check's own, which does nothing. */
const LEDGER_JOB = "test:ledger-job";

/** Checked as the person `userId` is, through the Direct API. */
const checkedAs = (userId: string) => ({
  user: { id: userId },
  overrideAccess: false as const,
});

/** A job of the check's own type, queued, as `state` leaves it. */
async function queuedJob(
  site: Site,
  state: "pending" | "failed",
  runAt: Date | null = null
): Promise<string> {
  const registry = container.get<JobRegistry>("jobRegistry");
  if (registry.get(LEDGER_JOB) === undefined) {
    registry.register(defineJob({ slug: LEDGER_JOB, handler: async () => {} }));
  }
  const { id } = await new JobsRepository(site.t.adapter).enqueue({
    slug: LEDGER_JOB,
    input: {},
    runAt,
    runAsUserId: null,
    dedupeKey: null,
    now: new Date(),
  });
  if (state === "failed") {
    // Failed as a run leaves it, without running it: a run writes the job's
    // own row, which would read as the person's.
    await site.t.adapter.update(
      "nextly_jobs",
      { state: "failed", attempt_count: 1, last_error: "refused" },
      { and: [{ column: "id", op: "=", value: id }] }
    );
  }
  return id;
}

/** A job that failed for good, for a person to retry. */
const failedJob = (site: Site) => queuedJob(site, "failed");

/** A plugin with settings, for the plugin settings route to save. */
const settingsPlugin = definePlugin({
  name: PLUGIN,
  version: "1.0.0",
  nextly: ">=0.0.0",
  contributes: { settings: z.object({ apiKey: z.string().default("") }) },
});

/**
 * The methods of the plugin settings route, which branches on them rather
 * than dispatching from a map: named here as the route names them, so the
 * check holds the two it serves.
 */
const PLUGIN_SETTINGS_METHODS = ["getPluginSettings", "updatePluginSettings"];

/**
 * The methods of the Activity log's route, which branches on them in code
 * as the plugin settings route does: named as the route parser names them.
 */
const ACTIVITY_LOG_METHODS = [
  "listActivityLog",
  "getActivityLogFilters",
  "exportActivityLog",
  "getActivityLogRow",
];

/**
 * The writers a request reaches outside both service tables: the custom
 * sidebar groups' admin route and the auth router. The one hand-kept part of
 * the population, because neither is routed through a table.
 */
const ROUTE_WRITERS = ["adminMeta.sidebarGroups", "authRouter.*"] as const;

/** The services whose methods are dispatched from a map naming them. */
const METHOD_MAPS: Readonly<Record<string, readonly string[]>> = {
  users: USER_METHOD_NAMES,
  rbac: RBAC_METHOD_NAMES,
  auth: AUTH_METHOD_NAMES,
  identities: IDENTITY_METHOD_NAMES,
  userFields: USER_FIELDS_METHOD_NAMES,
  pluginSettings: PLUGIN_SETTINGS_METHODS,
  activityLogRead: ACTIVITY_LOG_METHODS,
};

/** The structures a request is routed through, for the population. */
interface Routing {
  dispatched: readonly string[];
  direct: Iterable<string>;
  operations: readonly Pick<OperationDefinition, "id" | "level" | "raise">[];
}

const ROUTING: Routing = {
  dispatched: DISPATCHED_SERVICES,
  direct: DIRECT_DISPATCH_SERVICES,
  operations: CORE_OPERATIONS,
};

/**
 * Every operation a request reaches: each service the dispatcher or the route
 * handler serves, by method where a map names its methods and as the service
 * where it does not, the route writers outside both, and every operation on
 * the list that can change state.
 */
function population(routing: Routing): string[] {
  const members = new Set<string>(ROUTE_WRITERS);
  for (const service of [...routing.dispatched, ...routing.direct]) {
    const methods = METHOD_MAPS[service];
    if (methods === undefined) members.add(`${service}.*`);
    else for (const method of methods) members.add(`${service}.${method}`);
  }
  for (const id of writingOperations(routing.operations)) members.add(id);
  return [...members].sort();
}

/**
 * The operations on `list` that can change state: their own level, or one a
 * case raises them to, is `draft` or above. Read from the levels' order.
 */
function writingOperations(
  list: readonly Pick<OperationDefinition, "id" | "level" | "raise">[]
): string[] {
  const writes = (level: RiskLevel) => levelRank(level) >= levelRank("draft");
  return list
    .filter(
      op => writes(op.level) || (op.raise ?? []).some(r => writes(r.level))
    )
    .map(op => op.id)
    .sort();
}

/** What the ledger lacks of `members`, and what it holds beyond them. */
function membership(
  members: readonly string[],
  ledger: Readonly<Record<string, Entry>>
) {
  const named = Object.keys(ledger);
  return {
    missing: members.filter(name => !named.includes(name)),
    extra: named.filter(name => !members.includes(name)),
  };
}

/** Each entry whose exemption or pending mark does not say why, by name. */
function unexplained(ledger: Readonly<Record<string, Entry>>): string[] {
  return Object.entries(ledger)
    .filter(([, entry]) => {
      if ("exempt" in entry) {
        const { category, reason, suite } = entry.exempt;
        if (!(EXEMPT_CATEGORIES as readonly string[]).includes(category)) {
          return true;
        }
        if (reason.trim() === "") return true;
        if (category === "own-suite") {
          return suite === undefined || !existsSync(join(PACKAGE_ROOT, suite));
        }
        return false;
      }
      if ("pending" in entry) {
        return (
          entry.pending.follows.trim() === "" ||
          entry.pending.reason.trim() === ""
        );
      }
      return false;
    })
    .map(([name]) => name)
    .sort();
}

/** The package root, where an `own-suite` exemption's suite is named from. */
const PACKAGE_ROOT = join(__dirname, "..", "..");

/** The ledger's entries the probe runs: those that record or read. */
function runnable(
  ledger: Readonly<Record<string, Entry>>,
  site: Site
): ProbedOperation[] {
  return Object.entries(ledger).flatMap(([name, entry]) =>
    "run" in entry
      ? [
          {
            name,
            declared: entry,
            run: () => entry.run(site),
            ...(entry.prepare === undefined
              ? {}
              : { prepare: () => entry.prepare!(site) }),
          },
        ]
      : []
  );
}

async function boot(dialect: TestDialect): Promise<Site> {
  const storage = new MemoryPrivateStorage();
  const options = {
    plugins: [settingsPlugin],
    storagePlugins: [storage.plugin([FILES])],
    collections: [
      defineCollection({
        slug: LEDGER_POSTS,
        status: true,
        fields: [text({ name: "title" })],
      }),
      defineCollection({
        slug: FILES,
        files: {
          visibility: "private" as const,
          accept: ["application/pdf"],
          maxSize: 64 * 1024,
        },
        fields: [text({ name: "note" })],
      }),
    ],
  };
  const t = await createTestNextly(
    dialect === "sqlite" ? options : { dialect, ...options }
  );
  handle = t;
  const admin = await makeUser(t, "admin@example.com");
  const person = await makeUser(t, "person@example.com");
  const doomed = await makeUser(t, "doomed@example.com");
  const identity = randomUUID();
  await t.adapter.insert(EXTERNAL_IDENTITIES_TABLE, {
    id: identity,
    providerKey: "acme-sso",
    issuer: "https://sso.example.com",
    subject: "person-1",
    keyDigest: externalIdentityKeyDigest(
      "acme-sso",
      "https://sso.example.com",
      "person-1"
    ),
    userId: person,
    createdAt: new Date("2020-01-01T00:00:00Z"),
  });
  const userFields = t.getService(
    "userFieldDefinitionService"
  ) as unknown as UserFieldDefinitionService;
  const field = async (name: string) =>
    (await userFields.createField({ name, label: name, type: "text" } as never))
      .id;
  const permission = async (action: string) => {
    const id = randomUUID();
    await t.adapter.insert("permissions", {
      id,
      name: `${action} widgets`,
      slug: `${action}-widgets`,
      action,
      resource: "widgets",
    });
    return id;
  };
  return {
    t,
    admin,
    person,
    doomed,
    role: await makeRole(t, "desk-editor"),
    otherRole: await makeRole(t, "desk-reviewer"),
    read: await permission("read"),
    update: await permission("update"),
    spare: await permission("publish"),
    identity,
    fields: {
      changed: await field("office"),
      doomed: await field("pager"),
      moved: await field("extension"),
    },
    storage,
  };
}

describe("the population the check reads", () => {
  it("holds every operation a request reaches in the ledger, and nothing else", () => {
    const members = population(ROUTING);
    // Read from each source: a method map, a dispatched service that
    // branches in code, a service the route handler serves, a route writer.
    expect(members).toEqual(
      expect.arrayContaining([
        "rbac.setRolePermissions",
        "collections.*",
        "webhooks.*",
        "jobs.*",
        "adminMeta.sidebarGroups",
      ])
    );
    expect(membership(members, LEDGER)).toEqual({ missing: [], extra: [] });
  });

  it("finds a service added to the dispatcher that the ledger does not name", () => {
    const planted = population({
      ...ROUTING,
      dispatched: [...ROUTING.dispatched, "backups"],
    });
    expect(membership(planted, LEDGER).missing).toEqual(["backups.*"]);
  });

  it("finds a method added to a map that the ledger does not name", () => {
    const planted = [...population(ROUTING), "rbac.renameEveryRole"].sort();
    expect(membership(planted, LEDGER).missing).toEqual([
      "rbac.renameEveryRole",
    ]);
  });

  it("says why for every entry it does not run, in a category it knows", () => {
    expect(unexplained(LEDGER)).toEqual([]);
    // The control: an unknown category, an empty reason, a missing suite.
    expect(
      unexplained({
        "planted.unknown": {
          exempt: { category: "because" as never, reason: "x" },
        },
        "planted.empty": exempt("read-only", " "),
        "planted.suite": exempt("own-suite", "x", "src/no-such-suite.test.ts"),
        "planted.pending": pending("", "x"),
      })
    ).toEqual([
      "planted.empty",
      "planted.pending",
      "planted.suite",
      "planted.unknown",
    ]);
  });

  it("selects the list's operations by level, a raised one included", () => {
    const raise = (level: RiskLevel) =>
      [{ when: "w", level, applies: () => true }] as never;
    expect(
      writingOperations([
        { id: "fixture.read", level: "read" },
        { id: "fixture.raised", level: "read", raise: raise("change") },
        { id: "fixture.draft", level: "draft" },
        { id: "fixture.critical", level: "critical" },
      ])
    ).toEqual(["fixture.critical", "fixture.draft", "fixture.raised"]);
  });
});

describe.each(getConfiguredTestDialects())(
  "every operation that changes state records it (%s)",
  dialect => {
    it("reports an operation planted to change a table without a row, and passes one that records", async () => {
      const site = await boot(dialect);
      const rename = (name: string) => () =>
        site.t.adapter
          .update(
            "roles",
            { name },
            { and: [{ column: "id", op: "=", value: site.role }] }
          )
          .then(() => undefined);
      const { observations, findings } = await probeOperations(site.t, [
        {
          name: "planted.silent",
          declared: { records: ["role-updated"] },
          run: rename("Silent"),
        },
        {
          name: "planted.recorded",
          declared: { records: ["settings"] },
          run: async () => {
            await rename("Recorded")();
            await recordSettingsActivity({
              action: "update",
              collection: "settings",
              entityId: "planted",
              entityTitle: "Planted",
              changedFields: ["name"],
              actor: { type: "user", id: site.admin },
              required: true,
            });
          },
        },
        {
          name: "planted.nothing",
          declared: { records: ["role-updated"] },
          run: async () => {},
        },
        // A row of the right namespace about another area is no record of
        // this operation's.
        {
          name: "planted.other-area",
          declared: { records: ["settings"], withFacts: { area: "languages" } },
          run: async () => {
            await rename("Other area")();
            await recordSettingsActivity({
              action: "update",
              collection: "settings",
              entityId: "planted-area",
              entityTitle: "Planted area",
              changedFields: ["name"],
              metadata: { area: "general" },
              actor: { type: "user", id: site.admin },
              required: true,
            });
          },
        },
        {
          name: "planted.read-that-writes",
          declared: { reads: true },
          run: rename("Written"),
        },
        {
          name: "planted.read-unrecorded",
          declared: { reads: true, recordsItself: ["activity-log-exported"] },
          run: async () => {},
        },
        {
          name: "planted.read-recorded",
          declared: { reads: true, recordsItself: ["settings"] },
          run: async () => {
            await recordSettingsActivity({
              action: "update",
              collection: "settings",
              entityId: "planted-read",
              entityTitle: "Planted read",
              changedFields: ["name"],
              actor: { type: "user", id: site.admin },
              required: true,
            });
          },
        },
      ]);
      // Each planted operation was run and read.
      expect(observations.map(o => o.name)).toEqual([
        "planted.silent",
        "planted.recorded",
        "planted.nothing",
        "planted.other-area",
        "planted.read-that-writes",
        "planted.read-unrecorded",
        "planted.read-recorded",
      ]);
      expect(findings.map(f => [f.name, f.verdict, f.changedTables])).toEqual([
        ["planted.silent", "unrecorded", ["roles"]],
        ["planted.nothing", "inert", []],
        ["planted.other-area", "unrecorded", ["roles"]],
        ["planted.read-that-writes", "wrote", ["roles"]],
        ["planted.read-unrecorded", "unrecorded", []],
      ]);
    });

    it("runs a planted operation list through the same path, reporting the operation that records nothing", async () => {
      const site = await boot(dialect);
      // An operation list of two that change state, as the one list will
      // hold them, each with its ledger entry.
      const routing: Routing = {
        dispatched: [],
        direct: [],
        operations: [
          { id: "planted.roles.describe", level: "change" },
          { id: "planted.roles.rename", level: "change" },
        ],
      };
      const ledger: Record<string, Entry> = {
        "adminMeta.sidebarGroups": LEDGER["adminMeta.sidebarGroups"]!,
        "authRouter.*": LEDGER["authRouter.*"]!,
        "planted.roles.describe": {
          records: ["role-updated"],
          run: async s => {
            await new ServiceContainer(s.t.adapter).roles.updateRole(
              s.role,
              { description: "Described" },
              { userId: s.admin, actor: { type: "user", id: s.admin } }
            );
          },
        },
        "planted.roles.rename": {
          records: ["role-updated"],
          run: async s => {
            await s.t.adapter.update(
              "roles",
              { name: "Renamed" },
              { and: [{ column: "id", op: "=", value: s.role }] }
            );
          },
        },
      };
      // The list's members are what the ledger names, and both are run.
      expect(membership(population(routing), ledger)).toEqual({
        missing: [],
        extra: [],
      });
      const ran = runnable(ledger, site).filter(op =>
        op.name.startsWith("planted.")
      );
      const { observations, findings } = await probeOperations(site.t, ran);
      expect(observations.map(o => o.name)).toEqual([
        "planted.roles.describe",
        "planted.roles.rename",
      ]);
      expect(findings.map(f => [f.name, f.verdict])).toEqual([
        ["planted.roles.rename", "unrecorded"],
      ]);
    });

    it("finds a row for every operation that changed state, and no change from any read", async () => {
      const site = await boot(dialect);
      const ran = runnable(LEDGER, site);
      const { observations, findings } = await probeOperations(site.t, ran);
      // Every runnable entry was run and read, in full.
      expect(observations.map(o => o.name)).toEqual(ran.map(op => op.name));
      expect(findings).toEqual([]);
    });

    it("records each person's Retry and Cancel of a job, and each change to a release, one by one", async () => {
      const site = await boot(dialect);
      const as = { userId: site.admin, overrideAccess: false as const };
      const created = (await site.t.nextly.create({
        collection: LEDGER_POSTS as never,
        data: { title: "Held", status: "draft" } as never,
      })) as unknown as { item?: { id?: string }; id?: string };
      const entryId = String(created.item?.id ?? created.id);
      const held: { release: string; member: string; draft: string } = {
        release: "",
        member: "",
        draft: "",
      };
      const later = new Date(Date.now() + 7 * 24 * 60 * 60 * 1000);
      const jobs = (name: string, run: () => Promise<void>) => ({
        name,
        declared: { records: ["background-jobs"] },
        run,
      });
      const releases = (name: string, run: () => Promise<void>) => ({
        name,
        declared: { records: ["content-releases"] },
        run,
      });
      const ops: ProbedOperation[] = [
        jobs("jobs.retry", async () => {
          const id = await failedJob(site);
          await site.t.nextly.jobs.retry({ id, ...checkedAs(site.admin) });
        }),
        jobs("jobs.cancel", async () => {
          const id = await queuedJob(site, "pending", later);
          await site.t.nextly.jobs.cancel({ id, ...checkedAs(site.admin) });
        }),
        releases("releases.create", async () => {
          held.release = (
            await site.t.nextly.releases.create({ title: "Probed", ...as })
          ).id;
        }),
        releases("releases.addMember", async () => {
          held.member = (
            await site.t.nextly.releases.addMember({
              releaseId: held.release,
              scopeKind: "collection",
              scopeSlug: LEDGER_POSTS,
              entryId,
              locale: null,
              action: "publish",
              ...as,
            })
          ).id;
        }),
        releases("releases.changeMemberAction", async () => {
          await site.t.nextly.releases.changeMemberAction({
            releaseId: held.release,
            memberId: held.member,
            action: "unpublish",
            ...as,
          });
        }),
        releases("releases.schedule", async () => {
          await site.t.nextly.releases.schedule({
            id: held.release,
            at: later,
            timezone: "UTC",
            ...as,
          });
        }),
        releases("releases.removeMember", async () => {
          await site.t.nextly.releases.removeMember({
            releaseId: held.release,
            memberId: held.member,
            ...as,
          });
        }),
        releases("releases.update", async () => {
          await site.t.nextly.releases.update({
            id: held.release,
            title: "Probed, renamed",
            ...as,
          });
        }),
        {
          // The draft it deletes is made first, so the delete alone is
          // judged.
          ...releases("releases.delete", async () => {
            await site.t.nextly.releases.delete({ id: held.draft, ...as });
          }),
          prepare: async () => {
            held.draft = (
              await site.t.nextly.releases.create({
                title: "Probed, dropped",
                ...as,
              })
            ).id;
          },
        },
        releases("releases.cancel", async () => {
          await site.t.nextly.releases.cancel({ id: held.release, ...as });
        }),
      ];
      const { observations, findings } = await probeOperations(site.t, ops);
      expect(observations.map(o => o.name)).toEqual(ops.map(op => op.name));
      expect(findings).toEqual([]);
    });
  }
);
