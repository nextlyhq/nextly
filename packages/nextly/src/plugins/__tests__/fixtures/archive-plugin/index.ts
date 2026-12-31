/**
 * Fixture plugins for the archive hook: one that declares how every part of
 * its data goes into and comes out of an archive, and one that keeps a table
 * and declares nothing; beside them, one of labelled collections only
 * (`entriesPlugin`), one that keeps no table (`tablelessPlugin`), and one
 * whose table is named as `archivePlugin`'s is (`twinPlugin`).
 *
 * `archivePlugin` exercises each part of `contributes.archive` once:
 *
 * - `notes`: a table with UUID ids, archived through the hook. Its rows name
 *   an entry of the plugin's own collection, a media address and a counter;
 *   one column is a secret and one is left without a label.
 * - `counters`: a table with number ids, matched across sites by its `slug`;
 *   its import reports the ids its rows have here, which `notes` reads.
 * - `note_usage`: a derived table, never archived, which `rebuild` makes
 *   again from `notes`.
 * - `archive-items` is archived like any collection; `archive-cache` is
 *   declared derived.
 * - the `item-links` field type declares the references its value holds,
 *   reading once per run which link kinds hold an item's id.
 * - a column it adds to `users`, labelled personal.
 * - `options`: rows labelled by their key, as a key-value store's are.
 * - `undo_fragments`: runtime, carried in backups only; its export is told
 *   the profile and reads nothing for an export.
 * - `archive-items` labelled content with a personal field, a field that
 *   describes this site and an item's id in a text field; the
 *   `archive-site` Single with a site address.
 * - settings keys labelled settings, runtime, personal and runtime kept in
 *   backups, a declared secret, and one key left unlabelled.
 *
 * Its export reads a page at a time after the last id it returned, and its
 * import matches each row by id or natural key, so writing a batch twice
 * leaves what writing it once does.
 *
 * @module plugins/__tests__/fixtures/archive-plugin
 */

import { asc, eq, gt, isNotNull } from "drizzle-orm";
import { z } from "zod";

import {
  defineCollection,
  defineFieldGroup,
  defineSingle,
  fieldGroup,
  json,
  password,
  relationship,
  text,
} from "../../../../config";
import { col, defineTable } from "../../../../domains/schema/extension/dsl";
import type { RowLabel } from "../../../../domains/data/secrets/core-labels";
import type { PluginArchiveTable } from "../../../archive/types";
import { definePlugin, type PluginContext } from "../../../plugin-context";

export const ARCHIVE_PLUGIN = "@test/archive-plugin";
export const NO_HOOK_PLUGIN = "@test/archive-no-hook";

/** The plugin's own notes, with UUID ids that keep their value on any site. */
export const notes = defineTable("notes", {
  id: col.id(),
  title: col.text(),
  itemId: col.text({ nullable: true }),
  imageUrl: col.text({ nullable: true }),
  apiToken: col.text({ nullable: true }),
  counterId: col.integer({ nullable: true }),
  scratch: col.text({ nullable: true }),
});

/** Counters with number ids, which each site counts on its own. */
export const counters = defineTable(
  "counters",
  { id: col.serial(), slug: col.shortText(), value: col.integer() },
  { indexes: [{ columns: ["slug"], unique: true }] }
);

/** Worked out from `notes`: rebuilt, never archived. */
export const noteUsage = defineTable("note_usage", {
  id: col.id(),
  noteId: col.shortText(),
  titleLength: col.integer(),
});

/**
 * Options by key, as a key-value store keeps them: each row labelled by its
 * key, and a row of a key nobody labelled stays home.
 */
export const options = defineTable(
  "options",
  { id: col.id(), key: col.shortText(), value: col.text() },
  { indexes: [{ columns: ["key"], unique: true }] }
);

/** What a removal took out of pages, kept for its undo: in backups only. */
export const undoFragments = defineTable("undo_fragments", {
  id: col.id(),
  documentKey: col.shortText(),
  values: col.text(),
});

/**
 * Items, mostly content: an owner's address that is personal, a code
 * another service gave this site, and the id of another item in a text
 * field.
 */
export const items = defineCollection({
  slug: "archive-items",
  fields: [
    text({ name: "title" }),
    text({ name: "ownerEmail" }),
    text({ name: "verification" }),
    text({ name: "parentId" }),
  ],
});

/** The plugin's site settings: one address that names this site. */
export const siteSettings = defineSingle({
  slug: "archive-site",
  fields: [text({ name: "siteName" }), text({ name: "productionAddress" })],
});

/** The plugin's settings, one key of them a declared secret. */
export const settingsShape = z.object({
  reportCache: z.string().optional(),
  recipients: z.string().optional(),
  apiKey: z.string().optional(),
  theme: z.string().optional(),
  siteTitle: z.string().optional(),
  siteReport: z.string().optional(),
});

export const cache = defineCollection({
  slug: "archive-cache",
  fields: [text({ name: "summary" })],
});

/** The column the plugin adds to `users`. */
export const loyalty = { loyaltyPoints: col.integer({ nullable: true }) };

/** How the fixture's rows are checked when they come back from an archive. */
const noteRow = z.object({
  id: z.string(),
  title: z.string(),
  itemId: z.string().nullish(),
  imageUrl: z.string().nullish(),
  apiToken: z.string().nullish(),
  counterId: z.number().nullish(),
});

const counterRow = z.object({
  id: z.number(),
  slug: z.string(),
  value: z.number(),
});

/** The rows after `cursor`, by id, and where the next page starts. */
async function pageOfNotes(ctx: PluginContext, cursor: unknown, limit: number) {
  const columns = ctx.db.table(notes);
  const query = ctx.db.select(notes).orderBy(asc(columns.id)).limit(limit);
  const rows = await (
    typeof cursor === "string" ? query.where(gt(columns.id, cursor)) : query
  ).all();
  const last = rows.at(-1);
  return {
    rows,
    cursor: rows.length === limit && last ? last.id : null,
  };
}

const notesTable: PluginArchiveTable = {
  labels: {
    id: "content",
    title: "content",
    itemId: "content",
    imageUrl: "content",
    apiToken: "secret",
    counterId: "content",
  },
  export: (ctx, page) => pageOfNotes(ctx, page.cursor, page.limit),
  async import(ctx, { rows, ids }) {
    const columns = ctx.db.table(notes);
    for (const raw of rows) {
      const row = noteRow.parse(raw);
      const counter =
        row.counterId == null ? null : ids.row("counters", row.counterId);
      const values = {
        title: row.title,
        // By the slug the plugin declares: core looks it up as the site
        // names it, so an app's rename changes nothing here.
        itemId: row.itemId == null ? null : ids.id("archive-items", row.itemId),
        imageUrl: row.imageUrl == null ? null : ids.address(row.imageUrl),
        apiToken: row.apiToken ?? null,
        counterId:
          row.counterId == null ? null : Number(counter ?? row.counterId),
      };
      const changed = await ctx.db
        .update(notes, values)
        .where(eq(columns.id, row.id));
      if (changed === 0) await ctx.db.insert(notes, { id: row.id, ...values });
    }
  },
};

const countersTable: PluginArchiveTable = {
  labels: { id: "content", slug: "content", value: "content" },
  naturalKey: ["slug"],
  async export(ctx, { cursor, limit }) {
    const columns = ctx.db.table(counters);
    const query = ctx.db.select(counters).orderBy(asc(columns.id)).limit(limit);
    const rows = await (
      typeof cursor === "number" ? query.where(gt(columns.id, cursor)) : query
    ).all();
    const last = rows.at(-1);
    return { rows, cursor: rows.length === limit && last ? last.id : null };
  },
  async import(ctx, { rows }) {
    const columns = ctx.db.table(counters);
    const pairs: Array<[number, number]> = [];
    for (const raw of rows) {
      const row = counterRow.parse(raw);
      const found = await ctx.db
        .select(counters)
        .where(eq(columns.slug, row.slug))
        .first();
      if (found) {
        await ctx.db
          .update(counters, { value: row.value })
          .where(eq(columns.id, found.id));
        pairs.push([row.id, found.id]);
      } else {
        const added = await ctx.db.insertReturning(counters, {
          slug: row.slug,
          value: row.value,
        });
        pairs.push([row.id, added.id]);
      }
    }
    return { ids: pairs };
  },
};

/** The label of an option by its key, as a key-value store's are decided. */
function optionLabel(key: unknown): RowLabel | undefined {
  if (key === "site-css" || String(key).startsWith("site-css:")) {
    return "settings";
  }
  if (key === "starter") return { label: "runtime", keptInBackups: true };
  if (key === "lock") return "runtime";
  // Any other key: left to the columns, which are unlabelled, so it stays home.
  return undefined;
}

const optionRow = z.object({
  id: z.string(),
  key: z.string(),
  value: z.string(),
});

const optionsTable: PluginArchiveTable = {
  labels: {},
  rows: { decidedBy: "key", labelFor: optionLabel },
  async export(ctx, { cursor, limit }) {
    const columns = ctx.db.table(options);
    const query = ctx.db.select(options).orderBy(asc(columns.id)).limit(limit);
    const rows = await (
      typeof cursor === "string" ? query.where(gt(columns.id, cursor)) : query
    ).all();
    const last = rows.at(-1);
    return { rows, cursor: rows.length === limit && last ? last.id : null };
  },
  async import(ctx, { rows }) {
    const columns = ctx.db.table(options);
    for (const raw of rows) {
      const row = optionRow.parse(raw);
      const changed = await ctx.db
        .update(options, { value: row.value })
        .where(eq(columns.key, row.key));
      if (changed === 0) await ctx.db.insert(options, row);
    }
  },
};

const fragmentRow = z.object({
  id: z.string(),
  documentKey: z.string(),
  values: z.string(),
});

const fragmentsTable: PluginArchiveTable = {
  labels: { id: "runtime", documentKey: "runtime", values: "runtime" },
  keptInBackups: true,
  async export(ctx, { cursor, limit, profile }) {
    // Never in an export, whatever is asked: read none for one.
    if (profile.kind === "export") return { rows: [], cursor: null };
    const columns = ctx.db.table(undoFragments);
    const query = ctx.db
      .select(undoFragments)
      .orderBy(asc(columns.id))
      .limit(limit);
    const rows = await (
      typeof cursor === "string" ? query.where(gt(columns.id, cursor)) : query
    ).all();
    const last = rows.at(-1);
    return { rows, cursor: rows.length === limit && last ? last.id : null };
  },
  async import(ctx, { rows }) {
    const columns = ctx.db.table(undoFragments);
    for (const raw of rows) {
      const row = fragmentRow.parse(raw);
      const changed = await ctx.db
        .update(undoFragments, row)
        .where(eq(columns.id, row.id));
      if (changed === 0) await ctx.db.insert(undoFragments, row);
    }
  },
};

/**
 * How many times the `item-links` shape has read its lookups, for a test to
 * see they are read once per run rather than once per value.
 */
export const itemLinksPrepared = { count: 0 };

/**
 * The link kinds whose `value` is an item's id, which only the plugin's own
 * options say (`link-kind:<kind>` set to `item`): a value's text cannot tell
 * them from any other kind, as an image chosen through a component's setting
 * cannot be told from text.
 */
async function itemLinkKinds(ctx: PluginContext): Promise<ReadonlySet<string>> {
  itemLinksPrepared.count += 1;
  const rows = await ctx.db.select(options).all();
  return new Set(
    rows
      .filter(row => row.key.startsWith("link-kind:") && row.value === "item")
      .map(row => row.key.slice("link-kind:".length))
  );
}

/** The item id one link names: its `id`, or its `value` for a kind that holds one. */
function linkedItem(
  link: Record<string, unknown>,
  kinds: ReadonlySet<string>
): "id" | "value" | undefined {
  if (typeof link.id === "string") return "id";
  return typeof link.kind === "string" &&
    kinds.has(link.kind) &&
    typeof link.value === "string"
    ? "value"
    : undefined;
}

/**
 * Visit each item an `item-links` value names: `{ id }` always, and
 * `{ kind, value }` when the lookups say that kind holds an item.
 */
function visitItemLinks(
  value: unknown,
  at: (reference: { collection: string; id: string }) => string | undefined,
  lookups: unknown
): unknown {
  if (!Array.isArray(value)) return value;
  const kinds =
    lookups instanceof Set ? (lookups as Set<string>) : new Set<string>();
  let changed = false;
  const out = value.map((link: unknown) => {
    if (typeof link !== "object" || link === null) return link;
    const record = link as Record<string, unknown>;
    const key = linkedItem(record, kinds);
    if (key === undefined) return link;
    const next = at({ collection: "archive-items", id: String(record[key]) });
    if (next === undefined) return link;
    changed = true;
    return { ...record, [key]: next };
  });
  return changed ? out : value;
}

export const archivePlugin = definePlugin({
  name: ARCHIVE_PLUGIN,
  version: "1.0.0",
  nextly: ">=0.0.0",
  capabilities: { secrets: ["apiKey"] },
  contributes: {
    schema: {
      prefix: "arch",
      tables: [notes, counters, noteUsage, options, undoFragments],
      extend: [
        ({ schema }) => schema.extendTable("users", { columns: loyalty }),
      ],
    },
    collections: [items, cache],
    singles: [siteSettings],
    settings: settingsShape,
    fieldTypes: [
      {
        type: "item-links",
        storage: "json",
        component: "@test/archive-plugin/admin#ItemLinks",
      },
    ],
    archive: {
      // Counters first: a note names a counter by the id it has here.
      tables: {
        counters: countersTable,
        notes: notesTable,
        options: optionsTable,
        undo_fragments: fragmentsTable,
      },
      collections: {
        "archive-items": {
          label: "content",
          fields: { ownerEmail: "personal" },
          siteSpecific: ["verification"],
          references: { parentId: { collection: "archive-items" } },
        },
      },
      singles: {
        "archive-site": {
          label: "settings",
          siteSpecific: ["productionAddress"],
        },
      },
      // `theme` is left out, so it stays home; `apiKey` holds a declared
      // secret, so it stays secret whatever this says.
      settings: {
        reportCache: "runtime",
        recipients: "personal",
        apiKey: "settings",
        siteTitle: "settings",
        // This site's own report: in its backup, never to another site.
        siteReport: { label: "runtime", keptInBackups: true },
      },
      derived: { tables: ["note_usage"], collections: ["archive-cache"] },
      columns: { users: { loyaltyPoints: "personal" } },
      references: {
        "item-links": { prepare: itemLinkKinds, visit: visitItemLinks },
      },
      async rebuild(ctx) {
        const columns = ctx.db.table(noteUsage);
        await ctx.db.delete(noteUsage).where(isNotNull(columns.id));
        const all = await ctx.db.select(notes).all();
        if (all.length === 0) return;
        await ctx.db.insert(
          noteUsage,
          all.map(note => ({ noteId: note.id, titleLength: note.title.length }))
        );
      },
    },
  },
});

export const ENTRIES_PLUGIN = "@test/archive-entries";

/** What visitors sent: personal, every value. */
export const submissions = defineCollection({
  slug: "archive-submissions",
  fields: [text({ name: "email" })],
});

/** What a provider answered: runtime, carried in backups only. */
export const sends = defineCollection({
  slug: "archive-sends",
  fields: [text({ name: "reply" })],
});

/**
 * A collection the plugin labels nothing in: content, as an app's is. It has
 * the Draft/Published lifecycle and a history, so an entry may have a pending
 * change, and a password, which no archive carries.
 */
export const plain = defineCollection({
  slug: "archive-plain",
  status: true,
  versions: true,
  fields: [text({ name: "body" }), password({ name: "passcode" })],
});

/**
 * Members: content, but for an address that is personal, when each last
 * synced (runtime), and a code another service gave this site, carried only
 * in a backup of it. With the lifecycle and a history, as `archive-plain`.
 */
export const members = defineCollection({
  slug: "archive-members",
  status: true,
  versions: true,
  fields: [
    text({ name: "name" }),
    text({ name: "email" }),
    text({ name: "lastSync" }),
    text({ name: "siteToken" }),
  ],
});

/**
 * A plugin of collections only, labelled each a different way: a whole
 * collection personal, a runtime one carried in backups, one labelled field
 * by field, and one labelled nothing.
 */
export const entriesPlugin = definePlugin({
  name: ENTRIES_PLUGIN,
  version: "1.0.0",
  nextly: ">=0.0.0",
  contributes: {
    collections: [submissions, sends, members, plain],
    archive: {
      collections: {
        "archive-submissions": { label: "personal" },
        "archive-sends": { label: "runtime", keptInBackups: true },
        "archive-members": {
          label: "content",
          fields: { email: "personal", lastSync: "runtime" },
          siteSpecific: ["siteToken"],
        },
      },
    },
  },
});

export const TABLELESS_PLUGIN = "@test/archive-tableless";

/** A stamp on a letter, naming the letter it answers. */
export const stamp = defineFieldGroup({
  slug: "archive-stamp",
  fields: [relationship({ name: "answers", relationTo: "archive-letters" })],
});

/**
 * Letters people sent: personal. Each may carry a greeting in each language,
 * a stamp, and a seal whose `json` value names a media item by id, as its
 * field declares.
 */
export const letters = defineCollection({
  slug: "archive-letters",
  localized: true,
  fields: [
    text({ name: "sender" }),
    text({ name: "greeting", localized: true }),
    fieldGroup({ name: "stamp", component: "archive-stamp" }),
    json({
      name: "seal",
      mediaReferences: value => {
        const image = (value as { image?: unknown } | null)?.image;
        return typeof image === "string"
          ? [{ path: "image", mediaId: image }]
          : [];
      },
    }),
  ],
});

/**
 * A plugin that keeps no table of its own, only a collection it labels and
 * a field group: a site booted with it alone has no extension schema at all.
 */
export const tablelessPlugin = definePlugin({
  name: TABLELESS_PLUGIN,
  version: "1.0.0",
  nextly: ">=0.0.0",
  contributes: {
    collections: [letters],
    fieldGroups: [stamp],
    archive: { collections: { "archive-letters": { label: "personal" } } },
  },
});

export const TWIN_PLUGIN = "@test/archive-twin";

/** A table named as the archive plugin's is, under a prefix of its own. */
export const twinCounters = defineTable("counters", {
  id: col.serial(),
  slug: col.shortText(),
});

/**
 * What the twin's import was told its own row 1 of `counters` became, once
 * a batch: the ids it is handed are its own rows' only.
 */
export const twinSaw: unknown[] = [];

/**
 * A plugin with a `counters` table of its own beside the archive plugin's,
 * whose import writes nothing and reports each row at its id plus 100.
 */
export const twinPlugin = definePlugin({
  name: TWIN_PLUGIN,
  version: "1.0.0",
  nextly: ">=0.0.0",
  contributes: {
    schema: { prefix: "twin", tables: [twinCounters] },
    archive: {
      tables: {
        counters: {
          labels: { id: "content", slug: "content" },
          naturalKey: ["slug"],
          export: () => Promise.resolve({ rows: [], cursor: null }),
          import(_ctx, { rows, ids }) {
            twinSaw.push(ids.row("counters", 1));
            return Promise.resolve({
              ids: rows.map(row => {
                const id = Number(row.id);
                return [id, id + 100] as [number, number];
              }),
            });
          },
        },
      },
    },
  },
});

/** A table of its own and no archive hook: "not included". */
export const keptElsewhere = defineTable("kept", {
  id: col.id(),
  note: col.text(),
});

export const noHookPlugin = definePlugin({
  name: NO_HOOK_PLUGIN,
  version: "1.0.0",
  nextly: ">=0.0.0",
  contributes: { schema: { prefix: "nohook", tables: [keptElsewhere] } },
});
