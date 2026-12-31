/**
 * The owner's instructions as the plugin reads and writes them: rows of the
 * instructions collection, always through core's collection service as the
 * system, so core's validation, version history and events run on every
 * write and the person a route serves is recorded as each version's author.
 * Who may read or change them is the routes' to decide before they call
 * here; the run pipeline reads here for a run core has already admitted.
 */
import {
  NextlyError,
  type AuthUser,
  type PluginContext,
} from "@nextlyhq/plugin-sdk";

import { AI_INSTRUCTIONS_SLUG } from "./collection";
import {
  BRAND_VOICE_KEY,
  instructionKey,
  PROTECTED_TERMS_KEY,
  type InstructionKind,
  type InstructionTarget,
} from "./rules";

/** One stored row: what it is for, and the text or the terms it holds. */
export interface StoredInstruction {
  readonly id: string;
  readonly partKey: string;
  readonly kind: InstructionKind;
  /** For an instruction: its collection or Single, and its field or null. */
  readonly contentType: string | null;
  readonly field: string | null;
  /** The brand voice's or an instruction's text; null for the terms. */
  readonly text: string | null;
  /** The protected terms, in the owner's order; null for the others. */
  readonly terms: readonly string[] | null;
}

/** A row's values as a write stores them. */
type RowValues = Omit<StoredInstruction, "id">;

/** One version of a row as its history lists it: who saved it and when. */
export interface InstructionVersionEntry {
  readonly version: number | null;
  /** Who saved it: the person's id, or null for the site itself. */
  readonly savedBy: string | null;
  readonly savedAt: string;
}

/** One version of a row with what it held. */
export interface InstructionVersion extends InstructionVersionEntry {
  readonly text: string | null;
  readonly terms: readonly string[] | null;
}

/** The most versions one history read lists, newest first. */
const HISTORY_LIMIT = 100;

/** What the store reaches of the started plugin. */
type Services = Pick<PluginContext["services"], "collections" | "versions">;

/** What the store needs of a plugin's or a route's context. */
export interface InstructionsSite {
  readonly services: Services;
  readonly self: PluginContext["self"];
}

/**
 * The rows one page of a read asks for. Core caps a page at its own limit
 * whatever is asked, so a read follows the pages it answers until the last,
 * never trusting one page to be the whole list.
 */
const PAGE_SIZE = 500;

/**
 * The most pages one read follows: far past any site's instructions (one per
 * field of every collection), a bound only against a page that never ends.
 */
const MAX_PAGES = 1_000;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** A string, or null for anything else. */
function stringOr(value: unknown): string | null {
  return typeof value === "string" ? value : null;
}

/** A JSON column's value as a driver hands it back: parsed, or its text. */
function termsOf(value: unknown): readonly string[] | null {
  let parsed: unknown = value;
  if (typeof value === "string") {
    try {
      parsed = JSON.parse(value) as unknown;
    } catch {
      return null;
    }
  }
  return Array.isArray(parsed) && parsed.every(each => typeof each === "string")
    ? parsed
    : null;
}

const KINDS: ReadonlySet<string> = new Set<InstructionKind>([
  "brand-voice",
  "protected-terms",
  "instruction",
]);

/**
 * A stored row as the plugin reads it, or nothing for a row it can't read
 * (one written another way, missing its key or kind): such a row is never
 * sent, rather than sent in a shape nobody checked.
 */
function rowOf(entry: unknown): StoredInstruction | undefined {
  if (!isRecord(entry)) return undefined;
  const partKey = stringOr(entry["partKey"]);
  const kind = stringOr(entry["kind"]);
  if (partKey === null || kind === null || !KINDS.has(kind)) return undefined;
  return {
    id: String(entry["id"]),
    partKey,
    kind: kind as InstructionKind,
    contentType: stringOr(entry["contentType"]),
    field: stringOr(entry["field"]),
    text: stringOr(entry["text"]),
    terms: termsOf(entry["terms"]),
  };
}

/** The slug the site gives the collection: the plugin's own, unless renamed. */
function slugOf(site: InstructionsSite): string {
  return site.self.collections[AI_INSTRUCTIONS_SLUG] ?? AI_INSTRUCTIONS_SLUG;
}

/** Trusted: the plugin acting for itself, the write recorded as `user`'s. */
function asSystem(user: AuthUser | null) {
  return user === null
    ? ({ as: "system" } as const)
    : ({ as: "system", user } as const);
}

/** Whether a write would change nothing the row holds. */
function same(row: StoredInstruction, values: RowValues): boolean {
  return (
    row.kind === values.kind &&
    row.contentType === values.contentType &&
    row.field === values.field &&
    row.text === values.text &&
    JSON.stringify(row.terms) === JSON.stringify(values.terms)
  );
}

/** The store over one started plugin's or one request's context. */
export interface InstructionsStore {
  /** Every row, ordered by key, so two reads of the same rows agree. */
  readAll(): Promise<readonly StoredInstruction[]>;
  /** The rows under `keys`, in one read; a key with no row is left out. */
  readKeys(keys: readonly string[]): Promise<readonly StoredInstruction[]>;
  /**
   * Stores `values` under their key: a new row, or the existing one
   * changed. A write that changes nothing writes nothing, so its history
   * gains no empty version. Answers the row as stored, and whether the
   * write changed it.
   */
  save(
    values: RowValues,
    by: AuthUser | null
  ): Promise<{ readonly row: StoredInstruction; readonly changed: boolean }>;
  /** Removes the row under `key`; answers whether there was one. */
  remove(key: string, by: AuthUser | null): Promise<boolean>;
  /**
   * The versions of the row under `key`, newest first, at most
   * {@link HISTORY_LIMIT}; none for no row. Without what each held, which
   * {@link InstructionsStore.version} reads one at a time.
   */
  history(key: string): Promise<readonly InstructionVersionEntry[]>;
  /** One version of the row under `key`, with what it held; none for no such version. */
  version(key: string, versionNo: number): Promise<InstructionVersion | null>;
}

/**
 * The store over `site`. Making it reads nothing of the site: its services
 * and the collection's slug are read when the store is used, so a context
 * that carries them by its first read, not yet when the store is made, is
 * enough.
 */
export function instructionsStore(site: InstructionsSite): InstructionsStore {
  const collections = () => site.services.collections;
  const slug = () => slugOf(site);

  /**
   * Every row `where` matches (every row, without one), ordered by key,
   * page by page until core says there are no more. The one way the store
   * lists rows, so no read stops at a page's limit.
   */
  const listRows = async (where?: Record<string, unknown>) => {
    const rows: StoredInstruction[] = [];
    for (let page = 1; page <= MAX_PAGES; page += 1) {
      const found = await collections().listEntries(
        slug(),
        {
          ...(where === undefined ? {} : { where }),
          depth: 0,
          // By the unique key, so pages neither skip nor repeat a row.
          sort: { field: "partKey", direction: "asc" },
          pagination: { limit: PAGE_SIZE, page },
        },
        { as: "system" }
      );
      rows.push(...found.data.flatMap(entry => rowOf(entry) ?? []));
      if (!found.pagination.hasMore || found.data.length === 0) break;
    }
    // Ordered here too: a database's collation may order keys its own way,
    // and every dialect answers the same list.
    return rows.sort((a, b) =>
      a.partKey < b.partKey ? -1 : a.partKey > b.partKey ? 1 : 0
    );
  };

  const readKeys = async (keys: readonly string[]) =>
    keys.length === 0 ? [] : listRows({ partKey: { in: [...keys] } });

  const rowAt = async (key: string) => (await readKeys([key]))[0];

  /** Where core keeps a row's versions. */
  const refOf = (row: StoredInstruction) => ({
    scopeKind: "collection" as const,
    scopeSlug: slug(),
    entryId: row.id,
  });

  return {
    readAll: () => listRows(),
    readKeys,
    save: async (values, by) => {
      const write = async (row: StoredInstruction | undefined) => {
        if (row !== undefined) {
          if (same(row, values)) return { row, changed: false };
          // Saved over whatever is current: the owner's screen saves the
          // whole text, as the never-send list is saved whole.
          await collections().updateEntry(
            slug(),
            row.id,
            { ...values, _overwrite: true },
            asSystem(by)
          );
          return { row: { ...values, id: row.id }, changed: true };
        }
        const made = await collections().createEntry(
          slug(),
          { ...values },
          asSystem(by)
        );
        return {
          row: { ...values, id: String(made.item.id) },
          changed: true,
        };
      };
      try {
        return await write(await rowAt(values.partKey));
      } catch (error) {
        // Another save made the row first: change that one.
        if (!NextlyError.isCode(error, "DUPLICATE")) throw error;
        const made = await rowAt(values.partKey);
        if (made === undefined) throw error;
        return write(made);
      }
    },
    remove: async (key, by) => {
      const row = await rowAt(key);
      if (row === undefined) return false;
      await collections().deleteEntry(slug(), row.id, asSystem(by));
      return true;
    },
    history: async key => {
      const row = await rowAt(key);
      if (row === undefined) return [];
      const versions = await site.services.versions.list(
        refOf(row),
        { limit: HISTORY_LIMIT },
        { as: "system" }
      );
      return versions.map(entryOf);
    },
    version: async (key, versionNo) => {
      const row = await rowAt(key);
      if (row === undefined) return null;
      const version = await site.services.versions
        .get(refOf(row), versionNo, { as: "system" })
        .catch((error: unknown) => {
          if (NextlyError.isCode(error, "NOT_FOUND")) return null;
          throw error;
        });
      if (version === null) return null;
      const snapshot = isRecord(version.snapshot) ? version.snapshot : {};
      return {
        ...entryOf(version),
        text: stringOr(snapshot["text"]),
        terms: termsOf(snapshot["terms"]),
      };
    },
  };
}

/** A version as a history lists it. */
function entryOf(version: {
  readonly versionNo: number | null;
  readonly createdBy: string | null;
  readonly createdAt: Date | string;
}): InstructionVersionEntry {
  return {
    version: version.versionNo,
    savedBy: version.createdBy,
    savedAt: new Date(version.createdAt).toISOString(),
  };
}

/** The values of the brand voice's row. */
export function brandVoiceRow(text: string): RowValues {
  return {
    partKey: BRAND_VOICE_KEY,
    kind: "brand-voice",
    contentType: null,
    field: null,
    text,
    terms: null,
  };
}

/** The values of the protected terms' row. */
export function protectedTermsRow(terms: readonly string[]): RowValues {
  return {
    partKey: PROTECTED_TERMS_KEY,
    kind: "protected-terms",
    contentType: null,
    field: null,
    text: null,
    terms: [...terms],
  };
}

/** The values of an instruction's row. */
export function instructionRow(
  target: InstructionTarget,
  text: string
): RowValues {
  return {
    partKey: instructionKey(target),
    kind: "instruction",
    contentType: target.collection,
    field: target.field,
    text,
    terms: null,
  };
}
