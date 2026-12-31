/**
 * What a restore puts back beside the entry's own row, and what the trash
 * keeps out of sight.
 *
 * - Its field-group rows come back. A hidden field-group value is kept out
 *   of the trash's copy of the document, so the restore's webhook delivery
 *   never carries it. The deleted event is delivered at the delete, and the
 *   created event, marked as a restore, at the restore.
 * - Its pending edits (a working draft) and recovery points come back.
 * - A slug taken since is asked for again, whether or not its field says
 *   `unique`: the slug column is unique either way.
 * - A relation of its own whose target was deleted since comes back empty,
 *   and the restore says so, rather than failing on the target.
 * - Other entries' relations to it come back where they still hold nothing,
 *   never over a later edit.
 * - A title, or a taken value, of a field with its own read rule is never
 *   shown in the list or in a conflict.
 *
 * @module domains/trash/__tests__/trash-references.integration.test
 */
process.env.NEXTLY_SECRET =
  process.env.NEXTLY_SECRET ??
  "test-secret-must-be-at-least-32-characters-long!!";

import { randomUUID } from "node:crypto";

import { afterEach, describe, expect, it, vi } from "vitest";

import { superAdminUser } from "../../../__tests__/fixtures/permission-holders";
import { perLanguageStorageSuite } from "../../../__tests__/storage-layout";
import {
  defineCollection,
  defineFieldGroup,
  defineSingle,
  fieldGroup,
  password,
  relationship,
  text,
} from "../../../config";
import {
  createTestNextly,
  getConfiguredTestDialects,
  type TestDialect,
  type TestNextly,
} from "../../../plugins/test-nextly";
import { getDialectTables } from "../../../database/index";
import { NextlyError } from "../../../errors/nextly-error";
import { DASHBOARD_PINS_TABLE } from "../../../schemas/dashboard-pins/table-name";
import { STORAGE_FORMAT } from "../../../schemas/storage-format";
import { TRASH_TABLE, type TrashedEntry } from "../../../schemas/trash";
import { VERSION_VIEWS_TABLE } from "../../../schemas/version-views";
import { VERSIONS_TABLE } from "../../../schemas/versions/types";
import { container } from "../../../di/container";
import type { CacheRevalidator } from "../../../revalidation/types";
import { readFieldGroupType } from "../../field-groups/storage/field-group-type-key";
import { languageRevisionTable } from "../../schema/services/runtime-schema-generator";
import { runWebhookDrain } from "../../webhooks/drain-runner";
import type { WebhookEndpointRegistry } from "../../webhooks/endpoint-registry";
import {
  refreshEndpointPresence,
  resetWebhookActivation,
} from "../../webhooks/recording-activation";
import type { WebhookEvent } from "../../webhooks/types";
import type { CollectionsHandler } from "../../../services/collections-handler";
import type { CollectionEntryService } from "../../../services/collections/collection-entry-service";
import type { Logger } from "../../../shared/types";
import { DynamicCollectionRegistryService } from "../../dynamic-collections/services/dynamic-collection-registry-service";

perLanguageStorageSuite();

/** A logger that says nothing, for the registry a test renames through. */
const SILENT = {
  debug: () => {},
  info: () => {},
  warn: () => {},
  error: () => {},
} as unknown as Logger;

/** A restore's result, unwrapped from its mutation envelope. */
const restoreOf = async (
  t: TestNextly,
  args: Parameters<TestNextly["nextly"]["trash"]["restore"]>[0]
) => (await t.nextly.trash.restore(args)).item;

/** An emptying's result, unwrapped from its mutation envelope. */
const emptyOf = async (
  t: TestNextly,
  args?: Parameters<TestNextly["nextly"]["trash"]["empty"]>[0]
) => (await t.nextly.trash.empty(args)).item;

const TAGS = "trashref_tags";
const PAGES = "trashref_pages";
const NOTES = "trashref_notes";
const PRIVATE = "trashref_private";
const SECRET = "trashref_secret";
const META = "trashref_meta";
// A field group of notes, relating to a page from inside a note.
const LINKS = "trashref_links";
// A Single relating to a page.
const FEATURED = "trashref_featured";
// A translated collection relating to a page, its relation kept per language.
const LNOTES = "trashref_lnotes";
// A collection without the Draft/Published lifecycle, with a field of its own
// named `status`.
const PLAIN = "trashref_plain";
// A translated collection whose slug, kept per language, does not say
// `unique`.
const ARTICLES = "trashref_articles";
// Groups inside groups, and a repeatable group, on a collection of their own.
const INNER = "trashref_inner";
const OUTER = "trashref_outer";
const REPEATED = "trashref_repeated";
const NESTED = "trashref_nested";

let current: TestNextly | undefined;
afterEach(async () => {
  await current?.destroy();
  current = undefined;
  resetWebhookActivation();
});

async function boot(dialect: TestDialect): Promise<TestNextly> {
  current = await createTestNextly({
    dialect,
    fieldGroups: [
      defineFieldGroup({
        slug: META,
        fields: [
          text({ name: "note" }),
          text({ name: "token", admin: { hidden: true } }),
          relationship({ name: "badge", relationTo: TAGS }),
          // Unique across every entry's use of the group.
          text({ name: "code", unique: true }),
        ],
      }),
      defineFieldGroup({
        slug: INNER,
        fields: [
          // Unique, and no one but trusted code may change it.
          text({
            name: "code",
            unique: true,
            access: { update: () => false },
          }),
        ],
      }),
      defineFieldGroup({
        slug: OUTER,
        fields: [fieldGroup({ name: "core", component: INNER })],
      }),
      defineFieldGroup({
        slug: REPEATED,
        fields: [text({ name: "code", unique: true })],
      }),
      defineFieldGroup({
        slug: LINKS,
        fields: [relationship({ name: "relatedPage", relationTo: PAGES })],
      }),
    ],
    localization: { locales: ["en", "de"], defaultLocale: "en" },
    singles: [
      defineSingle({
        slug: FEATURED,
        fields: [relationship({ name: "page", relationTo: PAGES })],
      }),
    ],
    collections: [
      defineCollection({
        slug: LNOTES,
        localized: true,
        fields: [
          text({ name: "title", localized: true }),
          relationship({ name: "page", relationTo: PAGES, localized: true }),
          // A field name of two words, kept in a column named apart from it.
          relationship({
            name: "mainPage",
            relationTo: PAGES,
            localized: true,
          }),
          // A list of two words, kept as JSON per language in a column
          // named apart from it.
          relationship({
            name: "seeAlso",
            relationTo: PAGES,
            hasMany: true,
            localized: true,
          }),
        ],
      }),
      defineCollection({ slug: TAGS, fields: [text({ name: "title" })] }),
      defineCollection({
        slug: NESTED,
        fields: [
          text({ name: "title" }),
          fieldGroup({ name: "shell", component: OUTER }),
          fieldGroup({ name: "lines", component: REPEATED, repeatable: true }),
        ],
      }),
      defineCollection({
        slug: ARTICLES,
        localized: true,
        fields: [
          text({ name: "title", localized: true }),
          text({ name: "slug", localized: true }),
          // A unique field of two words, kept per language in a column
          // named apart from it.
          text({ name: "externalCode", unique: true, localized: true }),
        ],
      }),
      defineCollection({
        slug: PAGES,
        fields: [
          text({ name: "title" }),
          // A slug that does not say `unique`, kept on the entry's own row:
          // its column there is unique anyway.
          text({ name: "slug", localized: false }),
          fieldGroup({ name: "meta", component: META }),
          relationship({ name: "tag", relationTo: TAGS }),
          // A relation to core's own people, not to a collection.
          relationship({ name: "owner", relationTo: "users" }),
          // Field names of two words, each kept in a column named apart.
          relationship({ name: "leadTag", relationTo: TAGS }),
          // A list of tags, kept as JSON in its column.
          relationship({ name: "related", relationTo: TAGS, hasMany: true }),
          text({ name: "shortCode", unique: true, localized: false }),
        ],
      }),
      defineCollection({
        slug: NOTES,
        fields: [
          text({ name: "title" }),
          relationship({ name: "page", relationTo: PAGES }),
          relationship({ name: "featuredPage", relationTo: PAGES }),
          fieldGroup({ name: "links", component: LINKS }),
        ],
      }),
      defineCollection({
        slug: PLAIN,
        fields: [
          text({ name: "title" }),
          text({ name: "status", localized: false }),
        ],
      }),
      defineCollection({
        slug: PRIVATE,
        fields: [
          text({ name: "title", access: { read: () => false } }),
          text({
            name: "slug",
            localized: false,
            access: { read: () => false },
          }),
        ],
      }),
      // Hidden and password values, with no read rule of their own.
      defineCollection({
        slug: SECRET,
        fields: [
          text({ name: "title", admin: { hidden: true } }),
          text({
            name: "slug",
            localized: false,
            unique: true,
            admin: { hidden: true },
          }),
          password({ name: "pin", unique: true }),
        ],
      }),
    ],
  });
  return current;
}

async function make(
  t: TestNextly,
  collection: string,
  data: Record<string, unknown>
): Promise<string> {
  const made = await t.nextly.create({ collection, data });
  return String(made.item.id);
}

async function read(
  t: TestNextly,
  collection: string,
  id: string
): Promise<Record<string, unknown>> {
  return (await t.nextly.findByID({
    collection,
    id,
    depth: 0,
  })) as unknown as Record<string, unknown>;
}

/** The trash record of `id`, its stored rows parsed. */
async function trashed(t: TestNextly, id: string) {
  const [row] = await t.adapter.select<{
    label: string | null;
    stored: TrashedEntry | string;
  }>(TRASH_TABLE, {
    where: { and: [{ column: "itemId", op: "=", value: id }] },
  });
  return {
    label: row.label,
    stored: (typeof row.stored === "string"
      ? JSON.parse(row.stored)
      : row.stored) as TrashedEntry,
  };
}

/** An enabled endpoint taking every entry event, its secret kept as given. */
async function endpoint(t: TestNextly): Promise<void> {
  const now = new Date();
  await t.adapter.insert("nextly_webhooks", {
    id: "trashref-hook",
    name: "trashref-hook",
    url: "https://example.com/trashref",
    enabled: true,
    event_types: ["entry.created", "entry.deleted"],
    filter: null,
    headers: null,
    secret_hash: [`whsec_${Buffer.from("trashref").toString("base64")}`],
    secret_prefix: "whsec_",
    field_allowlist: null,
    created_by: null,
    created_at: now,
    updated_at: now,
  });
  (
    t.getService("webhookEndpointRegistry" as never) as WebhookEndpointRegistry
  ).invalidate();
  await refreshEndpointPresence();
}

/** Every event the endpoint is sent by a drain, as delivered. */
async function delivered(t: TestNextly): Promise<WebhookEvent[]> {
  const bodies: WebhookEvent[] = [];
  await runWebhookDrain(
    t.adapter as never,
    t.getService("webhookEndpointRegistry" as never) as WebhookEndpointRegistry,
    {
      transport: async (_url, options) => {
        bodies.push(JSON.parse(options.body) as WebhookEvent);
        return new Response("ok", { status: 200 });
      },
      decryptSecret: ciphertext => ciphertext,
      // A moment ahead: a delivery's due time is stored to the second.
      now: () => new Date(Date.now() + 2000),
    }
  );
  return bodies;
}

/** The outbox's events of `type` about `id`, as each delivery carries them. */
async function recorded(
  t: TestNextly,
  type: string,
  id: string
): Promise<WebhookEvent[]> {
  const rows = await t.adapter.select<{ type: string; payload: unknown }>(
    "nextly_events",
    { where: { and: [{ column: "type", op: "=", value: type }] } }
  );
  return rows
    .map(row =>
      typeof row.payload === "string"
        ? (JSON.parse(row.payload) as WebhookEvent)
        : (row.payload as WebhookEvent)
    )
    .filter(event => event.resource.id === id);
}

/**
 * KNOWN DEFECT, webhooks fan-out, on MySQL only (not this change's): an
 * endpoint made in the same second as an event, before it, can miss that
 * event. MySQL stores the endpoint's `created_at` rounded up to the second,
 * fan-out sends an event only to endpoints made no later than the event's
 * millisecond timestamp, and so the endpoint reads as made after it. The
 * deliveries asserted here are therefore not asserted on MySQL; what they
 * carry is asserted on the outbox on every dialect.
 */
const DELIVERIES_DEPENDABLE = (dialect: TestDialect) => dialect !== "mysql";

/** A person, as the account tables keep one; their id. */
async function person(t: TestNextly, id: string): Promise<string> {
  const now = new Date();
  const db = t.adapter.getDrizzle() as unknown as {
    insert(table: unknown): { values(row: unknown): Promise<unknown> };
  };
  await db.insert(getDialectTables(t.adapter.dialect).users).values({
    id,
    email: `${id}@example.test`,
    name: id,
    isActive: true,
    createdAt: now,
    updatedAt: now,
  });
  return id;
}

/** A reader's dashboard pin of, and "last looked at" marker on, `entryId`. */
async function pinAndMarker(
  t: TestNextly,
  userId: string,
  entryId: string
): Promise<void> {
  const now = new Date();
  await t.adapter.insert(DASHBOARD_PINS_TABLE, {
    id: randomUUID(),
    userId,
    targetType: "collection",
    targetSlug: PAGES,
    entryId,
    pinnedAt: now,
  });
  await t.adapter.insert(VERSION_VIEWS_TABLE, {
    id: randomUUID(),
    userId,
    scopeKind: "collection",
    scopeSlug: PAGES,
    entryId,
    part: null,
    viewKey: randomUUID(),
    versionNo: 1,
    previousVersionNo: null,
    viewedAt: now,
    visitStartedAt: now,
    createdAt: now,
  });
}

/** The readers whose pin, and whose marker, of `entryId` are there. */
async function readersOf(t: TestNextly, entryId: string) {
  const ids = async (table: string) =>
    (
      await t.adapter.select<{ userId: string }>(table, {
        where: { and: [{ column: "entryId", op: "=", value: entryId }] },
      })
    )
      .map(row => row.userId)
      .sort();
  return {
    pins: await ids(DASHBOARD_PINS_TABLE),
    markers: await ids(VERSION_VIEWS_TABLE),
  };
}

describe.each(getConfiguredTestDialects())("on %s", dialect => {
  it("a batch delete moves each entry to the trash too", async () => {
    const t = await boot(dialect);
    const first = await make(t, PAGES, { title: "One", slug: "one" });
    const second = await make(t, PAGES, { title: "Two", slug: "two" });
    // A batch names its caller: here a super-admin.
    const admin = await superAdminUser(t, `admin-${randomUUID().slice(0, 8)}`);

    await (t.getService("collectionsHandler" as never) as CollectionsHandler)
      .getEntryService()
      .deleteEntries({ collectionName: PAGES, user: { id: admin } }, [
        first,
        second,
      ]);

    expect((await trashed(t, first)).label).toBe("One");
    expect((await trashed(t, second)).label).toBe("Two");
  });

  it("takes back the trash copy where a batch delete's item fails before its row goes", async () => {
    const t = await boot(dialect);
    const id = await make(t, PAGES, {
      title: "Stays",
      slug: "stays",
      meta: { note: "n" },
    });
    const admin = await superAdminUser(t, `fail-${randomUUID().slice(0, 8)}`);
    // The item fails after its copy is in the trash, before its row is removed.
    const groups = t.getService("fieldGroupDataService" as never) as {
      deleteComponentDataInTransaction(...args: unknown[]): Promise<unknown>;
    };
    vi.spyOn(groups, "deleteComponentDataInTransaction").mockRejectedValueOnce(
      new Error("the field groups are away")
    );

    await (t.getService("collectionsHandler" as never) as CollectionsHandler)
      .getEntryService()
      .deleteEntries({ collectionName: PAGES, user: { id: admin } }, [id]);

    expect(await read(t, PAGES, id)).toMatchObject({ title: "Stays" });
    expect(
      await t.adapter.select(TRASH_TABLE, {
        where: { and: [{ column: "itemId", op: "=", value: id }] },
      })
    ).toEqual([]);
  });

  it("erasing a staff account clears its id and name from what it trashed, and only its own", async () => {
    const t = await boot(dialect);
    const leaving = await superAdminUser(
      t,
      `leaving-${randomUUID().slice(0, 8)}`
    );
    const staying = await superAdminUser(
      t,
      `staying-${randomUUID().slice(0, 8)}`
    );
    const byLeaving = await make(t, PAGES, { title: "A", slug: "by-leaving" });
    const byStaying = await make(t, PAGES, { title: "B", slug: "by-staying" });
    await t.nextly.delete({
      collection: PAGES,
      id: byLeaving,
      user: { id: leaving, name: "Leaving Person" },
    } as never);
    await t.nextly.delete({
      collection: PAGES,
      id: byStaying,
      user: { id: staying, name: "Staying Person" },
    } as never);
    const who = async (id: string) => {
      const [row] = await t.adapter.select<Record<string, unknown>>(
        TRASH_TABLE,
        { where: { and: [{ column: "itemId", op: "=", value: id }] } }
      );
      return {
        kind: row.trashedByKind,
        id: row.trashedById,
        name: row.trashedByName,
      };
    };
    expect(await who(byLeaving)).toEqual({
      kind: "user",
      id: leaving,
      name: "Leaving Person",
    });

    await t.nextly.users.delete({ id: leaving });

    expect(await who(byLeaving)).toEqual({
      kind: "user",
      id: null,
      name: null,
    });
    expect(await who(byStaying)).toEqual({
      kind: "user",
      id: staying,
      name: "Staying Person",
    });
  });

  it("puts back pins and markers of readers still there, and none of a reader deleted since", async () => {
    const t = await boot(dialect);
    const id = await make(t, PAGES, { title: "Pinned", slug: "pinned" });
    const stays = await person(t, `stays-${randomUUID().slice(0, 8)}`);
    const leaves = await person(t, `leaves-${randomUUID().slice(0, 8)}`);
    await pinAndMarker(t, stays, id);
    await pinAndMarker(t, leaves, id);

    await t.nextly.delete({ collection: PAGES, id });
    expect(await readersOf(t, id)).toEqual({ pins: [], markers: [] });
    // The reader's account goes while the entry is in the trash.
    await t.adapter.delete("users", {
      and: [{ column: "id", op: "=", value: leaves }],
    });

    expect(await restoreOf(t, { id })).toMatchObject({
      restored: true,
    });
    expect(await readersOf(t, id)).toEqual({
      pins: [stays],
      markers: [stays],
    });
  });

  it("puts its field-group rows back, and never delivers a hidden field-group value", async () => {
    const t = await boot(dialect);
    await endpoint(t);
    const id = await make(t, PAGES, {
      title: "Grouped",
      slug: "grouped",
      meta: { note: "kept", token: "s3cret-token" },
    });
    await delivered(t);

    await t.nextly.delete({ collection: PAGES, id });
    const { stored } = await trashed(t, id);
    expect(JSON.stringify(stored.document)).not.toContain("s3cret-token");
    expect(await recorded(t, "entry.deleted", id)).toHaveLength(1);
    const atDelete = await delivered(t);
    if (DELIVERIES_DEPENDABLE(dialect)) {
      expect(
        atDelete.filter(e => e.type === "entry.deleted" && e.resource.id === id)
      ).toHaveLength(1);
    }

    await restoreOf(t, { id });

    expect(await read(t, PAGES, id)).toMatchObject({
      meta: expect.objectContaining({ note: "kept" }),
    });
    // What every delivery of the restore carries: marked, the hidden value
    // left out.
    const created = await recorded(t, "entry.created", id);
    const restoredEvent = created.filter(e => e.restoredFrom === "trash");
    expect(restoredEvent).toHaveLength(1);
    expect(JSON.stringify(restoredEvent[0])).not.toContain("s3cret-token");
    const atRestore = (await delivered(t)).filter(
      e => e.type === "entry.created" && e.resource.id === id
    );
    if (DELIVERIES_DEPENDABLE(dialect)) {
      expect(atRestore).toHaveLength(1);
      expect(atRestore[0].restoredFrom).toBe("trash");
    }
    expect(JSON.stringify(atRestore)).not.toContain("s3cret-token");
  });

  it("keeps a field named status as it was, on a collection without the publish lifecycle", async () => {
    const t = await boot(dialect);
    const id = await make(t, PLAIN, {
      title: "Own status",
      status: "published",
    });
    await t.nextly.delete({ collection: PLAIN, id });

    await restoreOf(t, { id });

    expect(await read(t, PLAIN, id)).toMatchObject({ status: "published" });
  });

  it("refuses, writing nothing, a stored column the table no longer has", async () => {
    const t = await boot(dialect);
    const id = await make(t, PAGES, { title: "Drifted", slug: "drifted" });
    await t.nextly.delete({ collection: PAGES, id });
    // As a field dropped since the delete leaves it: the kept row names a
    // column the table does not have.
    const [row] = await t.adapter.select<{ id: string; stored: unknown }>(
      TRASH_TABLE,
      { where: { and: [{ column: "itemId", op: "=", value: id }] } }
    );
    const stored = (
      typeof row.stored === "string" ? JSON.parse(row.stored) : row.stored
    ) as TrashedEntry;
    stored.tables[0].rows[0].gone_field = { t: "value", v: "x" };
    await t.adapter.update(
      TRASH_TABLE,
      { stored },
      { and: [{ column: "id", op: "=", value: row.id }] }
    );

    const refused = await restoreOf(t, { id }).then(
      () => "restored",
      (error: unknown) => (NextlyError.is(error) ? error.statusCode : error)
    );

    expect(refused).toBe(409);
    expect((await trashed(t, id)).label).toBe("Drifted");
    expect(
      await t.nextly
        .findByID({ collection: PAGES, id })
        .then(() => true)
        .catch(() => false)
    ).toBe(false);
  });

  it("puts back its pending edits and recovery points", async () => {
    const t = await boot(dialect);
    const id = await make(t, PAGES, { title: "Live", slug: "live" });
    const version = (isAutosave: boolean, body: string) => ({
      id: randomUUID(),
      scopeKind: "collection",
      scopeSlug: PAGES,
      entryId: id,
      versionNo: null,
      status: "draft",
      isAutosave,
      snapshot: JSON.stringify({ title: body }),
      label: null,
      locale: null,
      sourceVersionNo: null,
      createdBy: null,
      createdAt: new Date("2026-01-01T00:00:00Z"),
      updatedAt: new Date("2026-01-01T00:00:00Z"),
    });
    await t.adapter.insert(VERSIONS_TABLE, version(false, "pending edit"));
    await t.adapter.insert(VERSIONS_TABLE, version(true, "recovery point"));
    const kept = async () =>
      (
        await t.adapter.select<{ snapshot: unknown }>(VERSIONS_TABLE, {
          where: {
            and: [
              { column: "entryId", op: "=", value: id },
              { column: "versionNo", op: "IS NULL" },
            ],
          },
        })
      )
        .map(row => JSON.stringify(row.snapshot))
        .join(" ");

    await t.nextly.delete({ collection: PAGES, id });
    expect(await kept()).toBe("");

    await restoreOf(t, { id });

    expect(await kept()).toContain("pending edit");
    expect(await kept()).toContain("recovery point");
  });

  it("keeps the pending edits of an editor deleted since, and only their recovery points go", async () => {
    const t = await boot(dialect);
    const id = await make(t, PAGES, { title: "Live", slug: "edited" });
    const editor = await person(t, `editor-${randomUUID().slice(0, 8)}`);
    const version = (isAutosave: boolean, body: string) => ({
      id: randomUUID(),
      scopeKind: "collection",
      scopeSlug: PAGES,
      entryId: id,
      versionNo: null,
      status: "draft",
      isAutosave,
      snapshot: JSON.stringify({ title: body }),
      label: null,
      locale: null,
      sourceVersionNo: null,
      createdBy: editor,
      createdAt: new Date("2026-01-01T00:00:00Z"),
      updatedAt: new Date("2026-01-01T00:00:00Z"),
    });
    await t.adapter.insert(VERSIONS_TABLE, version(false, "pending edit"));
    await t.adapter.insert(VERSIONS_TABLE, version(true, "recovery point"));
    const kept = async () =>
      (
        await t.adapter.select<{ snapshot: unknown }>(VERSIONS_TABLE, {
          where: {
            and: [
              { column: "entryId", op: "=", value: id },
              { column: "versionNo", op: "IS NULL" },
            ],
          },
        })
      )
        .map(row => JSON.stringify(row.snapshot))
        .join(" ");

    await t.nextly.delete({ collection: PAGES, id });
    // The editor's account goes while the entry is in the trash.
    await t.adapter.delete("users", {
      and: [{ column: "id", op: "=", value: editor }],
    });
    await restoreOf(t, { id });

    expect(await kept()).toContain("pending edit");
    expect(await kept()).not.toContain("recovery point");
  });

  it("puts back each language's version counter, changer and change time as they were", async () => {
    const t = await boot(dialect);
    const id = await make(t, LNOTES, { title: "Eins" });
    for (const title of ["Zwei", "Drei"]) {
      await t.nextly.update({
        collection: LNOTES,
        id,
        data: { title, _overwrite: true },
      } as never);
    }
    const table = languageRevisionTable(
      t.adapter.dialect,
      `dc_${LNOTES}_locales`
    ) as Record<string, never>;
    const db = t.adapter.getDrizzle() as unknown as {
      select(): {
        from(table: unknown): {
          where(condition: unknown): Promise<Record<string, unknown>[]>;
        };
      };
    };
    const { eq } = await import("drizzle-orm");
    const counters = async () =>
      (await db.select().from(table).where(eq(table._parent, id))).map(row => ({
        locale: row._locale,
        revision: Number(row._revision),
        kind: row._changed_by_kind,
        by: row._changed_by_id,
        at: new Date(row._changed_at as string).getTime(),
      }));
    const before = await counters();
    expect(before.some(row => row.revision > 1)).toBe(true);

    await t.nextly.delete({ collection: LNOTES, id });
    await restoreOf(t, { id });

    expect(await counters()).toEqual(before);
  });

  it("asks again for a slug taken since, though its field does not say unique", async () => {
    const t = await boot(dialect);
    const id = await make(t, PAGES, { title: "First", slug: "same" });
    await t.nextly.delete({ collection: PAGES, id });
    await make(t, PAGES, { title: "Second", slug: "same" });

    expect(await restoreOf(t, { id })).toEqual({
      restored: false,
      conflicts: [{ field: "slug", value: "same" }],
    });
  });

  it("keeps a relation to a person who is still there, and refuses a restore naming both an id and a trash record", async () => {
    const t = await boot(dialect);
    const owner = await superAdminUser(t, `owner-${randomUUID().slice(0, 8)}`);
    const id = await make(t, PAGES, { title: "Owned", slug: "owned", owner });
    await t.nextly.delete({ collection: PAGES, id });
    const [record] = await t.adapter.select<{ id: string }>(TRASH_TABLE, {
      where: { and: [{ column: "itemId", op: "=", value: id }] },
    });

    const both = await restoreOf(t, { id, trashId: record.id }).then(
      () => "restored",
      (error: unknown) => (NextlyError.is(error) ? error.statusCode : error)
    );
    expect(both).toBe(400);

    const result = await restoreOf(t, { trashId: record.id });

    expect(result).toEqual({ restored: true, collection: PAGES, id });
    expect((await read(t, PAGES, id)).owner).toBe(owner);
  });

  it("puts back a Single's relation, and a translated relation, where they still hold nothing", async () => {
    const t = await boot(dialect);
    const id = await make(t, PAGES, { title: "Featured", slug: "featured" });
    await t.nextly.updateSingle({
      slug: FEATURED,
      data: { page: id, _overwrite: true },
    } as never);
    const note = await make(t, LNOTES, { title: "Note", page: id });

    await t.nextly.delete({ collection: PAGES, id });
    // What a foreign key set to `set null` leaves, on the Single's row and on
    // the translated relation's row per language.
    await t.adapter.update(
      `single_${FEATURED}`,
      { page: null },
      {
        and: [{ column: "page", op: "=", value: id }],
      }
    );
    await t.adapter.update(
      `dc_${LNOTES}_locales`,
      { page: null },
      {
        and: [{ column: "_parent", op: "=", value: note }],
      }
    );

    await restoreOf(t, { id });

    const [single] = await t.adapter.select<{ page: unknown }>(
      `single_${FEATURED}`,
      {}
    );
    expect(single.page).toBe(id);
    const [language] = await t.adapter.select<{ page: unknown }>(
      `dc_${LNOTES}_locales`,
      { where: { and: [{ column: "_parent", op: "=", value: note }] } }
    );
    expect(language.page).toBe(id);
  });

  it("puts a field group's relation back empty where its target was deleted since", async () => {
    const t = await boot(dialect);
    const badge = await make(t, TAGS, { title: "Badge" });
    const id = await make(t, PAGES, {
      title: "Badged",
      slug: "badged",
      meta: { note: "n", badge },
    });
    await t.nextly.delete({ collection: PAGES, id });
    await t.nextly.delete({ collection: TAGS, id: badge });
    await emptyOf(t, { collection: TAGS });

    const result = await restoreOf(t, { id });

    expect(result).toMatchObject({
      restored: true,
      notPutBack: { relationsCleared: ["badge"] },
    });
  });

  it("carries in its created event a field group's relation emptied where the restore emptied it", async () => {
    const t = await boot(dialect);
    await endpoint(t);
    const badge = await make(t, TAGS, { title: "Badge" });
    const id = await make(t, PAGES, {
      title: "Badged",
      slug: "badged-event",
      meta: { note: "n", badge },
    });
    await t.nextly.delete({ collection: PAGES, id });
    await t.nextly.delete({ collection: TAGS, id: badge });
    await emptyOf(t, { collection: TAGS });

    await restoreOf(t, { id });

    const [event] = (await recorded(t, "entry.created", id)).filter(
      e => e.restoredFrom === "trash"
    );
    const meta = (event.data as { meta?: Record<string, unknown> }).meta;
    expect(meta).toMatchObject({ note: "n" });
    expect(meta?.badge ?? null).toBeNull();
  });

  it("keeps in its created event a translated relation emptied in another language only", async () => {
    const t = await boot(dialect);
    await endpoint(t);
    const kept = await make(t, PAGES, { title: "Kept", slug: "kept-en" });
    const gone = await make(t, PAGES, { title: "Gone", slug: "gone-de" });
    const note = await make(t, LNOTES, { title: "Note", page: kept });
    await t.nextly.update({
      collection: LNOTES,
      id: note,
      locale: "de",
      data: { title: "Notiz", page: gone, _overwrite: true },
    } as never);
    await t.nextly.delete({ collection: LNOTES, id: note });
    await t.nextly.delete({ collection: PAGES, id: gone });
    await emptyOf(t, { collection: PAGES });

    const result = await restoreOf(t, { id: note });

    // Emptied in German, where its target is gone; English still holds it.
    expect(result).toMatchObject({
      restored: true,
      notPutBack: { relationsCleared: ["page"] },
    });
    const [event] = (await recorded(t, "entry.created", note)).filter(
      e => e.restoredFrom === "trash"
    );
    const page = (event.data as { page?: unknown }).page;
    expect(
      typeof page === "object" && page !== null
        ? String((page as { id: unknown }).id)
        : page
    ).toBe(kept);
  });

  it("leaves out a reference whose field is gone since, and an entry whose collection was made again", async () => {
    const t = await boot(dialect);
    const id = await make(t, PAGES, { title: "Kept", slug: "kept" });
    await make(t, NOTES, { title: "Points", page: id });
    await t.nextly.delete({ collection: PAGES, id });
    const [row] = await t.adapter.select<{ id: string; stored: unknown }>(
      TRASH_TABLE,
      { where: { and: [{ column: "itemId", op: "=", value: id }] } }
    );
    const stored = (
      typeof row.stored === "string" ? JSON.parse(row.stored) : row.stored
    ) as TrashedEntry;
    const save = (next: TrashedEntry) =>
      t.adapter.update(
        TRASH_TABLE,
        { stored: next },
        {
          and: [{ column: "id", op: "=", value: row.id }],
        }
      );

    // A collection made again under the slug has another registry id.
    await save({ ...stored, collectionId: "another-collection" });
    const refused = await restoreOf(t, { id }).then(
      () => "restored",
      (error: unknown) => (NextlyError.is(error) ? error.statusCode : error)
    );
    expect(refused).toBe(409);

    // The note's field renamed since: its kept reference names a field the
    // collection no longer has.
    const incoming = (stored.incoming ?? []).map(kept =>
      kept.source === undefined
        ? kept
        : { ...kept, source: { ...kept.source, field: "renamed_since" } }
    );
    expect(incoming.length).toBeGreaterThan(0);
    await save({ ...stored, incoming });

    const result = await restoreOf(t, { id });

    expect(result).toMatchObject({
      restored: true,
      notPutBack: { links: 1 },
    });
  });

  it("puts a relation back empty where its target was deleted since, and says so", async () => {
    const t = await boot(dialect);
    const tag = await make(t, TAGS, { title: "Gone" });
    const id = await make(t, PAGES, { title: "Tagged", slug: "tagged", tag });
    await t.nextly.delete({ collection: PAGES, id });
    await t.nextly.delete({ collection: TAGS, id: tag });
    await emptyOf(t, { collection: TAGS });

    const result = await restoreOf(t, { id });

    expect(result).toMatchObject({
      restored: true,
      notPutBack: { links: 0, relationsCleared: ["tag"] },
    });
    expect((await read(t, PAGES, id)).tag ?? null).toBeNull();
  });

  it("puts back other entries' relations to it where they still hold nothing, never over a later edit", async () => {
    const t = await boot(dialect);
    const id = await make(t, PAGES, { title: "Target", slug: "target" });
    const other = await make(t, PAGES, { title: "Other", slug: "other" });
    const cleared = await make(t, NOTES, { title: "Cleared", page: id });
    const edited = await make(t, NOTES, { title: "Edited", page: id });

    await t.nextly.delete({ collection: PAGES, id });
    // What a foreign key set to `set null` leaves, and a person's later
    // choice of another page.
    await t.adapter.update(
      `dc_${NOTES}`,
      { page: null },
      { and: [{ column: "id", op: "=", value: cleared }] }
    );
    await t.nextly.update({
      collection: NOTES,
      id: edited,
      data: { page: other, _overwrite: true },
    } as never);

    // The note edited since is left as it is, and counted.
    expect(await restoreOf(t, { id })).toMatchObject({
      restored: true,
      notPutBack: { links: 1 },
    });

    expect((await read(t, NOTES, cleared)).page).toBe(id);
    expect((await read(t, NOTES, edited)).page).toBe(other);
  });

  it("keeps and puts back relations whose column is named apart from their field", async () => {
    const t = await boot(dialect);
    const id = await make(t, PAGES, { title: "Lead", slug: "lead" });
    const note = await make(t, NOTES, { title: "Points", featuredPage: id });
    const translated = await make(t, LNOTES, { title: "Zeigt", mainPage: id });

    await t.nextly.delete({ collection: PAGES, id });
    const { stored } = await trashed(t, id);
    expect(stored.incoming).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          column: "featured_page",
          ids: [note],
          source: expect.objectContaining({ field: "featuredPage" }),
        }),
        expect.objectContaining({
          column: "main_page",
          source: expect.objectContaining({ field: "mainPage" }),
        }),
      ])
    );
    // What a foreign key set to `set null` leaves.
    await t.adapter.update(
      `dc_${NOTES}`,
      { featuredPage: null },
      {
        and: [{ column: "id", op: "=", value: note }],
      }
    );
    await t.adapter.update(
      `dc_${LNOTES}_locales`,
      { main_page: null },
      {
        and: [{ column: "_parent", op: "=", value: translated }],
      }
    );

    expect(await restoreOf(t, { id })).toMatchObject({ restored: true });
    expect((await read(t, NOTES, note)).featuredPage).toBe(id);
    const [language] = await t.adapter.select<{ main_page: unknown }>(
      `dc_${LNOTES}_locales`,
      { where: { and: [{ column: "_parent", op: "=", value: translated }] } }
    );
    expect(language.main_page).toBe(id);
  });

  it("clears and asks again by a field whose column is named apart from it", async () => {
    const t = await boot(dialect);
    const tag = await make(t, TAGS, { title: "Lead tag" });
    const id = await make(t, PAGES, {
      title: "Coded",
      slug: "coded",
      leadTag: tag,
      shortCode: "sc-1",
    });
    await t.nextly.delete({ collection: PAGES, id });
    await t.nextly.delete({ collection: TAGS, id: tag });
    await emptyOf(t, { collection: TAGS });
    const other = await make(t, PAGES, {
      title: "Took it",
      slug: "took",
      shortCode: "sc-1",
    });

    expect(await restoreOf(t, { id })).toEqual({
      restored: false,
      conflicts: [{ field: "shortCode", value: "sc-1" }],
    });
    // Freed on the entry that took it.
    await t.nextly.update({
      collection: PAGES,
      id: other,
      data: { shortCode: "sc-2", _overwrite: true },
    } as never);
    expect(await restoreOf(t, { id })).toMatchObject({
      restored: true,
      notPutBack: { relationsCleared: ["leadTag"] },
    });
    const back = await read(t, PAGES, id);
    expect(back.shortCode).toBe("sc-1");
    expect(back.leadTag ?? null).toBeNull();
  });

  it("keeps and puts back a relation to it held inside another entry's field group", async () => {
    const t = await boot(dialect);
    const id = await make(t, PAGES, { title: "Linked", slug: "linked" });
    const note = await make(t, NOTES, {
      title: "Has links",
      links: { relatedPage: id },
    });
    // The group's table, as its registry names it.
    const group = (await (
      t.getService("fieldGroupRegistryService" as never) as {
        getComponentBySlug(slug: string): Promise<{ tableName: string } | null>;
      }
    ).getComponentBySlug(LINKS)) as { tableName: string };
    await t.nextly.delete({ collection: PAGES, id });
    const { stored } = await trashed(t, id);
    expect(stored.incoming).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          table: group.tableName,
          column: "related_page",
          source: { kind: "fieldGroup", slug: LINKS, field: "relatedPage" },
        }),
      ])
    );
    // What a foreign key set to `set null` leaves.
    await t.adapter.update(
      group.tableName,
      { relatedPage: null },
      {
        and: [{ column: "relatedPage", op: "=", value: id }],
      }
    );

    expect(await restoreOf(t, { id })).toMatchObject({ restored: true });
    const back = (await read(t, NOTES, note)).links as Record<string, unknown>;
    expect(back.relatedPage).toBe(id);
  });

  it("empties a translated relation to a target deleted since in the restore's event too", async () => {
    const t = await boot(dialect);
    const page = await make(t, PAGES, { title: "Gone", slug: "gone" });
    const id = await make(t, LNOTES, { title: "Points", page });
    await t.nextly.delete({ collection: LNOTES, id });
    await t.nextly.delete({ collection: PAGES, id: page });
    await emptyOf(t, { collection: PAGES });

    expect(await restoreOf(t, { id })).toMatchObject({
      restored: true,
      notPutBack: { relationsCleared: ["page"] },
    });

    const [event] = (await recorded(t, "entry.created", id)).filter(
      e => e.restoredFrom === "trash"
    );
    const document = (event.data.document ?? event.data) as Record<
      string,
      unknown
    >;
    expect(document.page ?? null).toBeNull();
  });

  it("asks again for a unique field-group value taken since, and restores once it is free", async () => {
    const t = await boot(dialect);
    const id = await make(t, PAGES, {
      title: "Coded group",
      slug: "coded-group",
      meta: { note: "n", code: "m-1" },
    });
    await t.nextly.delete({ collection: PAGES, id });
    const other = await make(t, PAGES, {
      title: "Took the code",
      slug: "took-code",
      meta: { code: "m-1" },
    });

    // The group's text is kept per language on this site.
    expect(await restoreOf(t, { id })).toEqual({
      restored: false,
      conflicts: [{ field: "meta.code", locale: "en" }],
    });
    await t.nextly.update({
      collection: PAGES,
      id: other,
      data: { meta: { code: "m-2" }, _overwrite: true },
    } as never);
    expect(await restoreOf(t, { id })).toMatchObject({ restored: true });
    expect((await read(t, PAGES, id)).meta).toMatchObject({
      note: "n",
      code: "m-1",
    });
  });

  it("invalidates the cached reads of the other entries a restore writes back into", async () => {
    const t = await boot(dialect);
    const id = await make(t, PAGES, { title: "Cited", slug: "cited" });
    const direct = await make(t, NOTES, { title: "Direct", page: id });
    const grouped = await make(t, NOTES, {
      title: "Grouped",
      links: { relatedPage: id },
    });
    await t.nextly.delete({ collection: PAGES, id });
    const revalidator = container.get<CacheRevalidator>("cacheRevalidator");
    const flush = vi.spyOn(revalidator, "flush");

    try {
      await restoreOf(t, { id });
      const tags = flush.mock.calls.flatMap(call =>
        (call[0] as { tags: string[] }[]).flatMap(intent => intent.tags)
      );
      expect(tags).toContain(`nextly:${NOTES}:id:${direct}`);
      expect(tags).toContain(`nextly:${NOTES}:id:${grouped}`);
    } finally {
      flush.mockRestore();
    }
  });

  it("invalidates the cached reads of an entry it writes back into, where a field group that held it has no table now", async () => {
    const t = await boot(dialect);
    const id = await make(t, PAGES, { title: "Cited", slug: "cited" });
    const direct = await make(t, NOTES, { title: "Direct", page: id });
    await make(t, NOTES, { title: "Grouped", links: { relatedPage: id } });
    await t.nextly.delete({ collection: PAGES, id });
    // What removing the field group leaves: the table the reference to the
    // entry was kept from is gone.
    const [row] = await t.adapter.select<{ id: string; stored: unknown }>(
      TRASH_TABLE,
      { where: { and: [{ column: "itemId", op: "=", value: id }] } }
    );
    const stored = (
      typeof row.stored === "string" ? JSON.parse(row.stored) : row.stored
    ) as TrashedEntry;
    expect(
      (stored.incoming ?? []).filter(kept => kept.source?.kind === "fieldGroup")
    ).toHaveLength(1);
    await t.adapter.update(
      TRASH_TABLE,
      {
        stored: {
          ...stored,
          incoming: (stored.incoming ?? []).map(kept =>
            kept.source?.kind === "fieldGroup"
              ? { ...kept, table: `${kept.table}_gone` }
              : kept
          ),
        },
      },
      { and: [{ column: "id", op: "=", value: row.id }] }
    );
    const revalidator = container.get<CacheRevalidator>("cacheRevalidator");
    const flush = vi.spyOn(revalidator, "flush");

    try {
      expect(await restoreOf(t, { id })).toMatchObject({ restored: true });
      const tags = flush.mock.calls.flatMap(call =>
        (call[0] as { tags: string[] }[]).flatMap(intent => intent.tags)
      );
      expect(tags).toContain(`nextly:${NOTES}:id:${direct}`);
    } finally {
      flush.mockRestore();
    }
  });

  it("restores a translated slug another entry has in its language, as a create would allow, when its field does not say unique", async () => {
    const t = await boot(dialect);
    const id = await make(t, ARTICLES, { title: "First", slug: "shared" });
    await t.nextly.delete({ collection: ARTICLES, id });
    // A create may give a second entry the same slug in this language.
    await make(t, ARTICLES, { title: "Second", slug: "shared" });

    expect(await restoreOf(t, { id })).toMatchObject({ restored: true });
  });

  it("asks again for a translated unique value of two words taken since in its language", async () => {
    const t = await boot(dialect);
    const id = await make(t, ARTICLES, {
      title: "First",
      slug: "first",
      externalCode: "ec-1",
    });
    await t.nextly.delete({ collection: ARTICLES, id });
    const other = await make(t, ARTICLES, {
      title: "Second",
      slug: "second",
      externalCode: "ec-1",
    });

    // Asked by the field's name, though its row per language keeps it in
    // `external_code`; nothing is written, so no unique index refuses it.
    expect(await restoreOf(t, { id })).toEqual({
      restored: false,
      conflicts: [{ field: "externalCode", value: "ec-1", locale: "en" }],
    });
    await t.nextly.update({
      collection: ARTICLES,
      id: other,
      data: { externalCode: "ec-2", _overwrite: true },
    } as never);
    expect(await restoreOf(t, { id })).toMatchObject({ restored: true });
  });

  it("empties a translated relation of two words whose target was deleted since", async () => {
    const t = await boot(dialect);
    const page = await make(t, PAGES, { title: "Gone", slug: "gone-main" });
    const id = await make(t, LNOTES, { title: "Points", mainPage: page });
    await t.nextly.delete({ collection: LNOTES, id });
    await t.nextly.delete({ collection: PAGES, id: page });
    await emptyOf(t, { collection: PAGES });

    // Its row per language keeps it in `main_page`, and names it by the field.
    expect(await restoreOf(t, { id })).toMatchObject({
      restored: true,
      notPutBack: { relationsCleared: ["mainPage"] },
    });
    const [language] = await t.adapter.select<{ main_page: unknown }>(
      `dc_${LNOTES}_locales`,
      { where: { and: [{ column: "_parent", op: "=", value: id }] } }
    );
    expect(language.main_page ?? null).toBeNull();
  });

  it("names a nested group's field by its whole path", async () => {
    const t = await boot(dialect);
    const id = await make(t, NESTED, {
      title: "Nested",
      shell: { core: { code: "n-1" } },
    });
    await t.nextly.delete({ collection: NESTED, id });
    await make(t, NESTED, {
      title: "Took it",
      shell: { core: { code: "n-1" } },
    });

    expect(await restoreOf(t, { id })).toEqual({
      restored: false,
      conflicts: [{ field: "shell.core.code", locale: "en" }],
    });
  });

  it("names a repeatable group's taken field by its path", async () => {
    const t = await boot(dialect);
    const id = await make(t, NESTED, {
      title: "Rows",
      lines: [{ code: "r-1" }],
    });
    await t.nextly.delete({ collection: NESTED, id });
    await make(t, NESTED, { title: "Took it", lines: [{ code: "r-1" }] });

    expect(await restoreOf(t, { id })).toEqual({
      restored: false,
      conflicts: [{ field: "lines.code", locale: "en" }],
    });
  });

  it("refuses, writing nothing, a field group kept under a field renamed since", async () => {
    const t = await boot(dialect);
    const id = await make(t, PAGES, {
      title: "Grouped",
      slug: "renamed-group",
      meta: { note: "kept" },
    });
    await t.nextly.delete({ collection: PAGES, id });
    const [row] = await t.adapter.select<{ id: string; stored: unknown }>(
      TRASH_TABLE,
      { where: { and: [{ column: "itemId", op: "=", value: id }] } }
    );
    const stored = (
      typeof row.stored === "string" ? JSON.parse(row.stored) : row.stored
    ) as TrashedEntry;
    // The group's field renamed since: its kept rows name the old field.
    await t.adapter.update(
      TRASH_TABLE,
      {
        stored: {
          ...stored,
          tables: stored.tables.map(kept => ({
            ...kept,
            rows: kept.rows.map(kept_row =>
              "_parent_field" in kept_row
                ? {
                    ...kept_row,
                    _parent_field: { t: "value", v: "metaBefore" },
                  }
                : kept_row
            ),
          })),
        },
      },
      { and: [{ column: "id", op: "=", value: row.id }] }
    );

    // What a restore would do (a dry run) is refused as the restore is.
    const refusalOf = (error: unknown) =>
      NextlyError.is(error)
        ? {
            code: error.code,
            status: error.statusCode,
            message: error.publicMessage,
            reason: error.logContext?.reason,
          }
        : error;
    const described = await t.nextly.trash
      .restore({ id, describe: true })
      .then(() => undefined, refusalOf);
    const refused = await restoreOf(t, { id }).then(() => undefined, refusalOf);

    expect(refused).toMatchObject({
      status: 409,
      // Which field to bring back, and until when that helps.
      message: expect.stringMatching(
        /Declare "metaBefore" with that field group again.*removed for good 30 days after the delete\.$/
      ) as string,
    });
    expect(described).toEqual(refused);
    expect((await trashed(t, id)).stored.tables.length).toBeGreaterThan(0);
  });

  it("refuses, writing nothing, more than one kept row of a field group in a slot that holds one now", async () => {
    const t = await boot(dialect);
    const id = await make(t, PAGES, {
      title: "Grouped",
      slug: "two-in-one-slot",
      meta: { note: "kept" },
    });
    await t.nextly.delete({ collection: PAGES, id });
    const [row] = await t.adapter.select<{ id: string; stored: unknown }>(
      TRASH_TABLE,
      { where: { and: [{ column: "itemId", op: "=", value: id }] } }
    );
    const stored = (
      typeof row.stored === "string" ? JSON.parse(row.stored) : row.stored
    ) as TrashedEntry;
    // Kept while `meta` held a list of the group, made one group since: two
    // rows under one parent and field, of which a read of the slot shows one.
    await t.adapter.update(
      TRASH_TABLE,
      {
        stored: {
          ...stored,
          tables: stored.tables.map(kept => {
            const grouped = kept.rows.find(
              keptRow => "_parent_field" in keptRow
            );
            return grouped === undefined
              ? kept
              : {
                  ...kept,
                  rows: [
                    ...kept.rows,
                    { ...grouped, id: { t: "value", v: randomUUID() } },
                  ],
                };
          }),
        },
      },
      { and: [{ column: "id", op: "=", value: row.id }] }
    );

    const refused = await restoreOf(t, { id }).then(
      () => undefined,
      (error: unknown) =>
        NextlyError.is(error)
          ? { status: error.statusCode, message: error.publicMessage }
          : error
    );

    expect(refused).toMatchObject({
      status: 409,
      message: expect.stringContaining(
        "Let the field hold a list again, then restore the entry."
      ) as string,
    });
    expect((await trashed(t, id)).stored.tables.length).toBeGreaterThan(0);
  });

  it("refuses, writing nothing, a field group kept under a field that holds no such group now", async () => {
    const t = await boot(dialect);
    const id = await make(t, PAGES, {
      title: "Grouped",
      slug: "now-text",
      meta: { note: "kept" },
    });
    await t.nextly.delete({ collection: PAGES, id });
    const [row] = await t.adapter.select<{ id: string; stored: unknown }>(
      TRASH_TABLE,
      { where: { and: [{ column: "itemId", op: "=", value: id }] } }
    );
    const stored = (
      typeof row.stored === "string" ? JSON.parse(row.stored) : row.stored
    ) as TrashedEntry;
    // The group's field turned into a text field of that name since.
    await t.adapter.update(
      TRASH_TABLE,
      {
        stored: {
          ...stored,
          tables: stored.tables.map(kept => ({
            ...kept,
            rows: kept.rows.map(kept_row =>
              "_parent_field" in kept_row
                ? {
                    ...kept_row,
                    _parent_field: { t: "value", v: "slug" },
                  }
                : kept_row
            ),
          })),
        },
      },
      { and: [{ column: "id", op: "=", value: row.id }] }
    );

    const refused = await restoreOf(t, { id }).then(
      () => undefined,
      (error: unknown) => (NextlyError.is(error) ? error.statusCode : error)
    );

    expect(refused).toBe(409);
    expect((await trashed(t, id)).stored.tables.length).toBeGreaterThan(0);
  });

  it("counts a listed relation's target deleted since as not put back", async () => {
    const t = await boot(dialect);
    const tag = await make(t, TAGS, { title: "Listed" });
    const kept = await make(t, TAGS, { title: "Still here" });
    const id = await make(t, PAGES, {
      title: "Lists",
      slug: "lists",
      related: [tag, kept],
    });
    await t.nextly.delete({ collection: PAGES, id });
    await t.nextly.delete({ collection: TAGS, id: tag });
    await emptyOf(t, { collection: TAGS });

    expect(await restoreOf(t, { id })).toMatchObject({
      restored: true,
      notPutBack: { links: 1 },
    });
  });

  it("counts a translated list of two words' target deleted since as not put back", async () => {
    const t = await boot(dialect);
    const gone = await make(t, PAGES, { title: "Gone", slug: "gone-listed" });
    const kept = await make(t, PAGES, { title: "Kept", slug: "kept-listed" });
    const id = await make(t, LNOTES, { title: "Lists", seeAlso: [gone, kept] });
    await t.nextly.delete({ collection: LNOTES, id });
    await t.nextly.delete({ collection: PAGES, id: gone });
    await emptyOf(t, { collection: PAGES });

    // Its row per language keeps the list in `see_also`.
    expect(await restoreOf(t, { id })).toMatchObject({
      restored: true,
      notPutBack: { links: 1 },
    });
  });

  it("strips from the restore's event a group value made hidden since the delete", async () => {
    const t = await boot(dialect);
    await endpoint(t);
    const id = await make(t, PAGES, {
      title: "Hidden since",
      slug: "hidden-since",
      meta: { note: "now-hidden" },
    });
    await t.nextly.delete({ collection: PAGES, id });
    // The group's `note` is made hidden while the entry is in the trash.
    const registry = t.getService("fieldGroupRegistryService" as never) as {
      getAllComponents(): Promise<
        { slug: string; fields?: Record<string, unknown>[] }[]
      >;
    };
    const all = await registry.getAllComponents();
    const meta = all.find(group => group.slug === META);
    vi.spyOn(registry, "getAllComponents").mockResolvedValue(
      all.map(group =>
        group === meta
          ? {
              ...group,
              fields: (group.fields ?? []).map(field =>
                field.name === "note"
                  ? {
                      ...field,
                      admin: { ...(field.admin as object), hidden: true },
                    }
                  : field
              ),
            }
          : group
      )
    );

    await restoreOf(t, { id });

    const [event] = (await recorded(t, "entry.created", id)).filter(
      e => e.restoredFrom === "trash"
    );
    expect(JSON.stringify(event)).not.toContain("now-hidden");
  });

  it("refuses, writing nothing, a restore whose rows per language have no table now", async () => {
    const t = await boot(dialect);
    const id = await make(t, PAGES, {
      title: "Translated",
      slug: "translated",
    });
    await t.nextly.delete({ collection: PAGES, id });
    const [row] = await t.adapter.select<{ id: string; stored: unknown }>(
      TRASH_TABLE,
      { where: { and: [{ column: "itemId", op: "=", value: id }] } }
    );
    const stored = (
      typeof row.stored === "string" ? JSON.parse(row.stored) : row.stored
    ) as TrashedEntry;
    // What turning translations off leaves: the table of rows per language
    // the entry was kept from is gone.
    await t.adapter.update(
      TRASH_TABLE,
      {
        stored: {
          ...stored,
          tables: stored.tables.map(kept =>
            kept.table === `dc_${PAGES}_locales`
              ? { ...kept, table: `dc_${PAGES}_gone_locales` }
              : kept
          ),
        },
      },
      { and: [{ column: "id", op: "=", value: row.id }] }
    );

    const refused = await restoreOf(t, { id }).then(
      () => undefined,
      (error: unknown) => (NextlyError.is(error) ? error.statusCode : error)
    );

    expect(refused).toBe(409);
    expect(
      await t.adapter.select(`dc_${PAGES}`, {
        where: { and: [{ column: "id", op: "=", value: id }] },
      })
    ).toEqual([]);
    expect((await trashed(t, id)).stored.tables.length).toBeGreaterThan(0);
  });

  it("counts, rather than fails on, a reference whose column moved since", async () => {
    const t = await boot(dialect);
    const id = await make(t, PAGES, { title: "Moved", slug: "moved" });
    const note = await make(t, NOTES, { title: "Points", page: id });
    await t.nextly.delete({ collection: PAGES, id });
    const [row] = await t.adapter.select<{ id: string; stored: unknown }>(
      TRASH_TABLE,
      { where: { and: [{ column: "itemId", op: "=", value: id }] } }
    );
    const stored = (
      typeof row.stored === "string" ? JSON.parse(row.stored) : row.stored
    ) as TrashedEntry;
    // As kept when the relation was translated, and made shared since: the
    // rows per language no longer have its column.
    await t.adapter.update(
      TRASH_TABLE,
      {
        stored: {
          ...stored,
          incoming: (stored.incoming ?? []).map(kept =>
            kept.kind === "column" && kept.column === "page"
              ? {
                  ...kept,
                  ids: [],
                  languageRows: [{ parent: note, locale: "en" }],
                }
              : kept
          ),
        },
      },
      { and: [{ column: "id", op: "=", value: row.id }] }
    );

    expect(await restoreOf(t, { id })).toMatchObject({
      restored: true,
      notPutBack: { links: 1 },
    });
  });

  it("restores where a field group's rows per language were left behind by the delete", async () => {
    const t = await boot(dialect);
    const id = await make(t, PAGES, {
      title: "Left behind",
      slug: "left-behind",
      meta: { note: "kept" },
    });
    await t.nextly.delete({ collection: PAGES, id });
    const { stored } = await trashed(t, id);
    // What a group cleanup that failed at the delete leaves: the group's row
    // and its rows per language, still there.
    const plain = (kept: Record<string, { t: string; v: unknown }>) =>
      Object.fromEntries(
        Object.entries(kept).map(([key, value]) => [
          key,
          value.t === "date" ? new Date(String(value.v)) : value.v,
        ])
      );
    for (const kept of stored.tables) {
      if (!kept.table.startsWith("fg_")) continue;
      for (const keptRow of kept.rows) {
        await t.adapter.insert(
          kept.table,
          plain(keptRow as Record<string, { t: string; v: unknown }>)
        );
      }
    }

    expect(await restoreOf(t, { id })).toMatchObject({ restored: true });
    expect((await read(t, PAGES, id)).meta).toMatchObject({ note: "kept" });
  });

  it("never shows a title or a taken value behind a field read rule", async () => {
    const t = await boot(dialect);
    const id = await make(t, PRIVATE, { title: "Secret title", slug: "hid" });
    await t.nextly.delete({ collection: PRIVATE, id });
    await make(t, PRIVATE, { title: "Another", slug: "hid" });

    expect((await trashed(t, id)).label).toBeNull();
    const listed = await t.nextly.trash.list({ collection: PRIVATE });
    expect(JSON.stringify(listed.items)).not.toContain("Secret title");
    expect(await restoreOf(t, { id })).toEqual({
      restored: false,
      conflicts: [{ field: "slug" }],
    });
  });

  it("never shows a hidden title, or a hidden value taken since", async () => {
    const t = await boot(dialect);
    const id = await make(t, SECRET, {
      title: "Hidden title",
      slug: "hidden-slug",
    });
    await t.nextly.delete({ collection: SECRET, id });
    await make(t, SECRET, { title: "Another", slug: "hidden-slug" });

    expect((await trashed(t, id)).label).toBeNull();
    const listed = JSON.stringify(
      (await t.nextly.trash.list({ collection: SECRET })).items
    );
    expect(listed).not.toContain("Hidden title");
    expect(listed).not.toContain("hidden-slug");
    expect(await restoreOf(t, { id })).toEqual({
      restored: false,
      conflicts: [{ field: "slug" }],
    });
  });

  it("never answers a password value taken since", async () => {
    const t = await boot(dialect);
    const id = await make(t, SECRET, {
      slug: "pin-one",
      pin: "first-pin-1234",
    });
    const [kept] = await t.adapter.select<{ pin: string }>(`dc_${SECRET}`, {
      where: { and: [{ column: "id", op: "=", value: id }] },
    });
    await t.nextly.delete({ collection: SECRET, id });
    const other = await make(t, SECRET, {
      slug: "pin-two",
      pin: "second-pin-5678",
    });
    // Each hash is salted, so no write through the API gives two rows one
    // value: the other row takes the kept hash directly, as a copied row would.
    await t.adapter.update(
      `dc_${SECRET}`,
      { pin: kept.pin },
      { and: [{ column: "id", op: "=", value: other }] }
    );

    const answer = await restoreOf(t, { id });

    expect(answer).toEqual({ restored: false, conflicts: [{ field: "pin" }] });
    expect(JSON.stringify(answer)).not.toContain(kept.pin);
  });
});

describe.each(getConfiguredTestDialects())("many-to-many on %s", dialect => {
  const BTAGS = "trashref_btags";
  const BPOSTS = "trashref_bposts";

  /**
   * Two Schema Builder collections, posts linking tags through a junction,
   * made as development makes them; a tag, and a post linking it.
   */
  async function linked() {
    const t = await createTestNextly({ dialect });
    current = t;
    const handler = t.getService("collectionsHandler" as never) as unknown as {
      createCollection(data: Record<string, unknown>): Promise<{
        success: boolean;
      }>;
    };
    vi.stubEnv("NODE_ENV", "development");
    try {
      const made = [
        await handler.createCollection({
          name: BTAGS,
          label: "Tag",
          fields: [{ name: "label", type: "text" }],
        }),
        await handler.createCollection({
          name: BPOSTS,
          label: "Post",
          fields: [
            {
              name: "tags",
              type: "relationship",
              options: { relationType: "manyToMany", target: BTAGS },
            },
          ],
        }),
      ];
      expect(made.map(result => result.success)).toEqual([true, true]);
    } finally {
      vi.unstubAllEnvs();
    }
    const tag = String(
      (await t.nextly.create({ collection: BTAGS, data: { label: "kept" } }))
        .item.id
    );
    const post = String(
      (await t.nextly.create({ collection: BPOSTS, data: { tags: [tag] } }))
        .item.id
    );
    return { t, tag, post };
  }

  /** The ids of the tags `post` links, as a read gives them. */
  async function tagsOf(t: TestNextly, post: string): Promise<string[]> {
    const read = (await t.nextly.findByID({
      collection: BPOSTS,
      id: post,
      depth: 0,
    })) as unknown as { tags?: unknown[] };
    return (read.tags ?? []).map(tag =>
      typeof tag === "object" && tag !== null
        ? String((tag as { id: unknown }).id)
        : String(tag)
    );
  }

  it("puts back another entry's many-to-many link to the restored entry", async () => {
    const { t, tag, post } = await linked();
    expect(await tagsOf(t, post)).toEqual([tag]);

    // The junction's key removes the post's link with the tag.
    await t.nextly.delete({ collection: BTAGS, id: tag });
    expect(await tagsOf(t, post)).toEqual([]);

    await restoreOf(t, { id: tag });

    expect(await tagsOf(t, post)).toEqual([tag]);
  });

  it("leaves another entry's links as an editor set them while the entry was in the trash, and counts the one not put back", async () => {
    const { t, tag, post } = await linked();
    const other = String(
      (await t.nextly.create({ collection: BTAGS, data: { label: "other" } }))
        .item.id
    );
    await t.nextly.delete({ collection: BTAGS, id: tag });
    // The post's tags replaced while the tag was in the trash.
    await t.nextly.update({
      collection: BPOSTS,
      id: post,
      data: { tags: [other], _overwrite: true },
    } as never);

    const result = await restoreOf(t, { id: tag });

    expect(await tagsOf(t, post)).toEqual([other]);
    expect(result).toMatchObject({ restored: true, notPutBack: { links: 1 } });
  });

  it("puts back the restored entry's own many-to-many links", async () => {
    const { t, tag, post } = await linked();

    await t.nextly.delete({ collection: BPOSTS, id: post });
    await restoreOf(t, { id: post });

    expect(await tagsOf(t, post)).toEqual([tag]);
  });

  it("leaves out of the restored entry's created event a many-to-many link to a target deleted meanwhile, as from its junction", async () => {
    const { t, tag, post } = await linked();
    await endpoint(t);
    const other = String(
      (await t.nextly.create({ collection: BTAGS, data: { label: "other" } }))
        .item.id
    );
    await t.nextly.update({
      collection: BPOSTS,
      id: post,
      data: { tags: [tag, other], _overwrite: true },
    } as never);
    await t.nextly.delete({ collection: BPOSTS, id: post });
    await t.nextly.delete({ collection: BTAGS, id: tag });
    await emptyOf(t, { collection: BTAGS });

    await restoreOf(t, { id: post });

    expect(await tagsOf(t, post)).toEqual([other]);
    const [event] = (await recorded(t, "entry.created", post)).filter(
      e => e.restoredFrom === "trash"
    );
    const sent = ((event.data as { tags?: unknown[] }).tags ?? []).map(each =>
      typeof each === "object" && each !== null
        ? String((each as { id: unknown }).id)
        : String(each)
    );
    expect(sent).toEqual([other]);
  });
});

describe.each(getConfiguredTestDialects())(
  "a referring collection renamed since, on %s",
  dialect => {
    const RTAGS = "trashref_rtags";
    const RPOSTS = "trashref_rposts";
    const RENAMED = "trashref_rjournal";

    /**
     * Two Schema Builder collections, made as development makes them: posts
     * with a relation to one tag, kept in a column of the post's row; a tag,
     * and a post pointing at it.
     */
    async function pointing() {
      const t = await createTestNextly({ dialect });
      current = t;
      const handler = t.getService(
        "collectionsHandler" as never
      ) as unknown as {
        createCollection(data: Record<string, unknown>): Promise<{
          success: boolean;
        }>;
      };
      vi.stubEnv("NODE_ENV", "development");
      try {
        const made = [
          await handler.createCollection({
            name: RTAGS,
            label: "Tag",
            fields: [{ name: "label", type: "text" }],
          }),
          await handler.createCollection({
            name: RPOSTS,
            label: "Post",
            fields: [
              {
                name: "tag",
                type: "relationship",
                options: { relationType: "manyToOne", target: RTAGS },
              },
            ],
          }),
        ];
        expect(made.map(result => result.success)).toEqual([true, true]);
      } finally {
        vi.unstubAllEnvs();
      }
      const tag = String(
        (await t.nextly.create({ collection: RTAGS, data: { label: "kept" } }))
          .item.id
      );
      const post = String(
        (await t.nextly.create({ collection: RPOSTS, data: { tag } })).item.id
      );
      return { t, tag, post };
    }

    /** The tag `post` points at, read from the collection as it is named now. */
    async function tagOf(
      t: TestNextly,
      collection: string,
      post: string
    ): Promise<unknown> {
      const read = (await t.nextly.findByID({
        collection,
        id: post,
        depth: 0,
      })) as unknown as { tag?: unknown };
      const tag = read.tag;
      return typeof tag === "object" && tag !== null
        ? String((tag as { id: unknown }).id)
        : (tag ?? null);
    }

    it("puts back the reference of a post whose collection was renamed while the tag was in the trash", async () => {
      const { t, tag, post } = await pointing();
      await t.nextly.delete({ collection: RTAGS, id: tag });
      expect(await tagOf(t, RPOSTS, post)).toBeNull();

      // The posts' collection renamed in the Schema Builder: its registry
      // row keeps its id and its table, and takes the new slug, so the
      // reference the trash kept is found by that id, not by the slug it had.
      await new DynamicCollectionRegistryService(
        t.adapter,
        SILENT
      ).updateCollectionMetadata(RPOSTS, { slug: RENAMED });

      expect(await restoreOf(t, { id: tag })).toMatchObject({
        restored: true,
      });
      expect(await tagOf(t, RENAMED, post)).toBe(tag);
    });

    it("invalidates the post's cached reads under the name its collection has now", async () => {
      const { t, tag, post } = await pointing();
      await t.nextly.delete({ collection: RTAGS, id: tag });
      await new DynamicCollectionRegistryService(
        t.adapter,
        SILENT
      ).updateCollectionMetadata(RPOSTS, { slug: RENAMED });
      // A read of the post under its collection's new name, cached with the
      // reference empty, is what the restore must invalidate.
      expect(await tagOf(t, RENAMED, post)).toBeNull();
      const revalidator = container.get<CacheRevalidator>("cacheRevalidator");
      const flush = vi.spyOn(revalidator, "flush");

      try {
        expect(await restoreOf(t, { id: tag })).toMatchObject({
          restored: true,
        });
        const tags = flush.mock.calls.flatMap(call =>
          (call[0] as { tags: string[] }[]).flatMap(intent => intent.tags)
        );
        expect(tags).toContain(`nextly:${RENAMED}:id:${post}`);
        expect(tags).not.toContain(`nextly:${RPOSTS}:id:${post}`);
      } finally {
        flush.mockRestore();
      }
    });
  }
);

describe.each(getConfiguredTestDialects())(
  "an entry that relates to itself, on %s",
  dialect => {
    const SELF = "trashref_self";
    const SELFREQ = "trashref_selfreq";

    async function bootSelf(): Promise<TestNextly> {
      current = await createTestNextly({
        dialect,
        collections: [
          defineCollection({
            slug: SELF,
            fields: [
              text({ name: "title" }),
              relationship({ name: "parent", relationTo: SELF }),
            ],
          }),
          defineCollection({
            slug: SELFREQ,
            // An entry may be made under an id of its own choosing, so the
            // first one can hold itself in its required relation.
            db: { allowIdOnCreate: true },
            fields: [
              text({ name: "title" }),
              relationship({
                name: "parent",
                relationTo: SELFREQ,
                required: true,
              }),
            ],
          }),
        ],
      });
      return current;
    }

    /** The id a relation read at depth 0 holds, or null. */
    const idOf = (value: unknown): string | null =>
      typeof value === "object" && value !== null
        ? String((value as { id: unknown }).id)
        : value === null || value === undefined
          ? null
          : String(value);

    it("puts back an optional relation to itself, counts nothing as not put back, and its created event carries it", async () => {
      const t = await bootSelf();
      await endpoint(t);
      const id = await make(t, SELF, { title: "Own parent" });
      await t.nextly.update({
        collection: SELF,
        id,
        data: { parent: id, _overwrite: true },
      } as never);
      await t.nextly.delete({ collection: SELF, id });

      const result = await restoreOf(t, { id });

      expect(result).toMatchObject({ restored: true });
      expect(result).not.toHaveProperty("notPutBack");
      expect(idOf((await read(t, SELF, id)).parent)).toBe(id);
      const restoredEvent = (await recorded(t, "entry.created", id)).filter(
        e => e.restoredFrom === "trash"
      );
      expect(restoredEvent).toHaveLength(1);
      expect(
        idOf((restoredEvent[0].data as Record<string, unknown>).parent)
      ).toBe(id);
    });

    it("restores an entry whose required relation points at itself", async () => {
      const t = await bootSelf();
      // Made under an id of its own choosing, pointing at itself: a required
      // relation in a collection with no other entry has nothing else to hold.
      const id = randomUUID();
      expect(
        await make(t, SELFREQ, { id, title: "Own parent", parent: id })
      ).toBe(id);
      await t.nextly.delete({ collection: SELFREQ, id });

      expect(await restoreOf(t, { id })).toMatchObject({ restored: true });
      expect(idOf((await read(t, SELFREQ, id)).parent)).toBe(id);
    });
  }
);

describe.each(getConfiguredTestDialects())(
  "a restored entry's field groups of several types, on %s",
  dialect => {
    const ZTAGS = "trashref_ztags";
    const ZONED = "trashref_zoned";
    const LINKED = "trashref_zlinked";
    const PLAIN = "trashref_zplain";

    async function bootZone(): Promise<TestNextly> {
      current = await createTestNextly({
        dialect,
        fieldGroups: [
          // Two types of one zone, each with a `badge`: a relation in one,
          // text in the other.
          defineFieldGroup({
            slug: LINKED,
            fields: [relationship({ name: "badge", relationTo: ZTAGS })],
          }),
          defineFieldGroup({
            slug: PLAIN,
            fields: [text({ name: "badge" })],
          }),
        ],
        collections: [
          defineCollection({ slug: ZTAGS, fields: [text({ name: "title" })] }),
          defineCollection({
            slug: ZONED,
            fields: [
              text({ name: "title" }),
              fieldGroup({
                name: "zone",
                components: [LINKED, PLAIN],
                repeatable: true,
              }),
            ],
          }),
        ],
      });
      return current;
    }

    it("empties in its created event only the relation of the instance whose type holds one", async () => {
      const t = await bootZone();
      await endpoint(t);
      const tag = await make(t, ZTAGS, { title: "Gone" });
      const type = STORAGE_FORMAT.wireTypeKey;
      const id = await make(t, ZONED, {
        title: "Zoned",
        zone: [
          { [type]: LINKED, badge: tag },
          // Text that happens to read as the deleted tag's id.
          { [type]: PLAIN, badge: tag },
        ],
      });
      await t.nextly.delete({ collection: ZONED, id });
      await t.nextly.delete({ collection: ZTAGS, id: tag });
      await emptyOf(t, { collection: ZTAGS });

      await restoreOf(t, { id });

      const [event] = (await recorded(t, "entry.created", id)).filter(
        e => e.restoredFrom === "trash"
      );
      const zone = (event.data as { zone?: Record<string, unknown>[] }).zone;
      const byType = Object.fromEntries(
        (zone ?? []).map(each => [String(readFieldGroupType(each)), each])
      );
      expect(byType[LINKED]?.badge ?? null).toBeNull();
      expect(byType[PLAIN]?.badge).toBe(tag);
    });
  }
);

describe.each(getConfiguredTestDialects())(
  "a restored entry's field groups inside field groups, on %s",
  dialect => {
    const NTAGS = "trashref_ntags";
    const NESTED = "trashref_nested";
    const OUTER = "trashref_nouter";
    const INNER = "trashref_ninner";

    async function bootNested(): Promise<TestNextly> {
      current = await createTestNextly({
        dialect,
        fieldGroups: [
          defineFieldGroup({
            slug: INNER,
            fields: [relationship({ name: "badge", relationTo: NTAGS })],
          }),
          defineFieldGroup({
            slug: OUTER,
            fields: [
              text({ name: "caption" }),
              fieldGroup({ name: "card", component: INNER }),
            ],
          }),
        ],
        collections: [
          defineCollection({ slug: NTAGS, fields: [text({ name: "title" })] }),
          defineCollection({
            slug: NESTED,
            fields: [
              text({ name: "title" }),
              fieldGroup({ name: "panel", component: OUTER }),
            ],
          }),
        ],
      });
      return current;
    }

    it("empties a nested group's relation to a target deleted meanwhile, in its created event and its row", async () => {
      const t = await bootNested();
      await endpoint(t);
      const tag = await make(t, NTAGS, { title: "Gone" });
      const id = await make(t, NESTED, {
        title: "Nested",
        panel: { caption: "Kept", card: { badge: tag } },
      });
      await t.nextly.delete({ collection: NESTED, id });
      await t.nextly.delete({ collection: NTAGS, id: tag });
      await emptyOf(t, { collection: NTAGS });

      await restoreOf(t, { id });

      type Panel = { caption?: unknown; card?: { badge?: unknown } };
      const [event] = (await recorded(t, "entry.created", id)).filter(
        e => e.restoredFrom === "trash"
      );
      const sent = (event.data as { panel?: Panel }).panel;
      expect(sent?.caption).toBe("Kept");
      expect(sent?.card?.badge ?? null).toBeNull();
      const stored = (await read(t, NESTED, id)).panel as Panel | undefined;
      expect(stored?.caption).toBe("Kept");
      expect(stored?.card?.badge ?? null).toBeNull();
    });
  }
);
