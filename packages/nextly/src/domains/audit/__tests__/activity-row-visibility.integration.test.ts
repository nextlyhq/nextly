/**
 * Which rows of the Activity log each reader is shown, on every configured
 * dialect.
 *
 * One fixture holds a row of every kind the log keeps, from both of its
 * tables: content rows (an entry, a Single, a read naming no document, an
 * entry since deleted, a collection since removed, a collection closed to
 * super-admin and one closed and then removed, a collection whose read rule
 * admits one entry and refuses another), settings rows, sign-ins, role
 * changes, API key changes, preview links, file downloads, a plugin's row,
 * and rows nothing here knows. Four readers, each holding "View activity
 * log", read it:
 *
 * - an owner (a super admin);
 * - an Admin (the preset);
 * - a custom role that reads one collection;
 * - an Editor (the preset) given the permission.
 *
 * Each is asserted to see EXACTLY their rows, so a check that let one row
 * through too many, or held one back, fails. Then: a row is refused by id
 * exactly when the list leaves it out; a reader whose access cannot be worked
 * out sees no row, the owner included; rows about something removed reach
 * the owner without the document; and a sign-in row's IP address and browser
 * reach the owner alone, left out of everything the Admin is given.
 *
 * @module domains/audit/__tests__/activity-row-visibility.integration.test
 */
process.env.NEXTLY_SECRET =
  process.env.NEXTLY_SECRET ??
  "test-secret-must-be-at-least-32-characters-long!!";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  grantTo,
  superAdminUser,
  userWhoMay,
} from "../../../__tests__/fixtures/permission-holders";
import { defineCollection, defineSingle, text } from "../../../config";
import { getDialectTables } from "../../../database/index";
import {
  createTestNextly,
  getConfiguredTestDialects,
  type TestDialect,
  type TestNextly,
} from "../../../plugins/test-nextly";
import { activityMetadataOf } from "../../../services/dashboard/activity-changes";
import { apiKeyScopeFrom } from "../../../auth/authenticated-scope";
import type { AuthContext } from "../../../auth/middleware";
import { noteStoredClosedMark } from "../../../auth/access/closed-to-super-admin";
import { getRBACService } from "../../../auth/entity-read-access";
import { POOL_WAIT_TIMEOUT_CODE } from "../../../database/pool-wait-code";
import { NextlyError } from "../../../errors/nextly-error";
import { getNextlyLogger } from "../../../observability/logger";
import { writeStoredClosedMark } from "../../meta/closed-to-super-admin-marks";
import {
  activityRowNarrowing,
  resolveActivityViewer,
  securityKindReadRule,
  visibleActivityRows,
  type ActivityLogRow,
  type ActivityViewer,
} from "../activity-log-access";
import { narrowingCondition } from "../activity-log-predicates";
import { parseActivityLogQuery } from "../activity-log-query";
import { SECURITY_KINDS } from "../security-kinds";
import {
  activityLogFilterChoices,
  listActivityLog,
} from "../activity-log-read";

import { presetHolder, readerOf, session } from "./activity-log-viewers";

/**
 * The content registry lookup, made to fail on demand: the scope a reader is
 * judged against then cannot be worked out.
 */
/**
 * The owner check made to fail on demand, once: the roles cannot be read for
 * the reader's own check, and every later read of them answers as before.
 */
const ownerCheck = vi.hoisted(() => ({ failNext: 0 }));

/** A reader whose grants cannot be read, on demand. */
const grantLookup = vi.hoisted(() => ({
  failsFor: undefined as string | undefined,
}));

/**
 * A reader's roles and grants read together (the actor every permission
 * check reads first), made unreadable on demand: their roles and grants can
 * each still be read on their own. `paused` lets a gate the case is not about
 * read them.
 */
const actorRead = vi.hoisted(() => ({ fails: false, paused: false }));

/** One person's roles made unreadable on demand, however they are read. */
const roleRead = vi.hoisted(() => ({
  failsFor: undefined as string | undefined,
}));

/**
 * Which lists' gates refuse without a lookup: none, all but the log's own, or
 * all but those any of several permissions opens (the API keys list).
 */
const listGates = vi.hoisted(() => ({
  refuse: false as false | "all" | "all-but-any-of",
}));

vi.mock("../../../services/lib/rbac-epoch", async importOriginal => {
  const actual =
    await importOriginal<typeof import("../../../services/lib/rbac-epoch")>();
  return {
    ...actual,
    refreshEpoch: (...args: Parameters<typeof actual.refreshEpoch>) =>
      actorRead.fails && !actorRead.paused
        ? Promise.reject(new Error("the roles and grants could not be read"))
        : actual.refreshEpoch(...args),
  };
});

vi.mock("../../../services/lib/role-assignments", async importOriginal => {
  const actual =
    await importOriginal<
      typeof import("../../../services/lib/role-assignments")
    >();
  return {
    ...actual,
    usersRoleAssignmentsInForce: (
      ...args: Parameters<typeof actual.usersRoleAssignmentsInForce>
    ) => {
      if (
        roleRead.failsFor !== undefined &&
        !actorRead.paused &&
        args[1].includes(roleRead.failsFor)
      ) {
        throw new Error("the roles could not be read");
      }
      return actual.usersRoleAssignmentsInForce(...args);
    },
  };
});

vi.mock("../../../auth/list-read-gates", async importOriginal => {
  const actual =
    await importOriginal<typeof import("../../../auth/list-read-gates")>();
  return {
    ...actual,
    // The log's own gate reads with lookups that answer, and every list's
    // refuses without one where asked, so only the check a case is about
    // cannot be answered. The log's gate is asked alone, before the rest.
    authorizeListRead: async (
      ...args: Parameters<typeof actual.authorizeListRead>
    ) => {
      const [, gate] = args;
      const logGate = "resource" in gate && gate.resource === "activity-log";
      if (!logGate) {
        const refused =
          listGates.refuse === "all" ||
          (listGates.refuse === "all-but-any-of" && !("anyOf" in gate));
        return refused
          ? {
              success: false as const,
              statusCode: 403,
              message: "refused",
              error: "refused",
              data: null,
            }
          : actual.authorizeListRead(...args);
      }
      actorRead.paused = true;
      try {
        return await actual.authorizeListRead(...args);
      } finally {
        actorRead.paused = false;
      }
    },
  };
});

/** How many times the entity reader was asked for verdicts, while counted. */
const verdictAsks = vi.hoisted(() => ({ count: 0 }));

vi.mock("../../../auth/entity-read-access", async importOriginal => {
  const actual =
    await importOriginal<typeof import("../../../auth/entity-read-access")>();
  return {
    ...actual,
    entityReadVerdicts: (
      ...args: Parameters<typeof actual.entityReadVerdicts>
    ) => {
      verdictAsks.count += 1;
      return actual.entityReadVerdicts(...args);
    },
  };
});

vi.mock("../../../services/lib/permissions", async importOriginal => {
  const actual =
    await importOriginal<typeof import("../../../services/lib/permissions")>();
  return {
    ...actual,
    isSuperAdminOrRefuse: (
      ...args: Parameters<typeof actual.isSuperAdminOrRefuse>
    ) =>
      ownerCheck.failNext > 0 && ownerCheck.failNext--
        ? Promise.reject(new Error("the roles could not be read"))
        : actual.isSuperAdminOrRefuse(...args),
    listEffectiveGrants: (
      ...args: Parameters<typeof actual.listEffectiveGrants>
    ) =>
      grantLookup.failsFor !== undefined && args[0] === grantLookup.failsFor
        ? Promise.reject(new Error("the grants could not be read"))
        : actual.listEffectiveGrants(...args),
  };
});

const scopeLookup = vi.hoisted(() => ({
  fails: undefined as undefined | "throws" | "degraded",
}));

vi.mock("../../../services/lib/document-visibility", async importOriginal => {
  const actual =
    await importOriginal<
      typeof import("../../../services/lib/document-visibility")
    >();
  return {
    ...actual,
    resolveDocumentVisibilityScope: async () => {
      if (scopeLookup.fails === "throws") {
        throw new Error("the content registry could not be read");
      }
      const scope = await actual.resolveDocumentVisibilityScope();
      return scopeLookup.fails === "degraded"
        ? { ...scope, degraded: true }
        : scope;
    },
  };
});

/**
 * One entity's read check, made to fail on demand: a settings area's check
 * then cannot be answered.
 */
/**
 * The fragile collection's and Single's read rules, made to wait out the
 * database's connection bound on demand: their rule then cannot run.
 */
const ruleFailure = vi.hoisted(() => ({ on: false }));

/** A read rule that answers yes, or cannot run while `ruleFailure` is on. */
const fragileRead = (): boolean => {
  if (ruleFailure.on) {
    throw Object.assign(new Error("waited for a database connection"), {
      code: POOL_WAIT_TIMEOUT_CODE,
    });
  }
  return true;
};

/** The existence probe made to fail on demand for one collection. */
const probe = vi.hoisted(() => ({ failsFor: undefined as string | undefined }));

vi.mock("../../../services/lib/readable-documents", async importOriginal => {
  const actual =
    await importOriginal<
      typeof import("../../../services/lib/readable-documents")
    >();
  return {
    ...actual,
    existingDocumentIds: (
      ...args: Parameters<typeof actual.existingDocumentIds>
    ) =>
      probe.failsFor !== undefined && args[0] === probe.failsFor
        ? Promise.reject(
            Object.assign(new Error("the probe could not read"), {
              code: "PROBE_FAILED",
            })
          )
        : actual.existingDocumentIds(...args),
  };
});

const areaCheck = vi.hoisted(() => ({
  failsFor: undefined as string | undefined,
}));

vi.mock("../../../auth/access/entity-read", async importOriginal => {
  const actual =
    await importOriginal<typeof import("../../../auth/access/entity-read")>();
  return {
    ...actual,
    readsEntity: (...args: Parameters<typeof actual.readsEntity>) => {
      if (areaCheck.failsFor !== undefined && args[0] === areaCheck.failsFor) {
        return Promise.reject(new Error("the permission lookup failed"));
      }
      return actual.readsEntity(...args);
    },
  };
});

/**
 * A settings area's permission lookup, made to fail on demand: the area is
 * asked for the permission it states, so this is how its check cannot be
 * answered.
 */
const permissionCheck = vi.hoisted(() => ({
  failsFor: undefined as string | undefined,
}));

vi.mock("../../../auth/access/route-gate-adapters", async importOriginal => {
  const actual =
    await importOriginal<
      typeof import("../../../auth/access/route-gate-adapters")
    >();
  return {
    ...actual,
    holdsPermissionAnswer: (
      ...args: Parameters<typeof actual.holdsPermissionAnswer>
    ) =>
      permissionCheck.failsFor !== undefined &&
      args[0] === permissionCheck.failsFor
        ? Promise.reject(new Error("the permission lookup failed"))
        : actual.holdsPermissionAnswer(...args),
  };
});

const POSTS = "av_posts";
const PAGES = "av_pages";
/** Closed to super-admin in code: health or pay records, say. */
const CLOSED = "av_closed";
const HOME = "av-home";
/** A Single whose read rule refuses everyone a super admin is not. */
const LOCKED = "av-locked";
/** A collection and a Single whose read rule can be made unable to run. */
const FRAGILE = "av_fragile";
const FRAGILE_SINGLE = "av-brittle";
/** A localized Single and collection whose read rules admit French only. */
const INTL = "av-intl";
const INTL_POSTS = "av_intl_posts";
/** Its read rule admits the entries titled "open", and no other. */
const RULES = "av_rules";
/** A collection since removed: no longer registered. */
const REMOVED = "av_removed";
/** Closed to super-admin from the admin, then removed. */
const CLOSED_GONE = "av_closed_gone";

/** The fields the closed collection's recorded change names. */
const CLOSED_FIELDS = ["title", "salary"];
/** A detail stored in metadata that a redacted row must not carry. */
const STORED_DETAIL = "Detail kept with the row";
/** The title of the closed collection's entry, as a writer may keep it. */
const CLOSED_TITLE = "Salary review for Sam";

let current: TestNextly | undefined;

afterEach(async () => {
  scopeLookup.fails = undefined;
  areaCheck.failsFor = undefined;
  permissionCheck.failsFor = undefined;
  probe.failsFor = undefined;
  ruleFailure.on = false;
  ownerCheck.failNext = 0;
  grantLookup.failsFor = undefined;
  actorRead.fails = false;
  actorRead.paused = false;
  roleRead.failsFor = undefined;
  listGates.refuse = false;
  vi.restoreAllMocks();
  await current?.destroy();
  current = undefined;
});

beforeEach(() => {
  scopeLookup.fails = undefined;
});

/** A row read back from either table, labelled by what the fixture made it. */
interface Fixture {
  t: TestNextly;
  rows: ActivityLogRow[];
  labelOf: (entry: ActivityLogRow) => string;
  owner: string;
  admin: string;
  custom: string;
  editor: string;
}

/** Every activity row the fixture writes: label, collection, kind, entry. */
type ActivitySpec = [
  label: string,
  collection: string,
  kind: "collection" | "single" | "settings" | null,
  entryId: string | undefined,
];

/** Every security row the fixture writes: label (its id), kind, metadata. */
type AuditSpec = [
  label: string,
  kind: string,
  metadata: Record<string, unknown> | null,
];

const SIGN_IN = {
  ipAddress: "203.0.113.7",
  userAgent: "Mozilla/5.0 (X11; Linux x86_64) Firefox/140.0",
};

interface Inserts {
  insert(table: unknown): { values(row: unknown): Promise<unknown> };
}

interface Selects {
  select(): {
    from(table: unknown): Promise<Array<Record<string, unknown>>>;
  };
}

/** The address a preview link's row may carry: never shown to a reader. */
const HOME_URL = "https://example.test/preview/av-home?token=redacted";

/** A preview link's row, as its writer records one for a Single. */
const singlePreviewOf = (single: string, linkId: string) => ({
  scope: "single",
  single,
  linkId,
  generation: 1,
  expiresAt: "2026-12-31T00:00:00.000Z",
});

/** A preview link's row, as its writer records one for a collection's entry. */
const previewOf = (collection: string, entryId: string, linkId: string) => ({
  scope: "collection",
  collection,
  entryId,
  linkId,
  generation: 1,
  expiresAt: "2026-12-31T00:00:00.000Z",
});

async function boot(dialect: TestDialect): Promise<Fixture> {
  const opened = { presets: ["admin", "editor"] as ("admin" | "editor")[] };
  const t = await createTestNextly({
    dialect,
    seedPublic: true,
    collections: [
      defineCollection({
        slug: POSTS,
        grants: opened,
        fields: [text({ name: "title" })],
      }),
      defineCollection({
        slug: PAGES,
        grants: opened,
        fields: [text({ name: "title" })],
      }),
      defineCollection({
        slug: CLOSED,
        closedToSuperAdmin: true,
        grants: opened,
        fields: [text({ name: "title" })],
      }),
      defineCollection({
        slug: FRAGILE,
        grants: opened,
        access: { read: fragileRead },
        fields: [text({ name: "title" })],
      }),
      defineCollection({
        slug: RULES,
        grants: opened,
        access: { read: () => ({ title: { equals: "open" } }) },
        fields: [text({ name: "title" })],
      }),
    ],
    singles: [
      defineSingle({ slug: HOME, fields: [text({ name: "headline" })] }),
      defineSingle({
        slug: LOCKED,
        access: { read: () => false },
        fields: [text({ name: "headline" })],
      }),
      defineSingle({
        slug: FRAGILE_SINGLE,
        access: { read: fragileRead },
        fields: [text({ name: "headline" })],
      }),
    ],
  });
  current = t;

  const owner = await superAdminUser(t, "av-owner");
  const admin = await presetHolder(t, "admin");
  // Reads posts, the ruled collection and the closed collection, whose
  // closing keeps out super-admin authority only: this role reads it whole.
  const custom = await userWhoMay(t, "av-custom", "read", [
    "activity-log",
    POSTS,
    CLOSED,
    RULES,
  ]);
  const editor = await presetHolder(t, "editor");
  await grantTo(t, editor, "read", ["activity-log"]);

  const create = async (collection: string, title = collection) =>
    String((await t.nextly.create({ collection, data: { title } })).item.id);
  const post = await create(POSTS);
  const page = await create(PAGES);
  const closed = await create(CLOSED, CLOSED_TITLE);
  const ruleOpen = await create(RULES, "open");
  const ruleHidden = await create(RULES, "hidden");
  const fragile = await create(FRAGILE);
  // The removed collection was closed from the admin; its mark stays.
  await t.adapter.transaction(async tx => {
    await writeStoredClosedMark(
      t.getService("metaService"),
      tx.getDrizzle(),
      CLOSED_GONE,
      true
    );
  });
  const saved = await t
    .getService("singleEntryService")
    .update(
      HOME,
      { headline: "Hello", _overwrite: true },
      { overrideAccess: true, actor: { type: "user", id: owner } }
    );
  expect(saved.success, JSON.stringify(saved)).toBe(true);
  const home = (saved.data as { id: string }).id;

  const tables = getDialectTables(t.adapter.dialect);
  const db = t.adapter.getDrizzle() as unknown as Inserts & Selects;
  // Only the fixture's own rows: the writes above record theirs too.
  await t.adapter.delete("activity_log", {
    and: [
      {
        column: "collection",
        op: "IN",
        value: [POSTS, PAGES, CLOSED, HOME, RULES, FRAGILE],
      },
    ],
  });

  const activity: ActivitySpec[] = [
    ["post", POSTS, "collection", post],
    ["page", PAGES, "collection", page],
    ["closed", CLOSED, "collection", closed],
    ["home", HOME, "single", home],
    // A read of the collection naming no document, as an agent's list read.
    ["posts-read", POSTS, null, undefined],
    ["providers", "email-providers", "settings", undefined],
    ["plugin-settings", "settings", "settings", "plugin:acme"],
    ["post-gone", POSTS, "collection", "av-deleted-post"],
    ["page-gone", PAGES, "collection", "av-deleted-page"],
    ["rule-open", RULES, "collection", ruleOpen],
    ["rule-hidden", RULES, "collection", ruleHidden],
    ["removed-collection", REMOVED, "collection", "x1"],
    ["closed-gone", CLOSED_GONE, "collection", "cg1"],
    ["unknown-namespace", "av_mystery", null, undefined],
    // From before rows stated their kind, under a settings area's name: it
    // may be a document of a collection of that name since removed.
    ["legacy-providers", "email-providers", null, "lp1"],
    // A Single's row under a slug a collection now holds.
    ["single-under-collection", POSTS, "single", post],
    // A collection's rows naming no document, under a slug a Single now
    // holds: one that says so, and one from before rows said.
    ["collection-row-under-single", HOME, "collection", undefined],
    ["legacy-row-under-single", HOME, null, undefined],
    // The fragile collection's rows.
    ["fragile-entry", FRAGILE, "collection", fragile],
    ["fragile-read", FRAGILE, "collection", undefined],
    // A system run's row, read with the site's settings, and a background
    // job's, read with the jobs list's own permission: neither namespace has
    // a `read-<name>` permission of its own.
    ["system-run", "system-runs", "settings", "run-1"],
    ["job-run", "background-jobs", "settings", "job-1"],
  ];
  const service = t.getService("activityLogService");
  for (const [label, collection, subjectKind, entryId] of activity) {
    await service.logActivity({
      actorType: "user",
      userId: owner,
      action: "update",
      collection,
      subjectKind,
      ...(entryId === undefined ? {} : { entryId }),
      entryTitle: label,
      ...(label === "closed"
        ? {
            metadata: {
              changedFields: CLOSED_FIELDS,
              title: CLOSED_TITLE,
              id: closed,
            },
          }
        : {}),
      ...(label === "post-gone" || label === "legacy-providers"
        ? { metadata: { changedFields: ["title"], title: STORED_DETAIL } }
        : {}),
    });
  }

  const audit: AuditSpec[] = [
    ["sign-in", "login-succeeded", null],
    ["user-deleted", "user-deleted", null],
    ["role-assigned", "role-assigned", { role: "editor" }],
    ["csrf", "csrf-failed", { reason: "missing-token" }],
    ["api-key-created", "api-key-created", { apiKeyId: "k1" }],
    ["api-key-updated", "api-key-updated", { apiKeyId: "k1" }],
    ["api-key-revoked", "api-key-revoked", { apiKeyId: "k1" }],
    ["preview-post", "preview-link-minted", previewOf(POSTS, post, "pl-post")],
    [
      "preview-page",
      "preview-link-revoked",
      {
        scope: "collection",
        collection: PAGES,
        entryId: page,
        linkId: "pl-page",
      },
    ],
    [
      "preview-closed",
      "preview-link-minted",
      previewOf(CLOSED, closed, "pl-closed"),
    ],
    // A Single's links: judged by the Single's own read rule.
    ["preview-home", "preview-link-minted", singlePreviewOf(HOME, "pl-home")],
    [
      "preview-home-revoked",
      "preview-link-revoked",
      { scope: "single", single: HOME, linkId: "pl-home-2", url: HOME_URL },
    ],
    [
      "preview-home-all-revoked",
      "preview-links-revoked",
      { scope: "single", single: HOME, revoked: 2 },
    ],
    ["preview-locked", "preview-link-minted", singlePreviewOf(LOCKED, "pl-l")],
    // A Single's link under a slug a collection holds now, and under one
    // that names nothing: nothing can judge them.
    [
      "preview-single-now-collection",
      "preview-link-minted",
      singlePreviewOf(POSTS, "pl-now-collection"),
    ],
    [
      "preview-single-gone",
      "preview-link-minted",
      singlePreviewOf("av-gone-single", "pl-gone-single"),
    ],
    ["preview-site-wide", "preview-links-revoked", { revoked: 3 }],
    [
      "download-post",
      "file.downloaded",
      { collection: POSTS, id: post, delivery: "stream" },
    ],
    [
      "download-closed",
      "file.downloaded",
      { collection: CLOSED, id: closed, delivery: "stream" },
    ],
    [
      "fragile-single-preview",
      "preview-link-minted",
      singlePreviewOf(FRAGILE_SINGLE, "pl-fragile"),
    ],
    [
      "closure",
      "collection-super-admin-access-changed",
      { collection: CLOSED, before: "open", after: "closed" },
    ],
    ["plugin", "acme.thing-done", { count: 1 }],
    ["unmapped", "agent-pass-created", null],
    // A download from an entry since deleted: its rule can no longer be asked.
    [
      "download-gone",
      "file.downloaded",
      { collection: POSTS, id: "av-deleted-post", delivery: "stream" },
    ],
    // Rows about the removed collections' entries.
    [
      "download-removed",
      "file.downloaded",
      {
        collection: REMOVED,
        id: "x1",
        filename: "payslip.pdf",
        delivery: "stream",
      },
    ],
    [
      "preview-removed",
      "preview-link-minted",
      previewOf(REMOVED, "x1", "pl-x1"),
    ],
    [
      "download-closed-gone",
      "file.downloaded",
      {
        collection: CLOSED_GONE,
        id: "cg1",
        filename: "salary.pdf",
        delivery: "redirect",
      },
    ],
  ];
  const encode = (metadata: Record<string, unknown> | null) =>
    metadata === null
      ? null
      : t.adapter.dialect === "sqlite"
        ? JSON.stringify(metadata)
        : metadata;
  for (const [label, kind, metadata] of audit) {
    await db.insert(tables.auditLog).values({
      id: `av-${label}`,
      kind,
      // A failed CSRF check is recorded with no actor, as its writer does.
      ...(kind === "csrf-failed" ? {} : { actorUserId: owner }),
      metadata: encode(metadata),
      createdAt: new Date(),
      ...(label === "sign-in" ? SIGN_IN : {}),
    });
  }
  // Exports of the log, one by each of four readers: a kind an owner and its
  // own actor read, whatever lists anyone else holds.
  const exports: [label: string, actor: string][] = [
    ["export-by-owner", owner],
    ["export-by-admin", admin],
    ["export-by-custom", custom],
    ["export-by-editor", editor],
  ];
  for (const [label, actor] of exports) {
    await db.insert(tables.auditLog).values({
      id: `av-${label}`,
      kind: "activity-log-exported",
      actorKind: "staff",
      actorUserId: actor,
      metadata: encode({ format: "csv", filters: { types: [] } }),
      createdAt: new Date(),
      ...SIGN_IN,
    });
  }

  const labels = new Map<string, string>();
  const rows: ActivityLogRow[] = [];
  for (const row of await db.select().from(tables.activityLog)) {
    // The fixture's own rows: setting the site up writes the site's own
    // rows too (a System row per place it writes from), which are not
    // what each reader is judged on here.
    if (row.userId !== owner) continue;
    labels.set(String(row.id), String(row.entryTitle));
    rows.push({ source: "activity", row });
  }
  for (const row of await db.select().from(tables.auditLog)) {
    const id = String(row.id);
    if (!id.startsWith("av-")) continue;
    labels.set(id, id.slice("av-".length));
    rows.push({ source: "audit", row });
  }
  expect(rows).toHaveLength(activity.length + audit.length + exports.length);

  return {
    t,
    rows,
    labelOf: entry => labels.get(String(entry.row.id)) ?? "?",
    owner,
    admin,
    custom,
    editor,
  };
}

/** The rows `viewer` is shown, from what {@link visibleActivityRows} returns. */
async function visibleRowsOf<T extends ActivityLogRow>(
  rows: readonly T[],
  viewer: ActivityViewer
): Promise<T[]> {
  return (await visibleActivityRows(rows, viewer)).rows;
}

const viewerOf = (userId: string): Promise<ActivityViewer> =>
  resolveActivityViewer(session(userId), readerOf(userId));

/** The labels of the rows `userId` is shown, sorted. */
async function seenBy(fixture: Fixture, userId: string): Promise<string[]> {
  const shown = await visibleRowsOf(fixture.rows, await viewerOf(userId));
  return shown.map(fixture.labelOf).sort();
}

/** What every content reader of the three collections and the Single sees. */
const CONTENT = [
  "post",
  "page",
  "closed",
  "home",
  "posts-read",
  "post-gone",
  "page-gone",
  "preview-post",
  "preview-page",
  "download-post",
  "download-closed",
  "preview-closed",
  "rule-open",
  "preview-home",
  "preview-home-revoked",
  "preview-home-all-revoked",
  "fragile-entry",
  "fragile-read",
  "fragile-single-preview",
];
/** The rows about the collection closed to super-admin's entries. */
const CLOSED_ROWS = ["closed", "download-closed", "preview-closed"];
/** The API key changes. */
const API_KEY_ROWS = ["api-key-created", "api-key-updated", "api-key-revoked"];
/** The exports of the log, by the owner, the custom reader and the Editor. */
const EXPORT_ROWS = [
  "export-by-owner",
  "export-by-admin",
  "export-by-custom",
  "export-by-editor",
];
/** Rows nothing can judge any more, shown to an owner without the document. */
const UNJUDGEABLE = [
  "collection-row-under-single",
  "legacy-row-under-single",
  "legacy-providers",
  "single-under-collection",
  "preview-single-now-collection",
  "preview-single-gone",
  "download-gone",
  "removed-collection",
  "closed-gone",
  "unknown-namespace",
  "download-removed",
  "preview-removed",
  "download-closed-gone",
];

describe.each(getConfiguredTestDialects())(
  "which Activity log rows each reader sees (%s)",
  dialect => {
    it("shows four readers exactly their rows from one fixture of every kind", async () => {
      const f = await boot(dialect);

      const owner = [
        // The closed collection's rows included, without the entry: the
        // next case says what is left of them.
        ...CONTENT,
        // A super admin is not held to a collection's or a Single's read rule.
        "rule-hidden",
        "preview-locked",
        // Settings, people, roles, keys, a plugin's row, the system's runs.
        "providers",
        "plugin-settings",
        "system-run",
        "job-run",
        "sign-in",
        "user-deleted",
        "role-assigned",
        "closure",
        "plugin",
        ...API_KEY_ROWS,
        ...EXPORT_ROWS,
        // Nothing here can judge these, so they are an owner's alone.
        ...UNJUDGEABLE,
        "csrf",
        "preview-site-wide",
        "unmapped",
      ].sort();
      const admin = [
        ...CONTENT,
        "providers",
        "plugin-settings",
        // Read with `read-settings` and `manage-background-jobs`, which the
        // Admin preset holds.
        "system-run",
        "job-run",
        "sign-in",
        "user-deleted",
        "role-assigned",
        "closure",
        "plugin",
        ...API_KEY_ROWS,
        // Its own export alone, though it reads people: an export's filters
        // may name what an admin may not read, so only an owner and the
        // exporter read one.
        "export-by-admin",
      ].sort();
      const custom = [
        "post",
        "posts-read",
        "post-gone",
        "preview-post",
        "download-post",
        "rule-open",
        ...CLOSED_ROWS,
        // Its own export alone: it may not read people.
        "export-by-custom",
      ].sort();
      // Its own export alone, the same.
      const editor = [...CONTENT, "export-by-editor"].sort();

      expect(await seenBy(f, f.owner)).toEqual(owner);
      expect(await seenBy(f, f.admin)).toEqual(admin);
      expect(await seenBy(f, f.custom)).toEqual(custom);
      expect(await seenBy(f, f.editor)).toEqual(editor);
    });

    it("shows an owner a closed collection's rows without the entry, and a reader of it the whole row", async () => {
      const f = await boot(dialect);
      const closedRows = (shown: ActivityLogRow[]) =>
        Object.fromEntries(
          shown
            .filter(entry => CLOSED_ROWS.includes(f.labelOf(entry)))
            .map(entry => [f.labelOf(entry), entry.row])
        );
      const asOwner = closedRows(
        await visibleRowsOf(f.rows, await viewerOf(f.owner))
      );
      const asReader = closedRows(
        await visibleRowsOf(f.rows, await viewerOf(f.custom))
      );
      const stored = closedRows(f.rows);

      // The owner: the collection, the actor, the action and the changed
      // field names; no title, no entry id, and the reason.
      expect(asOwner.closed).toMatchObject({
        collection: CLOSED,
        userId: f.owner,
        action: "update",
        entryTitle: null,
        entryId: null,
        closedToOwners: true,
      });
      // Of the metadata, the changed field names alone: the title and the id
      // the writer kept beside them are gone.
      expect(JSON.parse(String(asOwner.closed?.metadata))).toEqual({
        changedFields: CLOSED_FIELDS,
      });
      expect(JSON.stringify(asOwner.closed)).not.toContain(CLOSED_TITLE);
      expect(JSON.stringify(asOwner.closed)).not.toContain(
        String(stored.closed?.entryId)
      );
      expect(String(stored.closed?.metadata)).toContain(CLOSED_TITLE);
      const preview = activityMetadataOf(asOwner["preview-closed"]?.metadata);
      expect(asOwner["preview-closed"]).toMatchObject({ closedToOwners: true });
      expect(preview).toMatchObject({ collection: CLOSED, generation: 1 });
      expect(preview).not.toHaveProperty("linkId");
      expect(preview).not.toHaveProperty("entryId");
      expect(
        activityMetadataOf(stored["preview-closed"]?.metadata)
      ).toHaveProperty("linkId", "pl-closed");
      const download = asOwner["download-closed"];
      expect(download).toMatchObject({
        kind: "file.downloaded",
        closedToOwners: true,
      });
      const downloadMetadata = activityMetadataOf(download?.metadata);
      expect(downloadMetadata).toMatchObject({ collection: CLOSED });
      expect(downloadMetadata).not.toHaveProperty("id");

      // A role that reads the collection: the rows as stored, no mark, less
      // the IP address and browser columns only an owner is given.
      const withoutIp = (row: Record<string, unknown> | undefined) => {
        const kept = { ...row };
        delete kept.ipAddress;
        delete kept.userAgent;
        return kept;
      };
      expect(asReader.closed).toEqual(stored.closed);
      expect(asReader["download-closed"]).toEqual(
        withoutIp(stored["download-closed"])
      );
      expect(asReader["preview-closed"]).toEqual(
        withoutIp(stored["preview-closed"])
      );
      expect(asReader.closed).not.toHaveProperty("closedToOwners");
    });

    it("names a closed collection's publish to its owner as a publish, without the entry", async () => {
      const f = await boot(dialect);
      const closedEntry = f.rows.find(entry => f.labelOf(entry) === "closed");
      const entryId = String(closedEntry?.row.entryId);
      // A publish of the closed collection's entry, marked as every publish
      // is: the publish mark, and the status among the changed fields.
      await f.t.getService("activityLogService").logActivity({
        actorType: "user",
        userId: f.owner,
        action: "update",
        collection: CLOSED,
        subjectKind: "collection",
        entryId,
        entryTitle: CLOSED_TITLE,
        metadata: { published: true, changedFields: ["status"] },
      });
      const query = parseActivityLogQuery(
        new URLSearchParams({ action: "published" }),
        { aiOff: false, pluginFilters: [] }
      );
      const read = await listActivityLog(
        f.t.adapter,
        { auth: session(f.owner), caller: readerOf(f.owner) },
        query
      );
      // The owner is shown it redacted, and told it was a publish, not an
      // unpublish its remaining field names would say.
      expect(read.items).toHaveLength(1);
      expect(read.items[0]).toMatchObject({
        what: { action: "update", event: "published" },
      });
      expect(JSON.stringify(read.items[0])).not.toContain(entryId);
      expect(JSON.stringify(read.items[0])).not.toContain(CLOSED_TITLE);
    });

    it("finds a closed collection's rows by their entry only for a reader shown the entry", async () => {
      const f = await boot(dialect);
      const closedEntry = f.rows.find(entry => f.labelOf(entry) === "closed");
      const entryId = String(closedEntry?.row.entryId);
      const byEntry = (id: string) =>
        parseActivityLogQuery(
          new URLSearchParams({ target: `entry:${CLOSED}:${id}` }),
          { aiOff: false, pluginFilters: [] }
        );
      const readAs = (userId: string, id: string) =>
        listActivityLog(
          f.t.adapter,
          { auth: session(userId), caller: readerOf(userId) },
          byEntry(id)
        );
      // A reader of the closed collection finds its row by the entry.
      const reader = await readAs(f.custom, entryId);
      expect(reader.items.map(item => item.id)).toContain(
        `activity:${String(closedEntry?.row.id)}`
      );
      // The owner is shown that row without the entry, so it is not found by
      // the entry: the answer is the one an entry no row names gets.
      const owner = await readAs(f.owner, entryId);
      const none = await readAs(f.owner, "av-no-such-entry");
      expect(owner.items).toEqual([]);
      expect({ hasNext: owner.hasNext, incomplete: owner.incomplete }).toEqual({
        hasNext: none.hasNext,
        incomplete: none.incomplete,
      });
    });

    it("shows an owner rows about a removed collection or a deleted entry without the document", async () => {
      // A collection plainly removed, one closed and then removed, and a
      // deleted entry's download: nothing can judge them any more.
      const f = await boot(dialect);
      const shown = await visibleRowsOf(f.rows, await viewerOf(f.owner));
      const byLabel = Object.fromEntries(
        shown.map(entry => [f.labelOf(entry), entry.row])
      );
      for (const label of ["removed-collection", "closed-gone"]) {
        expect(byLabel[label], label).toMatchObject({
          entryId: null,
          entryTitle: null,
          metadata: null,
        });
      }
      expect(byLabel["removed-collection"]).toMatchObject({
        collection: REMOVED,
      });
      expect(byLabel["closed-gone"]).toMatchObject({ collection: CLOSED_GONE });
      expect(byLabel["unknown-namespace"]).toMatchObject({ entryTitle: null });
      const documentKeys = ["id", "entryId", "filename", "linkId", "title"];
      for (const label of [
        "download-removed",
        "preview-removed",
        "download-closed-gone",
        "download-gone",
      ]) {
        const metadata = activityMetadataOf(byLabel[label]?.metadata);
        expect(metadata, label).not.toBeNull();
        for (const key of documentKeys) {
          expect(metadata, `${label} ${key}`).not.toHaveProperty(key);
        }
        expect(metadata, label).toHaveProperty("collection");
      }
      // The control: what was stored did name each document.
      const stored = Object.fromEntries(
        f.rows.map(entry => [f.labelOf(entry), entry.row])
      );
      expect(stored["removed-collection"]?.entryTitle).toBe(
        "removed-collection"
      );
      expect(
        activityMetadataOf(stored["download-removed"]?.metadata)
      ).toMatchObject({ id: "x1", filename: "payslip.pdf" });
      expect(
        activityMetadataOf(stored["preview-removed"]?.metadata)
      ).toMatchObject({ linkId: "pl-x1" });
    });

    it("shows rows that might name a removed or replaced document to owners only, without it", async () => {
      // A legacy row under a settings area's name may be a removed
      // collection's document; a Single's row under a slug a collection now
      // holds names a document no read check can be asked about; so does a
      // Single's preview link under such a slug, or under one naming nothing.
      const f = await boot(dialect);
      const stored = Object.fromEntries(
        f.rows.map(entry => [f.labelOf(entry), entry.row])
      );
      expect(String(stored["legacy-providers"]?.metadata)).toContain(
        STORED_DETAIL
      );
      expect(
        activityMetadataOf(stored["preview-single-gone"]?.metadata)
      ).toHaveProperty("linkId", "pl-gone-single");

      const owner = Object.fromEntries(
        (await visibleRowsOf(f.rows, await viewerOf(f.owner))).map(entry => [
          f.labelOf(entry),
          entry.row,
        ])
      );
      for (const label of ["legacy-providers", "single-under-collection"]) {
        expect(owner[label], label).toMatchObject({
          entryId: null,
          entryTitle: null,
          metadata: null,
        });
      }
      for (const label of [
        "preview-single-now-collection",
        "preview-single-gone",
      ]) {
        const preview = activityMetadataOf(owner[label]?.metadata);
        expect(preview, label).toHaveProperty("single");
        expect(preview, label).not.toHaveProperty("linkId");
      }

      // A reader of the settings area and of the Single is shown none of them.
      for (const reader of [f.admin, f.editor]) {
        const seen = await seenBy(f, reader);
        for (const label of [
          "legacy-providers",
          "single-under-collection",
          "preview-single-now-collection",
          "preview-single-gone",
        ]) {
          expect(seen).not.toContain(label);
        }
        // The control: the same reader sees the Single's own row.
        expect(seen).toContain("home");
      }
    });

    it("judges a Single's preview-link rows by the Single's read rule, without the link", async () => {
      const f = await boot(dialect);
      const singleRows = [
        "preview-home",
        "preview-home-revoked",
        "preview-home-all-revoked",
      ];
      const stored = Object.fromEntries(
        f.rows.map(entry => [f.labelOf(entry), entry.row])
      );
      // The control: what was stored held the link and its address.
      expect(
        activityMetadataOf(stored["preview-home"]?.metadata)
      ).toHaveProperty("linkId", "pl-home");
      expect(
        activityMetadataOf(stored["preview-home-revoked"]?.metadata)
      ).toMatchObject({ linkId: "pl-home-2", url: HOME_URL });

      // Readers of the Single: each row, without the link or its address.
      for (const reader of [f.admin, f.editor]) {
        const shown = Object.fromEntries(
          (await visibleRowsOf(f.rows, await viewerOf(reader))).map(entry => [
            f.labelOf(entry),
            entry.row,
          ])
        );
        for (const label of singleRows) {
          expect(shown[label], label).toBeDefined();
          const metadata = activityMetadataOf(shown[label]?.metadata);
          expect(metadata, label).toMatchObject({
            scope: "single",
            single: HOME,
          });
          expect(metadata, label).not.toHaveProperty("linkId");
          expect(metadata, label).not.toHaveProperty("url");
          expect(shown[label], label).toMatchObject({
            kind: stored[label]?.kind,
            actorUserId: stored[label]?.actorUserId,
          });
        }
        expect(
          activityMetadataOf(shown["preview-home"]?.metadata)
        ).toMatchObject({ generation: 1 });
        // The Single its read rule refuses them: not shown.
        expect(shown["preview-locked"]).toBeUndefined();
      }
      // A person who reads no Single sees none of them.
      const custom = await seenBy(f, f.custom);
      for (const label of [...singleRows, "preview-locked"]) {
        expect(custom).not.toContain(label);
      }
      // The owner: every row whole, the link included.
      const owner = Object.fromEntries(
        (await visibleRowsOf(f.rows, await viewerOf(f.owner))).map(entry => [
          f.labelOf(entry),
          entry.row,
        ])
      );
      expect(
        activityMetadataOf(owner["preview-home"]?.metadata)
      ).toHaveProperty("linkId", "pl-home");
      expect(
        activityMetadataOf(owner["preview-home-revoked"]?.metadata)
      ).toMatchObject({ linkId: "pl-home-2", url: HOME_URL });
      expect(
        activityMetadataOf(owner["preview-locked"]?.metadata)
      ).toHaveProperty("linkId", "pl-l");
    });

    it("keeps a collection's rows naming no document from the readers of a Single that took its slug", async () => {
      const f = await boot(dialect);
      for (const reader of [f.admin, f.editor]) {
        const seen = await seenBy(f, reader);
        expect(seen).not.toContain("collection-row-under-single");
        expect(seen).not.toContain("legacy-row-under-single");
        // The control: the Single's own row.
        expect(seen).toContain("home");
      }
      const owner = Object.fromEntries(
        (await visibleRowsOf(f.rows, await viewerOf(f.owner))).map(entry => [
          f.labelOf(entry),
          entry.row,
        ])
      );
      for (const label of [
        "collection-row-under-single",
        "legacy-row-under-single",
      ]) {
        expect(owner[label], label).toMatchObject({
          entryTitle: null,
          metadata: null,
        });
      }
    });

    it("refuses a Single's preview-link row when the rules judge its slug as another kind", async () => {
      const f = await boot(dialect);
      // The control: the Single's reader sees it.
      expect(await seenBy(f, f.admin)).toContain("preview-home");
      // The rules now hold a collection under the Single's slug.
      const rbac = getRBACService();
      if (!rbac) throw new Error("no access-control service");
      const registered = rbac.getRegisteredTarget.bind(rbac);
      vi.spyOn(rbac, "getRegisteredTarget").mockImplementation(slug =>
        slug === HOME
          ? { kind: "collection", slug, access: { read: () => true } }
          : registered(slug)
      );
      expect(await seenBy(f, f.admin)).not.toContain("preview-home");
      const owner = Object.fromEntries(
        (await visibleRowsOf(f.rows, await viewerOf(f.owner))).map(entry => [
          f.labelOf(entry),
          entry.row,
        ])
      );
      const preview = activityMetadataOf(owner["preview-home"]?.metadata);
      expect(preview).toMatchObject({ single: HOME });
      expect(preview).not.toHaveProperty("linkId");
    });

    it("applies no collection's closure mark to a Single's rows", async () => {
      const f = await boot(dialect);
      // A collection closed to super-admin was removed; a Single took its
      // slug, and the stored mark outlived it.
      await f.t.adapter.transaction(async tx => {
        await writeStoredClosedMark(
          f.t.getService("metaService"),
          tx.getDrizzle(),
          HOME,
          true
        );
      });
      noteStoredClosedMark(HOME, true);
      try {
        const shown = await visibleRowsOf(f.rows, await viewerOf(f.owner));
        const byLabel = new Map(
          shown.map(entry => [f.labelOf(entry), entry.row])
        );
        // No row of the Single takes the mark or loses its link to it: the
        // shared read check applies a mark to a collection alone, so the
        // owner reads the Single, and its preview-link rows, whole.
        for (const [label, row] of byLabel) {
          if (label !== "home" && !label.startsWith("preview-home")) continue;
          expect(row, label).not.toHaveProperty("closedToOwners");
        }
        for (const label of [
          "preview-home",
          "preview-home-revoked",
          "preview-home-all-revoked",
        ]) {
          expect(byLabel.has(label), label).toBe(true);
        }
        expect(
          activityMetadataOf(byLabel.get("preview-home")?.metadata)
        ).toHaveProperty("linkId", "pl-home");
        // The control: the closed collection's own rows keep their mark.
        expect(byLabel.get("closed")).toHaveProperty("closedToOwners", true);
      } finally {
        noteStoredClosedMark(HOME, false);
      }
    });

    it("leaves out only the rows of a collection or Single whose read rule cannot run", async () => {
      const f = await boot(dialect);
      const fragileRows = [
        "fragile-entry",
        "fragile-read",
        "fragile-single-preview",
      ];
      // The control: with the rules answering, the Admin sees them, and the
      // answer is whole.
      const before = await visibleActivityRows(f.rows, await viewerOf(f.admin));
      const beforeLabels = before.rows.map(f.labelOf).sort();
      for (const label of fragileRows) expect(beforeLabels).toContain(label);
      expect(before.incomplete).toBe(false);

      ruleFailure.on = true;
      const warn = vi.spyOn(getNextlyLogger(), "warn");
      const after = await visibleActivityRows(f.rows, await viewerOf(f.admin));
      const admin = after.rows.map(f.labelOf).sort();
      for (const label of fragileRows) expect(admin).not.toContain(label);
      expect(admin).toEqual(
        beforeLabels.filter(label => !fragileRows.includes(label))
      );
      // The answer says rows were withheld, and one warning names whose.
      expect(after.incomplete).toBe(true);
      const warnings = warn.mock.calls
        .map(([payload]) => payload as Record<string, unknown>)
        .filter(payload => "withheld" in payload);
      expect(warnings).toHaveLength(1);
      // Exactly these keys: whose rows and why, never a row's content.
      expect(Object.keys(warnings[0] ?? {}).sort()).toEqual([
        "msg",
        "withheld",
      ]);
      expect(warnings[0]?.withheld).toEqual(
        [
          { slug: FRAGILE, code: "RULE_COULD_NOT_RUN" },
          { slug: FRAGILE_SINGLE, code: "RULE_COULD_NOT_RUN" },
        ].sort((a, b) => a.slug.localeCompare(b.slug))
      );
      // An owner is not held to read rules, so theirs never run: the owner's
      // view is whole, and does not fail either.
      const owner = await visibleActivityRows(f.rows, await viewerOf(f.owner));
      const ownerLabels = owner.rows.map(f.labelOf);
      for (const label of [...fragileRows, "post", "home"]) {
        expect(ownerLabels).toContain(label);
      }
      expect(owner.incomplete).toBe(false);
    });

    it("shows an agent's call without its document when the read rule cannot run, and says so apart from rows left out", async () => {
      const f = await boot(dialect);
      const entry = f.rows.find(row => f.labelOf(row) === "fragile-entry");
      const member = {
        scopeKind: "collection",
        scopeSlug: FRAGILE,
        entryId: String(entry?.row.entryId),
      };
      const call: ActivityLogRow = {
        source: "activity",
        row: {
          id: "a-call",
          actorType: "user",
          userId: f.owner,
          agentName: "Menu assistant",
          action: "read",
          collection: "operation-runs",
          subjectKind: "settings",
          entryId: "get_review_state",
          entryTitle: "get_review_state",
          metadata: { tool: "get_review_state", outcome: "done", member },
        },
      };
      const memberShown = async (userId: string) => {
        const { rows, incomplete } = await visibleActivityRows(
          [call],
          await viewerOf(userId)
        );
        expect(rows).toHaveLength(1);
        const facts = activityMetadataOf(rows[0]?.row.metadata);
        expect(facts).toMatchObject({ tool: "get_review_state" });
        return { member: facts?.member, incomplete };
      };
      expect(await memberShown(f.admin)).toEqual({ member, incomplete: false });

      ruleFailure.on = true;
      const warn = vi.spyOn(getNextlyLogger(), "warn");
      expect(await memberShown(f.admin)).toEqual({
        member: undefined,
        incomplete: true,
      });
      const said = warn.mock.calls.map(
        ([payload]) => payload as Record<string, unknown>
      );
      expect(said.filter(payload => "withheld" in payload)).toEqual([]);
      expect(said.filter(payload => "unnamed" in payload)).toEqual([
        {
          msg: expect.stringContaining("without the document"),
          unnamed: [{ slug: FRAGILE, code: "RULE_COULD_NOT_RUN" }],
        },
      ]);
      // An owner isn't held to the rule, so it never runs for them.
      expect(await memberShown(f.owner)).toEqual({ member, incomplete: false });
    });

    it("leaves out a collection's document rows when its document query fails", async () => {
      const f = await boot(dialect);
      const documentRows = [
        "post",
        "post-gone",
        "preview-post",
        "download-post",
      ];
      const before = await seenBy(f, f.admin);
      for (const label of documentRows) expect(before).toContain(label);

      // The collection's documents can no longer be read: its table is gone
      // from under it, while its read check, which reads no table, answers.
      const record = await f.t
        .getService("collectionRegistryService")
        .getCollectionBySlug(POSTS);
      const table = String(record?.tableName);
      const q = (name: string) =>
        f.t.adapter.dialect === "mysql" ? `\`${name}\`` : `"${name}"`;
      const moved = `${table}_away`;
      await f.t.adapter.executeQuery(
        `ALTER TABLE ${q(table)} RENAME TO ${q(moved)}`
      );
      try {
        const warn = vi.spyOn(getNextlyLogger(), "warn");
        const viewer = await viewerOf(f.admin);
        const after = await visibleActivityRows(f.rows, viewer);
        const labels = after.rows.map(f.labelOf).sort();
        for (const label of documentRows) {
          expect(labels).not.toContain(label);
        }
        // The rest is returned, the collection's row naming no document too.
        expect(labels).toEqual(
          before.filter(label => !documentRows.includes(label))
        );
        expect(labels).toContain("posts-read");
        expect(after.incomplete).toBe(true);
        // The warning names the collection and the failed query's code.
        const withheld = warn.mock.calls
          .map(([payload]) => payload as Record<string, unknown>)
          .flatMap(payload =>
            Array.isArray(payload.withheld)
              ? (payload.withheld as { slug: string; code: string }[])
              : []
          );
        expect(withheld.map(entry => entry.slug)).toEqual([POSTS]);
        expect(withheld[0]?.code).toBeTruthy();
        expect(withheld[0]?.code).not.toBe("RULE_COULD_NOT_RUN");
      } finally {
        await f.t.adapter.executeQuery(
          `ALTER TABLE ${q(moved)} RENAME TO ${q(table)}`
        );
      }
    });

    it("keeps a deleted entry's history for the reader of the language it was written in", async () => {
      current = await createTestNextly({
        dialect,
        seedPublic: true,
        localization: { locales: ["en", "fr"], defaultLocale: "en" },
        collections: [
          defineCollection({
            slug: INTL_POSTS,
            localized: true,
            grants: { presets: ["admin"] },
            access: {
              read: ({ locale }: { locale?: string }) => locale === "fr",
            },
            fields: [text({ name: "title", localized: true })],
          }),
        ],
      });
      const t = current;
      const owner = await superAdminUser(t, "av-history-owner");
      const admin = await presetHolder(t, "admin");
      const service = t.getService("activityLogService");
      // Two entries since deleted, one edited in each language.
      for (const locale of ["fr", "en"]) {
        await service.logActivity({
          actorType: "user",
          userId: owner,
          action: "delete",
          collection: INTL_POSTS,
          subjectKind: "collection",
          entryId: `av-deleted-${locale}`,
          locale,
          entryTitle: `deleted-${locale}`,
          metadata: { title: STORED_DETAIL },
        });
      }
      const tables = getDialectTables(t.adapter.dialect);
      const db = t.adapter.getDrizzle() as unknown as Selects;
      const rows: ActivityLogRow[] = (
        await db.select().from(tables.activityLog)
      )
        .filter(row => String(row.entryTitle).startsWith("deleted-"))
        .map(row => ({ source: "activity" as const, row }));
      expect(rows).toHaveLength(2);
      const localeOf = (entry: ActivityLogRow) =>
        rows.find(r => r.row.id === entry.row.id)?.row.locale;

      // The reader of French keeps the French entry's history, redacted.
      const shown = await visibleRowsOf(rows, await viewerOf(admin));
      expect(shown.map(localeOf)).toEqual(["fr"]);
      expect(shown[0]?.row).toMatchObject({
        collection: INTL_POSTS,
        entryId: null,
        entryTitle: null,
        metadata: null,
      });
    });

    it("judges no document row in a language the site no longer has, but owners see it without the document", async () => {
      current = await createTestNextly({
        dialect,
        seedPublic: true,
        localization: { locales: ["en", "fr"], defaultLocale: "en" },
        collections: [
          defineCollection({
            slug: INTL_POSTS,
            localized: true,
            grants: { presets: ["admin"] },
            fields: [text({ name: "title", localized: true })],
          }),
        ],
      });
      const t = current;
      const owner = await superAdminUser(t, "av-retired-owner");
      const admin = await presetHolder(t, "admin");
      const entry = String(
        (
          await t.nextly.create({
            collection: INTL_POSTS,
            data: { title: "kept" },
          })
        ).item.id
      );
      const service = t.getService("activityLogService");
      const tables = getDialectTables(t.adapter.dialect);
      const db = t.adapter.getDrizzle() as unknown as Inserts & Selects;
      await t.adapter.delete("activity_log", {
        and: [{ column: "collection", op: "=", value: INTL_POSTS }],
      });
      // `en` is the control; `de` is a language the site no longer has.
      for (const locale of ["en", "de"]) {
        await service.logActivity({
          actorType: "user",
          userId: owner,
          action: "update",
          collection: INTL_POSTS,
          subjectKind: "collection",
          entryId: entry,
          locale,
          entryTitle: `doc-${locale}`,
        });
        const metadata = {
          collection: INTL_POSTS,
          id: entry,
          locale,
          delivery: "stream",
        };
        await db.insert(tables.auditLog).values({
          id: `av-retired-${locale}`,
          kind: "file.downloaded",
          actorUserId: owner,
          metadata:
            t.adapter.dialect === "sqlite"
              ? JSON.stringify(metadata)
              : metadata,
          createdAt: new Date(),
        });
      }
      const rows: ActivityLogRow[] = [
        ...(await db.select().from(tables.activityLog))
          .filter(row => String(row.entryTitle).startsWith("doc-"))
          .map(row => ({ source: "activity" as const, row })),
        ...(await db.select().from(tables.auditLog))
          .filter(row => String(row.id).startsWith("av-retired-"))
          .map(row => ({ source: "audit" as const, row })),
      ];
      expect(rows).toHaveLength(4);
      const labelOf = (entry: ActivityLogRow) =>
        entry.source === "audit"
          ? String(entry.row.id)
          : String(rows.find(r => r.row.id === entry.row.id)?.row.entryTitle);

      // The reader is shown the `en` rows, whole.
      const shown = await visibleRowsOf(rows, await viewerOf(admin));
      expect(shown.map(labelOf).sort()).toEqual(["av-retired-en", "doc-en"]);
      // The owner keeps the `de` rows, without the document.
      const ownerRows = new Map(
        (await visibleRowsOf(rows, await viewerOf(owner))).map(entry => [
          labelOf(entry),
          entry.row,
        ])
      );
      expect([...ownerRows.keys()].sort()).toEqual([
        "av-retired-de",
        "av-retired-en",
        "doc-de",
        "doc-en",
      ]);
      expect(ownerRows.get("doc-de")).toMatchObject({
        entryId: null,
        entryTitle: null,
      });
      expect(
        activityMetadataOf(ownerRows.get("av-retired-de")?.metadata)
      ).not.toHaveProperty("id");
      // The control: the owner's `en` rows are whole.
      expect(ownerRows.get("doc-en")).toMatchObject({ entryId: entry });
    });

    it("says the answer is incomplete when a collection's read check fails without a rule", async () => {
      const f = await boot(dialect);
      const before = await visibleActivityRows(f.rows, await viewerOf(f.admin));
      expect(before.rows.map(f.labelOf)).toContain("posts-read");
      expect(before.incomplete).toBe(false);

      areaCheck.failsFor = POSTS;
      const warn = vi.spyOn(getNextlyLogger(), "warn");
      const after = await visibleActivityRows(f.rows, await viewerOf(f.admin));
      // Still a refusal: never shown, and the answer says it is partial.
      expect(after.rows.map(f.labelOf)).not.toContain("posts-read");
      expect(after.incomplete).toBe(true);
      const withheld = warn.mock.calls.flatMap(([payload]) =>
        Array.isArray((payload as { withheld?: unknown }).withheld)
          ? (payload as { withheld: { slug: string; code: string }[] }).withheld
          : []
      );
      expect(withheld).toContainEqual({ slug: POSTS, code: "Error" });
    });

    it("says the answer is incomplete when a deleted entry's existence probe fails", async () => {
      const f = await boot(dialect);
      // The controls: the reader keeps the deleted entry's history, and the
      // owner keeps a deleted entry's download, both redacted.
      const reader = await visibleActivityRows(
        f.rows,
        await viewerOf(f.custom)
      );
      expect(reader.rows.map(f.labelOf)).toContain("post-gone");
      // The owner's security rows alone, so the probe of a deleted entry's
      // download is the only probe the owner's answer asks.
      const securityRows = f.rows.filter(entry => entry.source === "audit");
      const owner = await visibleActivityRows(
        securityRows,
        await viewerOf(f.owner)
      );
      expect(owner.rows.map(f.labelOf)).toContain("download-gone");
      expect(owner.incomplete).toBe(false);

      probe.failsFor = POSTS;
      const warn = vi.spyOn(getNextlyLogger(), "warn");
      const withheld = () =>
        warn.mock.calls.flatMap(([payload]) =>
          Array.isArray((payload as { withheld?: unknown }).withheld)
            ? (payload as { withheld: { slug: string; code: string }[] })
                .withheld
            : []
        );
      const readerAfter = await visibleActivityRows(
        f.rows,
        await viewerOf(f.custom)
      );
      expect(readerAfter.rows.map(f.labelOf)).not.toContain("post-gone");
      expect(readerAfter.incomplete).toBe(true);
      expect(withheld()).toContainEqual({ slug: POSTS, code: "PROBE_FAILED" });
      warn.mockClear();
      const ownerAfter = await visibleActivityRows(
        securityRows,
        await viewerOf(f.owner)
      );
      expect(ownerAfter.rows.map(f.labelOf)).not.toContain("download-gone");
      expect(ownerAfter.incomplete).toBe(true);
      expect(withheld()).toContainEqual({ slug: POSTS, code: "PROBE_FAILED" });
    });

    it("judges no row in a language the site no longer has, but owners see it without the document", async () => {
      // Rules admit the default language. Rows recorded in a language the
      // site does not configure must not be read as the default's.
      current = await createTestNextly({
        dialect,
        seedPublic: true,
        localization: { locales: ["en", "fr"], defaultLocale: "en" },
        collections: [
          defineCollection({
            slug: INTL_POSTS,
            localized: true,
            grants: { presets: ["admin"] },
            access: {
              read: ({ locale }: { locale?: string }) => locale === "en",
            },
            fields: [text({ name: "title", localized: true })],
          }),
        ],
        singles: [
          defineSingle({
            slug: INTL,
            localized: true,
            access: {
              read: ({ locale }: { locale?: string }) => locale === "en",
            },
            fields: [text({ name: "headline", localized: true })],
          }),
        ],
      });
      const t = current;
      const owner = await superAdminUser(t, "av-gone-language-owner");
      const admin = await presetHolder(t, "admin");
      const tables = getDialectTables(t.adapter.dialect);
      const db = t.adapter.getDrizzle() as unknown as Inserts & Selects;
      const service = t.getService("activityLogService");
      // `en` is the control; `de` is a language the site no longer has.
      for (const locale of ["en", "de"]) {
        const metadata = {
          ...singlePreviewOf(INTL, `pl-${locale}`),
          locale,
        };
        await db.insert(tables.auditLog).values({
          id: `av-lang-${locale}`,
          kind: "preview-link-minted",
          actorUserId: owner,
          metadata:
            t.adapter.dialect === "sqlite"
              ? JSON.stringify(metadata)
              : metadata,
          createdAt: new Date(),
        });
        await service.logActivity({
          actorType: "user",
          userId: owner,
          action: "read",
          collection: INTL_POSTS,
          subjectKind: "collection",
          locale,
          entryTitle: `lang-read-${locale}`,
        });
      }
      const rows: ActivityLogRow[] = [
        ...(await db.select().from(tables.auditLog))
          .filter(row => String(row.id).startsWith("av-lang-"))
          .map(row => ({ source: "audit" as const, row })),
        ...(await db.select().from(tables.activityLog))
          .filter(row => String(row.entryTitle).startsWith("lang-read-"))
          .map(row => ({ source: "activity" as const, row })),
      ];
      expect(rows).toHaveLength(4);
      const labelOf = (entry: ActivityLogRow) =>
        entry.source === "audit"
          ? String(entry.row.id)
          : String(rows.find(r => r.row.id === entry.row.id)?.row.entryTitle);

      // The reader of `en` is shown the `en` pair only.
      const shown = await visibleRowsOf(rows, await viewerOf(admin));
      expect(shown.map(labelOf).sort()).toEqual(["av-lang-en", "lang-read-en"]);
      // The owner sees the `de` pair, without the document.
      const ownerRows = await visibleRowsOf(rows, await viewerOf(owner));
      const byLabel = new Map(
        ownerRows.map(entry => [labelOf(entry), entry.row])
      );
      expect([...byLabel.keys()].sort()).toEqual([
        "av-lang-de",
        "av-lang-en",
        "lang-read-de",
        "lang-read-en",
      ]);
      expect(
        activityMetadataOf(byLabel.get("av-lang-de")?.metadata)
      ).not.toHaveProperty("linkId");
      expect(byLabel.get("lang-read-de")).toMatchObject({ entryTitle: null });
      // The control: the owner's `en` rows are whole.
      expect(
        activityMetadataOf(byLabel.get("av-lang-en")?.metadata)
      ).toHaveProperty("linkId", "pl-en");
    });

    it("says the answer is incomplete when the owner check cannot be answered", async () => {
      const f = await boot(dialect);
      // The control: the owner, checked, sees owner-only rows, whole.
      const before = await visibleActivityRows(f.rows, await viewerOf(f.owner));
      expect(before.incomplete).toBe(false);
      expect(before.rows.map(f.labelOf)).toContain("csrf");

      ownerCheck.failNext = 1;
      const warn = vi.spyOn(getNextlyLogger(), "warn");
      const viewer = await viewerOf(f.owner);
      expect(viewer).toMatchObject({
        kind: "resolved",
        owner: false,
        ownerUnknown: true,
      });
      const after = await visibleActivityRows(f.rows, viewer);
      // Treated as no owner: fewer rows, and the answer says so, though no
      // collection's or Single's check failed.
      expect(after.rows.map(f.labelOf)).not.toContain("csrf");
      expect(after.incomplete).toBe(true);
      expect(
        warn.mock.calls.filter(([payload]) => "withheld" in (payload as object))
      ).toEqual([]);
    });

    it("says a page is incomplete when the reader's grants cannot be read, and still refuses what a real denial refuses", async () => {
      const f = await boot(dialect);
      const read = async () =>
        listActivityLog(
          f.t.adapter,
          { auth: session(f.editor), caller: readerOf(f.editor) },
          parseActivityLogQuery(new URLSearchParams({ limit: "100" }), {
            aiOff: false,
            pluginFilters: [],
          })
        );
      // The control: the Editor's grants read, a collection they may read is
      // shown, and a row its read rule refuses them is left out, a complete
      // answer.
      const answered = await read();
      const labels = (items: { id: string }[]) => items.map(item => item.id);
      const post = `activity:${String(f.rows.find(e => f.labelOf(e) === "post")?.row.id)}`;
      const hidden = `activity:${String(f.rows.find(e => f.labelOf(e) === "rule-hidden")?.row.id)}`;
      expect(labels(answered.items)).toContain(post);
      expect(labels(answered.items)).not.toContain(hidden);
      expect(answered.incomplete).toBe(false);
      const reader = { auth: session(f.editor), caller: readerOf(f.editor) };
      const answeredChoices = await activityLogFilterChoices(
        f.t.adapter,
        reader
      );
      expect(answeredChoices.targets.collections).toContain(POSTS);
      expect(answeredChoices.incomplete).toBe(false);

      // Their grants cannot be read: nothing is decided about any collection
      // by them, so the answer says some rows may be missing. Nothing is
      // shown that the answered read did not show, and the row the rule
      // refuses stays refused.
      grantLookup.failsFor = f.editor;
      const unanswered = await read();
      expect(unanswered.incomplete).toBe(true);
      expect(labels(unanswered.items)).not.toContain(hidden);
      for (const id of labels(unanswered.items)) {
        expect(labels(answered.items)).toContain(id);
      }
      // The choices, decided by the collections' verdicts alone: none is
      // offered, and the answer says so rather than reading as complete.
      const unansweredChoices = await activityLogFilterChoices(
        f.t.adapter,
        reader
      );
      expect(unansweredChoices.targets.collections).not.toContain(POSTS);
      expect(unansweredChoices.incomplete).toBe(true);
    });

    it("offers the actions about a document only to a reader who may read some content", async () => {
      // A collection whose rule refuses everyone, granted to both Editors,
      // and an open one granted to one of them.
      const locked = "av_locked_only";
      const open = "av_open_too";
      current = await createTestNextly({
        dialect,
        seedPublic: true,
        collections: [
          defineCollection({
            slug: locked,
            grants: { presets: ["editor"] },
            access: { read: () => false },
            fields: [text({ name: "title" })],
          }),
          defineCollection({ slug: open, fields: [text({ name: "title" })] }),
        ],
      });
      const t = current;
      const lockedOnly = await presetHolder(t, "editor");
      const reader = await presetHolder(t, "editor");
      await grantTo(t, lockedOnly, "read", ["activity-log"]);
      await grantTo(t, reader, "read", ["activity-log", open]);
      const actionsOf = async (userId: string) =>
        (
          await activityLogFilterChoices(t.adapter, {
            auth: session(userId),
            caller: readerOf(userId),
          })
        ).actions.map(action => action.id);
      // Read from the declarations, never listed here.
      const documentKinds = Object.keys(SECURITY_KINDS).filter(
        kind => securityKindReadRule(kind) === "document"
      );
      expect(documentKinds.length).toBeGreaterThan(0);

      // The control: a reader of the open collection is offered them.
      expect(await actionsOf(reader)).toEqual(
        expect.arrayContaining(documentKinds)
      );
      // A reader whose only collection refuses them every row is not: the
      // database's narrowing keeps that collection for its rule, but the
      // access decision admits nothing of it.
      const offered = await actionsOf(lockedOnly);
      for (const kind of documentKinds) {
        expect(offered, kind).not.toContain(kind);
      }
    });

    it("answers an owner the same when a lookup of their grants fails, their roles still saying they are one", async () => {
      const f = await boot(dialect);
      const all = parseActivityLogQuery(new URLSearchParams({ limit: "100" }), {
        aiOff: false,
        pluginFilters: [],
      });
      const readAs = async (userId: string) => {
        const reader = { auth: session(userId), caller: readerOf(userId) };
        return {
          page: await listActivityLog(f.t.adapter, reader, all),
          choices: await activityLogFilterChoices(f.t.adapter, reader),
        };
      };
      // An owner's choices are decided by the verdicts too: what they may
      // read of each collection and Single.
      verdictAsks.count = 0;
      const answered = await readAs(f.owner);
      expect(verdictAsks.count).toBeGreaterThan(0);
      expect(answered.page.incomplete).toBe(false);
      expect(answered.choices.targets.collections.length).toBeGreaterThan(0);

      // Their grants cannot be read, but their roles say they are an owner,
      // which is all an owner's answer needs: the same rows, the same
      // collections, and complete.
      grantLookup.failsFor = f.owner;
      const failing = await readAs(f.owner);
      expect(failing.page.items.map(item => item.id)).toEqual(
        answered.page.items.map(item => item.id)
      );
      expect(failing.page.incomplete).toBe(false);
      expect(failing.choices.targets.collections).toEqual(
        answered.choices.targets.collections
      );
      expect(failing.choices.incomplete).toBe(false);
    });

    it("records an unruled collection as unanswered, not refused, when the reader's grants cannot be read", async () => {
      // Only a collection with no read rule of its own, so nothing else the
      // reader may read could make the answer incomplete: an unruled
      // collection is decided by the reader's grants alone.
      const plain = "av_plain";
      current = await createTestNextly({
        dialect,
        seedPublic: true,
        collections: [
          defineCollection({
            slug: plain,
            grants: { presets: ["editor"] },
            fields: [text({ name: "title" })],
          }),
        ],
      });
      const t = current;
      const editor = await presetHolder(t, "editor");
      await grantTo(t, editor, "read", ["activity-log"]);
      await t.getService("activityLogService").logActivity({
        actorType: "user",
        userId: editor,
        action: "read",
        collection: plain,
        subjectKind: "collection",
        entryTitle: "plain-read",
      });
      const reader = { auth: session(editor), caller: readerOf(editor) };
      const all = parseActivityLogQuery(new URLSearchParams(), {
        aiOff: false,
        pluginFilters: [],
      });

      // The control: answered, the collection is offered and its row shown,
      // a complete answer.
      const choices = await activityLogFilterChoices(t.adapter, reader);
      expect(choices.targets.collections).toEqual([plain]);
      expect(choices.incomplete).toBe(false);
      const page = await listActivityLog(t.adapter, reader, all);
      expect(page.items).toHaveLength(1);
      expect(page.incomplete).toBe(false);

      // The grants are read once and then cannot be: the reader and the
      // database's narrowing are worked out while they answer, and the rows
      // are judged after. The judging must still say the answer may be
      // missing something, never read the failure as a refusal in a
      // complete answer.
      const viewer = await resolveActivityViewer(reader.auth, reader.caller);
      const narrowing = await activityRowNarrowing(viewer);
      expect(narrowing).toMatchObject({
        kind: "some",
        collections: expect.arrayContaining([plain]),
      });
      const rows: ActivityLogRow[] = (
        await (t.adapter.getDrizzle() as unknown as Selects)
          .select()
          .from(getDialectTables(t.adapter.dialect).activityLog)
      ).map(row => ({ source: "activity", row }));
      // The control, on the same rows and the same reader: the row is shown,
      // in a whole answer.
      const before = await visibleActivityRows(rows, viewer);
      expect(before.rows.map(entry => entry.row.entryTitle)).toEqual([
        "plain-read",
      ]);
      expect(before.incomplete).toBe(false);
      grantLookup.failsFor = editor;
      expect(await visibleActivityRows(rows, viewer)).toEqual({
        rows: [],
        incomplete: true,
      });
      grantLookup.failsFor = undefined;

      // The grants cannot be read: the collection is neither offered nor
      // shown, and both answers say they may be missing something, where a
      // refusal would have read as complete.
      grantLookup.failsFor = editor;
      const failedChoices = await activityLogFilterChoices(t.adapter, reader);
      expect(failedChoices.targets.collections).toEqual([]);
      expect(failedChoices.incomplete).toBe(true);
      const failedPage = await listActivityLog(t.adapter, reader, all);
      expect(failedPage.items).toEqual([]);
      expect(failedPage.incomplete).toBe(true);
    });

    it("leaves a collection's and a Single's own read rule unanswered, not refused, when the reader's permissions cannot be read", async () => {
      const f = await boot(dialect);
      // The rows the collection's and the Single's verdict decides. A row
      // naming an entry is decided by reading that entry, a check of its own.
      const ruledRows = ["fragile-read", "fragile-single-preview"];
      // The reader and the database's narrowing are worked out while every
      // lookup answers: the control, a whole answer with the ruled rows.
      const viewer = await viewerOf(f.admin);
      const narrowed = await narrowedFor(f, viewer);
      const before = await visibleActivityRows(narrowed, viewer);
      const shown = before.rows.map(f.labelOf);
      for (const label of [...ruledRows, "posts-read"]) {
        expect(shown).toContain(label);
      }
      expect(before.incomplete).toBe(false);

      // Then the permission check every ruled collection and Single asks
      // first cannot be read. Their own roles and grants still can, which is
      // all a collection without a rule needs.
      actorRead.fails = true;
      const warn = vi.spyOn(getNextlyLogger(), "warn");
      const after = await visibleActivityRows(narrowed, viewer);
      const kept = after.rows.map(f.labelOf);
      for (const label of ruledRows) expect(kept).not.toContain(label);
      // A collection without a rule still answers from them.
      expect(kept).toContain("posts-read");
      expect(after.incomplete).toBe(true);
      const withheld = warn.mock.calls
        .map(([payload]) => payload as Record<string, unknown>)
        .flatMap(payload =>
          Array.isArray(payload.withheld)
            ? (payload.withheld as { slug: string }[])
            : []
        )
        .map(entry => entry.slug);
      // The ruled ones are withheld as unanswered, and nothing else is.
      expect(withheld).toEqual(
        expect.arrayContaining([FRAGILE, FRAGILE_SINGLE, RULES])
      );
      expect(withheld).not.toContain(POSTS);
      expect(withheld).not.toContain(PAGES);
    });

    it("shows no rows, and says so, when the reader's lists cannot be worked out", async () => {
      const f = await boot(dialect);
      // The control: every lookup answers.
      expect((await viewerOf(f.admin)).kind).toBe("resolved");
      // The permission check each list's gate asks cannot be read, while
      // the log's own gate, the settings areas and the content still answer.
      actorRead.fails = true;
      const viewer = await viewerOf(f.admin);
      expect(viewer).toEqual({ kind: "none", reason: "unresolved" });
      expect(await visibleActivityRows(f.rows, viewer)).toEqual({
        rows: [],
        incomplete: true,
      });
    });

    it("shows no rows, and says so, when a list any of several permissions opens cannot be worked out", async () => {
      const f = await boot(dialect);
      // The control: every lookup answers.
      expect((await viewerOf(f.admin)).kind).toBe("resolved");
      // Only the API keys list, which any of its permissions opens, asks:
      // the other lists' gates refuse without asking.
      listGates.refuse = "all-but-any-of";
      actorRead.fails = true;
      const viewer = await viewerOf(f.admin);
      expect(viewer).toEqual({ kind: "none", reason: "unresolved" });
    });

    it("shows no rows, and says so, when the reader's settings areas cannot be worked out", async () => {
      const f = await boot(dialect);
      // The control: every lookup answers.
      expect((await viewerOf(f.admin)).kind).toBe("resolved");
      // The reader's roles cannot be read at all, and only the areas' checks
      // ask for them: the lists' gates refuse without asking.
      listGates.refuse = "all";
      roleRead.failsFor = f.admin;
      actorRead.fails = true;
      const viewer = await viewerOf(f.admin);
      expect(viewer).toEqual({ kind: "none", reason: "unresolved" });
      expect(await visibleActivityRows(f.rows, viewer)).toEqual({
        rows: [],
        incomplete: true,
      });
    });

    it("leaves an owner's checks unanswered, not refused, when their roles cannot be read after they were", async () => {
      const f = await boot(dialect);
      // Rows only a collection's verdict decides, one at a time: a
      // collection with no rule (asked of the roles and grants) and one with
      // a rule (asked whether the reader is a super-admin first).
      const alone = (label: string) =>
        f.rows.filter(entry => f.labelOf(entry) === label);
      const rowsOf = ["posts-read", "fragile-read"].map(alone);
      for (const rows of rowsOf) expect(rows).toHaveLength(1);
      // The roles say the reader is an owner: the control, each row shown in
      // a whole answer.
      const viewer = await viewerOf(f.owner);
      for (const rows of rowsOf) {
        expect(await visibleActivityRows(rows, viewer)).toEqual({
          rows,
          incomplete: false,
        });
      }
      // Then the roles cannot be read: the checks that rest on them must
      // not answer from the grants alone, a refusal in a whole answer.
      roleRead.failsFor = f.owner;
      actorRead.fails = true;
      for (const rows of rowsOf) {
        expect(
          await visibleActivityRows(rows, viewer),
          f.labelOf(rows[0])
        ).toEqual({ rows: [], incomplete: true });
      }
      // The whole log, the collection closed to super-admin's rows among
      // them, answers rather than failing: a check left unanswered refused
      // nothing, so whether its collection is closed is not asked of the
      // roles that cannot be read.
      expect(await visibleActivityRows(f.rows, viewer)).toMatchObject({
        incomplete: true,
      });
    });

    it("says a page is incomplete when the owner check cannot be answered, even with nothing left to read", async () => {
      const f = await boot(dialect);
      // The control: the owner, checked, is shown the cross-site refusal.
      const query = parseActivityLogQuery(
        new URLSearchParams({ action: "csrf-failed" }),
        { aiOff: false, pluginFilters: [] }
      );
      const reader = { auth: session(f.owner), caller: readerOf(f.owner) };
      const whole = await listActivityLog(f.t.adapter, reader, query);
      expect(whole.items.map(item => item.id)).toEqual(["security:av-csrf"]);
      expect(whole.incomplete).toBe(false);

      // Read as no owner, the cross-site refusal is an owner's alone, so no
      // record is left to read at all: the page is empty, and still says it
      // may be missing rows.
      ownerCheck.failNext = 1;
      const partial = await listActivityLog(f.t.adapter, reader, query);
      expect(partial.items).toEqual([]);
      expect(partial.incomplete).toBe(true);

      // Filters no record can match at all (security rows, of an action only
      // the activity record holds), so nothing is read: still incomplete.
      const nothing = parseActivityLogQuery(
        new URLSearchParams({ type: "security", action: "created" }),
        { aiOff: false, pluginFilters: [] }
      );
      ownerCheck.failNext = 1;
      const unread = await listActivityLog(f.t.adapter, reader, nothing);
      expect(unread.items).toEqual([]);
      expect(unread.incomplete).toBe(true);
    });

    it("judges a localized Single's preview-link row, and a collection's row naming no document, in the language each records", async () => {
      // A Single whose read rule admits one language: a reader of the Single
      // is shown its link made in that language, and not the one made in
      // the other.
      current = await createTestNextly({
        dialect,
        seedPublic: true,
        localization: { locales: ["en", "fr"], defaultLocale: "en" },
        collections: [
          defineCollection({
            slug: INTL_POSTS,
            localized: true,
            grants: { presets: ["admin"] },
            access: {
              read: ({ locale }: { locale?: string }) => locale === "fr",
            },
            fields: [text({ name: "title", localized: true })],
          }),
        ],
        singles: [
          defineSingle({
            slug: INTL,
            localized: true,
            access: {
              read: ({ locale }: { locale?: string }) => locale === "fr",
            },
            fields: [text({ name: "headline", localized: true })],
          }),
        ],
      });
      const t = current;
      const owner = await superAdminUser(t, "av-intl-owner");
      const admin = await presetHolder(t, "admin");
      const tables = getDialectTables(t.adapter.dialect);
      const db = t.adapter.getDrizzle() as unknown as Inserts & Selects;
      for (const locale of ["fr", "en"]) {
        const metadata = {
          ...singlePreviewOf(INTL, `pl-${locale}`),
          locale,
        };
        await db.insert(tables.auditLog).values({
          id: `av-intl-${locale}`,
          kind: "preview-link-minted",
          actorUserId: owner,
          metadata:
            t.adapter.dialect === "sqlite"
              ? JSON.stringify(metadata)
              : metadata,
          createdAt: new Date(),
        });
      }
      // A localized collection's rows naming no document, one per language.
      const service = t.getService("activityLogService");
      for (const locale of ["fr", "en"]) {
        await service.logActivity({
          actorType: "user",
          userId: owner,
          action: "read",
          collection: INTL_POSTS,
          subjectKind: "collection",
          locale,
          entryTitle: `intl-read-${locale}`,
        });
      }
      const rows: ActivityLogRow[] = [
        ...(await db.select().from(tables.auditLog))
          .filter(row => String(row.id).startsWith("av-intl-"))
          .map(row => ({ source: "audit" as const, row })),
        ...(await db.select().from(tables.activityLog))
          .filter(row => String(row.entryTitle).startsWith("intl-read-"))
          .map(row => ({ source: "activity" as const, row })),
      ];
      expect(rows).toHaveLength(4);

      const shown = await visibleRowsOf(rows, await viewerOf(admin));
      expect(
        shown
          .filter(entry => entry.source === "activity")
          .map(entry => entry.row.entryTitle)
      ).toEqual(["intl-read-fr"]);
      expect(
        shown
          .filter(entry => entry.source === "audit")
          .map(entry => entry.row.id)
      ).toEqual(["av-intl-fr"]);
      const metadata = activityMetadataOf(
        shown.find(entry => entry.source === "audit")?.row.metadata
      );
      expect(metadata).toMatchObject({ single: INTL, locale: "fr" });
      expect(metadata).not.toHaveProperty("linkId");
      // The control: the owner, whom no rule holds, sees all four, whole.
      const ownerRows = await visibleRowsOf(rows, await viewerOf(owner));
      expect(ownerRows).toHaveLength(4);
      expect(
        ownerRows
          .filter(entry => entry.source === "audit")
          .map(entry => String(entry.row.id))
          .sort()
      ).toEqual(["av-intl-en", "av-intl-fr"]);
    });

    it("shows no rows, the owner's included, when a settings area's check fails", async () => {
      const f = await boot(dialect);
      // The control: the same owner, with every check answering.
      expect((await viewerOf(f.owner)).kind).toBe("resolved");
      permissionCheck.failsFor = "read-email-providers";
      for (const reader of [f.owner, f.admin]) {
        const viewer = await viewerOf(reader);
        expect(viewer).toEqual({ kind: "none", reason: "unresolved" });
        expect(await visibleActivityRows(f.rows, viewer)).toEqual({
          rows: [],
          incomplete: true,
        });
      }
    });

    it("lets an entry's own read rule decide, not only its collection's", async () => {
      // Both entries exist and the reader reads the collection; the rule
      // admits one of them.
      const f = await boot(dialect);
      const custom = await seenBy(f, f.custom);
      expect(custom).toContain("rule-open");
      expect(custom).not.toContain("rule-hidden");
      // The control: a super admin, whom the rule does not hold, sees both.
      const owner = await seenBy(f, f.owner);
      expect(owner).toEqual(
        expect.arrayContaining(["rule-open", "rule-hidden"])
      );
    });

    it("keeps a deleted entry's row for a reader of its collection, without its title, id or metadata", async () => {
      const f = await boot(dialect);
      const shown = await visibleRowsOf(f.rows, await viewerOf(f.custom));
      const gone = shown.find(entry => {
        const original = f.rows.find(r => r.row.id === entry.row.id);
        return original?.row.entryTitle === "post-gone";
      });
      expect(gone?.row).toMatchObject({
        collection: POSTS,
        entryId: null,
        entryTitle: null,
        metadata: null,
      });
      // The control: the stored row held the metadata the redaction took out.
      const stored = f.rows.find(r => r.row.entryTitle === "post-gone");
      expect(String(stored?.row.metadata)).toContain(STORED_DETAIL);
      // The control: a readable entry's row keeps its title.
      expect(
        shown.some(
          entry =>
            entry.source === "activity" && entry.row.entryTitle === "post"
        )
      ).toBe(true);
    });

    it("judges no row when the person asking and the person read for differ", async () => {
      // The gate and the lists are asked of the first, the content rules of
      // the second: a mismatch gives no rows, and the control is each alone.
      const f = await boot(dialect);
      const refused = await resolveActivityViewer(
        session(f.owner),
        readerOf(f.admin)
      );
      expect(refused).toEqual({ kind: "none", reason: "refused" });
      // A refusal is a whole answer: nothing was left out by a failure.
      expect(await visibleActivityRows(f.rows, refused)).toEqual({
        rows: [],
        incomplete: false,
      });
      expect(
        await resolveActivityViewer(session(f.admin), readerOf(f.owner))
      ).toEqual({ kind: "none", reason: "refused" });
      expect((await viewerOf(f.owner)).kind).toBe("resolved");
      expect((await viewerOf(f.admin)).kind).toBe("resolved");
    });

    it("judges an API key only against the key it is: the same grants and the same authority", async () => {
      const f = await boot(dialect);
      const slugs = ["read-activity-log", `read-${POSTS}`];
      // A key as authentication hands it over, holding no super-admin
      // authority, and the reader its own scope makes of it.
      const key: AuthContext = {
        userId: f.custom,
        authMethod: "api-key",
        permissions: slugs,
        grants: slugs.map(slug => ({
          slug,
          action: "read",
          resource: slug.slice("read-".length),
        })),
        roles: [],
        keyHoldsSuperAdmin: false,
      };
      const readerFor = (scopeOf: Parameters<typeof apiKeyScopeFrom>[0]) => ({
        user: { id: f.custom, roles: [] },
        authenticatedScope: apiKeyScopeFrom(scopeOf),
      });

      // The same key: judged.
      expect((await resolveActivityViewer(key, readerFor(key))).kind).toBe(
        "resolved"
      );
      // The same grants, but a scope carrying super-admin authority.
      expect(
        await resolveActivityViewer(
          key,
          readerFor({
            ...key,
            keyHoldsSuperAdmin: true,
            keyStandingAskedAt: performance.now(),
          })
        )
      ).toEqual({ kind: "none", reason: "refused" });
      // A scope whose grants are a subset, padded to the same length.
      expect(
        await resolveActivityViewer(
          key,
          readerFor({
            permissions: ["read-activity-log", "read-activity-log"],
            roles: [],
            keyHoldsSuperAdmin: false,
          })
        )
      ).toEqual({ kind: "none", reason: "refused" });
    });

    it("opens a page's cursor only for the API key it was made for, not another key of the same person", async () => {
      const f = await boot(dialect);
      const slugs = ["read-activity-log", `read-${POSTS}`];
      const keyAuth = (apiKeyId: string): AuthContext => ({
        userId: f.custom,
        authMethod: "api-key",
        apiKeyId,
        permissions: slugs,
        grants: slugs.map(slug => ({
          slug,
          action: "read",
          resource: slug.slice("read-".length),
        })),
        roles: [],
        keyHoldsSuperAdmin: false,
      });
      const readAs = (auth: AuthContext, params: Record<string, string>) =>
        listActivityLog(
          f.t.adapter,
          {
            auth,
            caller: {
              user: { id: f.custom, roles: [] },
              authenticatedScope: apiKeyScopeFrom(auth),
            },
          },
          parseActivityLogQuery(new URLSearchParams(params), {
            aiOff: false,
            pluginFilters: [],
          })
        );
      const first = await readAs(keyAuth("key-a"), { limit: "1" });
      expect(first.nextBefore).toBeDefined();
      const before = String(first.nextBefore);
      // The control: the key that was handed the cursor opens it.
      await expect(
        readAs(keyAuth("key-a"), { limit: "1", before })
      ).resolves.toMatchObject({ items: expect.any(Array) });
      // Another key of the same person, with the same grants, does not: the
      // validation error a cursor that will not open gets.
      const refused = await readAs(keyAuth("key-b"), {
        limit: "1",
        before,
      }).then(
        () => undefined,
        (error: unknown) => error as NextlyError
      );
      expect(refused?.statusCode).toBe(400);
      expect(JSON.stringify(refused?.toResponseJSON("test"))).toContain(
        "CURSOR_EXPIRED"
      );
    });

    it("refuses one row by id exactly when the list leaves it out", async () => {
      const f = await boot(dialect);
      const viewer = await viewerOf(f.custom);
      const listed = new Set(
        (await visibleRowsOf(f.rows, viewer)).map(f.labelOf)
      );
      for (const entry of f.rows) {
        const byId = await visibleRowsOf([entry], viewer);
        expect(byId.length, f.labelOf(entry)).toBe(
          listed.has(f.labelOf(entry)) ? 1 : 0
        );
      }
    });

    it("shows a role change only to a reader of both users and roles, and key changes to a reader of keys", async () => {
      // The four readers hold both or neither, so they cannot tell "both"
      // from "either"; these hold one list each.
      const f = await boot(dialect);
      const users = await userWhoMay(f.t, "av-users", "read", [
        "activity-log",
        "users",
      ]);
      const roles = await userWhoMay(f.t, "av-roles", "read", [
        "activity-log",
        "roles",
      ]);
      const keys = await userWhoMay(f.t, "av-keys", "read", [
        "activity-log",
        "api-keys",
      ]);
      // No export: a reader of people who made none reads none of them.
      expect(await seenBy(f, users)).toEqual(["sign-in", "user-deleted"]);
      expect(await seenBy(f, roles)).toEqual(["closure"]);
      expect(await seenBy(f, keys)).toEqual([...API_KEY_ROWS].sort());
    });

    it.each(["throws", "degraded"] as const)(
      "shows no rows, the owner's included, when the reader's scope lookup %s",
      async fails => {
        const f = await boot(dialect);
        // The control: with the lookup working, the owner sees rows.
        expect((await seenBy(f, f.owner)).length).toBeGreaterThan(0);

        scopeLookup.fails = fails;
        const viewer = await viewerOf(f.owner);
        expect(viewer).toEqual({ kind: "none", reason: "unresolved" });
        expect(await visibleActivityRows(f.rows, viewer)).toEqual({
          rows: [],
          incomplete: true,
        });
      }
    );

    it("gives a sign-in's IP address and browser to the owner, and leaves both out of everything the Admin is given", async () => {
      const f = await boot(dialect);
      const signIn = f.rows.find(entry => f.labelOf(entry) === "sign-in");
      if (!signIn) throw new Error("the fixture has no sign-in row");
      // The same row as a door reading the columns' own names would hold it.
      const raw: ActivityLogRow = {
        source: "audit",
        row: {
          ...signIn.row,
          ip_address: SIGN_IN.ipAddress,
          user_agent: SIGN_IN.userAgent,
        },
      };
      const owner = await visibleRowsOf([signIn, raw], await viewerOf(f.owner));
      const admin = await visibleRowsOf([signIn, raw], await viewerOf(f.admin));
      // Both are shown both rows.
      expect(owner.map(entry => entry.row.kind)).toEqual([
        "login-succeeded",
        "login-succeeded",
      ]);
      expect(admin.map(entry => entry.row.kind)).toEqual([
        "login-succeeded",
        "login-succeeded",
      ]);

      expect(owner[0]?.row).toMatchObject(SIGN_IN);
      expect(owner[1]?.row).toMatchObject({
        ip_address: SIGN_IN.ipAddress,
        user_agent: SIGN_IN.userAgent,
      });
      for (const entry of admin) {
        for (const key of [
          "ipAddress",
          "userAgent",
          "ip_address",
          "user_agent",
        ]) {
          expect(Object.keys(entry.row)).not.toContain(key);
        }
        expect(JSON.stringify(entry.row)).not.toContain(SIGN_IN.ipAddress);
        // Everything else of the row is kept.
        expect(entry.row).toMatchObject({
          id: "av-sign-in",
          kind: "login-succeeded",
        });
      }
      // And nothing the Admin is given from the whole log carries either.
      const everything = await visibleRowsOf(f.rows, await viewerOf(f.admin));
      expect(everything.length).toBeGreaterThan(0);
      for (const entry of everything) {
        expect(Object.keys(entry.row)).not.toContain("ipAddress");
        expect(Object.keys(entry.row)).not.toContain("userAgent");
      }
    });
  }
);

/**
 * The rows of `rows` the database keeps for `viewer` once narrowed: each
 * record read through the narrowing's condition, among the fixture's own rows.
 */
async function narrowedFor(
  f: Fixture,
  viewer: ActivityViewer
): Promise<ActivityLogRow[]> {
  const narrowing = await activityRowNarrowing(viewer);
  const kept = new Set<string>();
  for (const [trail, table, source] of [
    ["activity", "activity_log", "activity"],
    ["security", "audit_log", "audit"],
  ] as const) {
    const ids = f.rows
      .filter(entry => entry.source === source)
      .map(entry => String(entry.row.id));
    const where = narrowingCondition(trail, narrowing);
    if (where === null) continue;
    const found = await f.t.adapter.select<Record<string, unknown>>(table, {
      columns: ["id"],
      where: {
        and: [
          { column: "id", op: "IN", value: ids },
          ...(where ? [where] : []),
        ],
      },
    });
    for (const row of found) kept.add(`${source} ${String(row.id)}`);
  }
  return f.rows.filter(entry =>
    kept.has(`${entry.source} ${String(entry.row.id)}`)
  );
}

describe.each(getConfiguredTestDialects())(
  "what the database leaves out of a reader's log before the rules judge it (%s)",
  dialect => {
    it("keeps every row the rules would show each of the four readers, and leaves some out", async () => {
      const f = await boot(dialect);
      for (const userId of [f.owner, f.admin, f.custom, f.editor]) {
        const viewer = await viewerOf(userId);
        const shown = (await visibleRowsOf(f.rows, viewer)).map(f.labelOf);
        const narrowed = await narrowedFor(f, viewer);
        const kept = new Set(narrowed.map(f.labelOf));
        // A superset: no row the rules show is left out by the database.
        for (const label of shown)
          expect(kept, `${userId}: ${label}`).toContain(label);
        // The same answer when the rules judge only what the database kept.
        expect(
          (await visibleRowsOf(narrowed, viewer)).map(f.labelOf).sort()
        ).toEqual([...shown].sort());
        // And it narrows: only an owner is given every row.
        if (userId === f.owner) {
          expect(narrowed).toHaveLength(f.rows.length);
        } else {
          expect(narrowed.length, userId).toBeLessThan(f.rows.length);
        }
      }
    });

    it("keeps the rows of a collection whose read rule cannot run, so the answer still says it is incomplete", async () => {
      const f = await boot(dialect);
      ruleFailure.on = true;
      const viewer = await viewerOf(f.admin);
      const narrowed = await narrowedFor(f, viewer);
      const kept = narrowed.map(f.labelOf);
      for (const label of [
        "fragile-entry",
        "fragile-read",
        "fragile-single-preview",
      ]) {
        expect(kept).toContain(label);
      }
      expect((await visibleActivityRows(narrowed, viewer)).incomplete).toBe(
        true
      );
    });

    it("keeps the rows of a collection with no rule of its own whose check could not be answered", async () => {
      const f = await boot(dialect);
      // Posts declares no read rule, so only its verdict could leave it out,
      // and that verdict cannot be answered.
      areaCheck.failsFor = POSTS;
      const viewer = await viewerOf(f.admin);
      const narrowed = await narrowedFor(f, viewer);
      const kept = narrowed.map(f.labelOf);
      for (const label of ["post", "posts-read", "post-gone"]) {
        expect(kept).toContain(label);
      }
      expect((await visibleActivityRows(narrowed, viewer)).incomplete).toBe(
        true
      );
    });
  }
);
