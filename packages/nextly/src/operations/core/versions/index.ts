/**
 * `nextly versions list|restore`: an entry's version history, read and restored from the
 * terminal through the same history the admin shows (`nextly.versions`), as the person who runs
 * them.
 *
 * Each is judged on the collection its input names (`collection-entry`): listing needs
 * `read-<collection>` and restoring `update-<collection>`, the permissions the collection's own
 * history routes ask, and a person without it is refused, the permission named, before anything is
 * read. The history then applies every rule it applies for the admin: an entry the person may not
 * read reads as one that does not exist, and fields they may not read are left out.
 *
 * - `versions list <collection> <id>`: the entry's versions, newest first, each with its number,
 *   status, date and who made it, as `{ items, meta }` with a cursor (`--limit`, `--after`).
 * - `versions restore <collection> <id> <n>`: makes the entry's working draft hold version n's
 *   values. It never publishes: what is live stays as it is until the draft is published. History
 *   is never rewritten, so a restore made in error is undone by restoring again.
 *
 * @module operations/core/versions
 * @experimental
 */
import { z } from "zod";

import { listText } from "../../../cli/render/list-text";
import type { VersionAuthor } from "../../../domains/versions/author-hydration";
import type { VersionMeta } from "../../../domains/versions/versions-repository";
import { NextlyError } from "../../../errors/nextly-error";
import {
  defineOperation,
  type OperationContext,
  type OperationDefinition,
  type OperationEffects,
} from "../../definition";
import { MAX_PERMISSION_NAME_LENGTH } from "../../start-up-checks";
import { LIST_PAGE_META } from "../list-page";

/** Why these operations ask no one fixed permission: what they need depends on the collection. */
const READ_HISTORY = {
  kind: "collection-entry",
  action: "read",
  reason:
    "Reading an entry's history needs read-<collection> for the collection the input names, as its history routes ask.",
} as const;

const RESTORE_VERSION = {
  kind: "collection-entry",
  action: "update",
  reason:
    "Restoring a version writes the entry's draft, which needs update-<collection> for the collection the input names, as its history routes ask.",
} as const;

/** Reads only. */
const READS: OperationEffects = {
  destroys: false,
  idempotent: true,
  outside: false,
  spendsAi: false,
};

/** The doors these run on: the person's machine, and a saved site's command door. */
const DOORS = ["local", "site"] as const;

/**
 * A collection's slug, as its permissions spell it (`read-<slug>`): no longer
 * than the longest permission the table stores leaves room for after
 * `update-`, so a slug the schema takes always spells a stored permission and
 * a longer one is refused here, naming the field.
 */
const COLLECTION = z
  .string()
  .regex(/^[a-z0-9][a-z0-9_-]*$/, "is not a collection's slug")
  .max(MAX_PERMISSION_NAME_LENGTH - "update-".length);

/** An entry's ID. */
const ENTRY_ID = z.string().min(1).max(200);

/** The most versions one page lists, and how many it lists unless told: the history's own. */
const PAGE_MOST = 100;
const PAGE_DEFAULT = 25;

/** The most versions `--all` lists: past it, the next page's cursor is given. */
const LIST_ALL_MOST = 1_000;

/** A version, as `versions list` answers it, at version 1. */
const VERSION = z.object({
  /** Its number, which `versions restore` takes; null for an autosave, which has none. */
  number: z.number().nullable(),
  status: z.string(),
  /** The name a person gave it, or null. */
  label: z.string().nullable(),
  /** The one language it records, or null for the whole entry. */
  locale: z.string().nullable(),
  autosave: z.boolean(),
  /** The version it was restored from, where a restore made it. */
  restoredFrom: z.number().nullable(),
  createdAt: z.string(),
  /** Who made it: a person, a key, an agent, the system or a release; null where none is known. */
  author: z
    .object({
      kind: z.string().nullable(),
      id: z.string().nullable(),
      name: z.string().nullable(),
    })
    .nullable(),
});

type VersionView = z.infer<typeof VERSION>;

/** A version's fields, each as `--fields` may name it. */
const VERSION_FIELDS = VERSION.keyof().options;

/** Where a page of versions ended, as `--after` takes it: the last version number listed. */
const CURSOR = z.object({ v: z.number().int().min(1) });

function cursorOf(versionNo: number): string {
  return Buffer.from(JSON.stringify({ v: versionNo })).toString("base64url");
}

/** The version number a cursor names, or undefined where it is not one this list gave. */
function cursorRead(cursor: string): number | undefined {
  try {
    const parsed = CURSOR.safeParse(
      JSON.parse(Buffer.from(cursor, "base64url").toString("utf8"))
    );
    return parsed.success ? parsed.data.v : undefined;
  } catch {
    return undefined;
  }
}

const LIST_INPUT = z
  .object({
    collection: COLLECTION,
    id: ENTRY_ID,
    /** Only the versions recorded in this language. */
    locale: z.string().min(1).max(35).optional(),
    limit: z.number().int().min(1).max(PAGE_MOST).optional(),
    after: z
      .string()
      .refine(cursor => cursorRead(cursor) !== undefined, {
        message: "is not a cursor `nextly versions list` gave",
      })
      .optional(),
    /** Every page, up to a thousand versions. */
    all: z.boolean().optional(),
    fields: z.array(z.enum(VERSION_FIELDS)).min(1).optional(),
  })
  .strict();

const LIST_OUTPUT = z.object({
  items: z.array(VERSION.partial()),
  meta: LIST_PAGE_META,
});

const RESTORE_INPUT = z
  .object({
    collection: COLLECTION,
    id: ENTRY_ID,
    /** The version's number, as `versions list` gives it. */
    version: z.string().regex(/^[1-9][0-9]{0,8}$/, "is not a version number"),
  })
  .strict();

const RESTORE_OUTPUT = z.object({
  collection: z.string(),
  id: z.string(),
  /** The version the draft now holds the values of. */
  restoredFrom: z.number(),
  /** Fields the version holds that the collection no longer has, which could not come back. */
  droppedFields: z.array(z.string()),
});

/** The Direct API the door handed the run, held to the person: a door that gave none is a defect. */
function versionsOf(context: OperationContext) {
  if (context.site === null) {
    throw NextlyError.internal({
      logContext: {
        reason: "versions-operation-without-site",
        door: context.door,
      },
    });
  }
  return context.site.nextly;
}

/** A stored instant as text: the boundary may hand a date or its ISO text. */
function instant(value: Date | string): string {
  return value instanceof Date
    ? value.toISOString()
    : new Date(value).toISOString();
}

/**
 * A version as `versions list` answers it. A checked read carries who made each version; the
 * list's declared row type does not say so, so it is read where it is there.
 */
function versionView(
  row: VersionMeta & { author?: VersionAuthor | null }
): VersionView {
  const author = row.author ?? null;
  return {
    number: row.versionNo,
    status: row.status,
    label: row.label,
    locale: row.locale,
    autosave: row.isAutosave,
    restoredFrom: row.sourceVersionNo,
    createdAt: instant(row.createdAt),
    author:
      author === null
        ? null
        : { kind: author.kind ?? null, id: author.id, name: author.name },
  };
}

/** `item` with only `fields`, where some are named. */
function picked<T extends object>(
  item: T,
  fields: readonly string[] | undefined
): Partial<T> {
  if (fields === undefined) return item;
  return Object.fromEntries(
    Object.entries(item).filter(([key]) => fields.includes(key))
  ) as Partial<T>;
}

/** Who made a version, as a person reads it. */
function madeBy(author: VersionView["author"] | undefined): string {
  if (author == null) return "";
  return author.name ?? author.id ?? author.kind ?? "";
}

const versionsListOperation = defineOperation({
  id: "versions.list",
  version: 1,
  command: ["versions", "list"],
  // `nextly versions list <collection> <id>`.
  positional: ["collection", "id"],
  aliases: [],
  summary: "List an entry's versions, newest first",
  description:
    "Lists the versions of one entry of a collection, newest first: each with its number (which versions restore takes), status (draft or published), name, language, when it was made and who made it. Never the values a version holds. Pages with limit and after; reads only. Needs read-<collection>; an entry you may not read reads as one that does not exist.",
  input: LIST_INPUT,
  output: LIST_OUTPUT,
  level: "read",
  effects: READS,
  doors: [...DOORS],
  permission: READ_HISTORY,
  content: "read",
  dryRun: false,
  long: false,
  examples: [
    {
      summary: "A post's versions",
      input: { collection: "posts", id: "42" },
    },
  ],
  exitCodes: [],
  source: { kind: "core" },
  stability: "experimental",
  run: async (context, input) => {
    const size = input.all === true ? PAGE_MOST : (input.limit ?? PAGE_DEFAULT);
    const most = input.all === true ? LIST_ALL_MOST : size;
    const nextly = versionsOf(context);
    const items: VersionView[] = [];
    let cursor =
      input.after === undefined ? undefined : cursorRead(input.after);
    let more = true;
    // One page unless `--all`, which follows the pages up to its most.
    while (more && items.length < most) {
      const found = await nextly.versions.list({
        collection: input.collection,
        id: input.id,
        limit: size,
        ...(cursor === undefined ? {} : { cursor }),
        ...(input.locale === undefined ? {} : { locale: input.locale }),
      });
      items.push(...found.items.map(versionView));
      const last = found.items.at(-1)?.versionNo ?? null;
      // A page that ends on a version without a number gives no place to go on from.
      more = found.meta.hasNext && last !== null;
      cursor = last ?? undefined;
    }
    return {
      items: items.map(item => picked(item, input.fields)),
      meta: {
        limit: most,
        next: more && cursor !== undefined ? cursorOf(cursor) : null,
        total: null,
        truncated: false,
      },
    };
  },
  text: (result, style) =>
    result.items.length === 0 && result.meta.next === null
      ? ["No versions."]
      : listText({
          items: result.items.map(item => ({
            ...item,
            madeBy: madeBy(item.author),
          })),
          columns: ["number", "status", "label", "createdAt", "madeBy"],
          page: result.meta,
          command: style.again,
          color: style.color,
        }),
});

const versionsRestoreOperation = defineOperation({
  id: "versions.restore",
  version: 1,
  command: ["versions", "restore"],
  // `nextly versions restore <collection> <id> <n>`.
  positional: ["collection", "id", "version"],
  aliases: [],
  summary: "Restore a version of an entry into its draft",
  description:
    "Makes the working draft of one entry of a collection hold the values of version n (its number from versions list). It never publishes: what is live stays as it is until the draft is published. History is never rewritten: the restore adds a version, so one made in error is undone by restoring again. Refused where the collection keeps no drafts, and where the entry changed after the plan was made. Needs update-<collection>.",
  input: RESTORE_INPUT,
  output: RESTORE_OUTPUT,
  level: "draft",
  // A draft written as an edit is: the versions after it are kept, and its update sets off what an
  // edit sets off, webhooks included. Restoring the same version again changes nothing more.
  effects: { ...READS, outside: true },
  doors: [...DOORS],
  permission: RESTORE_VERSION,
  // No content mark: a restore takes no language, since each version records its own.
  dryRun: true,
  long: false,
  examples: [
    {
      summary: "Put version 3 of a post back into its draft",
      input: { collection: "posts", id: "42", version: "3" },
    },
  ],
  exitCodes: [],
  source: { kind: "core" },
  stability: "experimental",
  plan: async (context, input) => {
    const nextly = versionsOf(context);
    const versionNo = Number(input.version);
    // The entry and the version, both read as the person: either one they can't read refuses
    // the plan, as a read of it would.
    const entry: unknown = await nextly.findByID({
      collection: input.collection,
      id: input.id,
    });
    if (entry === null) {
      throw NextlyError.notFound({
        logContext: {
          reason: "restore-entry-not-found",
          collection: input.collection,
        },
      });
    }
    const version = await nextly.versions.get({
      collection: input.collection,
      id: input.id,
      versionNo,
    });
    // The version of the entry the plan read (`_rev`), where the read carries one.
    const rev =
      typeof entry === "object" &&
      "_rev" in entry &&
      typeof entry._rev === "string"
        ? entry._rev
        : undefined;
    return {
      steps: [
        `Make the draft of ${input.collection} ${input.id} hold the values of version ${versionNo} (${version.status}, ${instant(version.createdAt)}). What is live is not changed.`,
      ],
      triggers: [],
      target: {
        collection: input.collection,
        id: input.id,
        version: versionNo,
        rev: rev ?? null,
      },
      // The run's handle hands this version to the restore, so the history refuses it inside its
      // own write when the entry changed since the plan.
      ...(rev === undefined
        ? {}
        : { version: { collection: input.collection, id: input.id, rev } }),
      removesForGood: false,
      summary: {
        action: "Restore",
        count: 1,
        unit: { one: "version", other: "versions" },
        detail: `Version ${versionNo} of ${input.collection} ${input.id}, into its draft`,
      },
    };
  },
  run: async (context, input) => {
    const restored = await versionsOf(context).versions.restore({
      collection: input.collection,
      id: input.id,
      versionNo: Number(input.version),
    });
    return {
      collection: input.collection,
      id: input.id,
      restoredFrom: restored.item.restoredFrom,
      droppedFields: [...restored.item.droppedFields],
    };
  },
  text: result => [
    `Made a draft of ${result.collection} ${result.id} from version ${result.restoredFrom}. What is live is unchanged; publish the draft to put it live.`,
    ...(result.droppedFields.length === 0
      ? []
      : [
          `  Not restored, as the collection no longer has them: ${result.droppedFields.join(", ")}`,
        ]),
  ],
});

/** The operations on an entry's version history. */
export const VERSIONS_OPERATIONS: readonly OperationDefinition[] = [
  versionsListOperation,
  versionsRestoreOperation,
];
