/**
 * Which stored documents still reference some shared styles or variables,
 * read from the documents themselves rather than from a usage index.
 *
 * The index is the fast answer and it can be wrong low: two saves of one
 * document that interleave can each remove the usage row the other wrote
 * (`class-usage-maintenance`), leaving a document that applies a style while
 * the index is healthy and counts zero. A zero is therefore not proof of
 * non-use, and removing a style is the one act that turns an under-count into
 * lost styling. So removal reads the documents again, just before it writes.
 *
 * ## What it reads
 *
 * Every collection and every live Single that declares a blocks field the
 * builder opens (the same reading the site-style route's access gate uses),
 * each collection a page of 100 rows at a time, as the system: this is a
 * safety check, not an answer to the caller, so a document the caller may not
 * read still holds a style. Each blocks field's stored document is walked by
 * the extractor the caller names, which is the walk its index records from
 * (`classUsageOf` for shared styles, `tokenUsageOf` for variables), so the
 * rescan and the index cannot disagree about what a reference is.
 *
 * ## Every stored form
 *
 * A list read gives a collection row as stored in the default language,
 * without its pending working draft. A removal is the one act that turns a
 * use the rescan missed into lost styling, so each listed row is read again
 * in every other form it may be stored in: each of the site's languages, and
 * the working draft in each, by the by-id read the usage index is maintained
 * through (`class-usage-runtime`), so the two agree on what each form is. A
 * Single is read in the same forms. A form that cannot be read refuses the
 * removal rather than being taken for one using nothing.
 *
 * That costs a read per form of each document, which only a removal pays.
 *
 * @module shared-style-rescan
 */
import { NextlyError } from "@nextlyhq/plugin-sdk";

import type { StoredDocumentForm } from "./class-usage-runtime";
import { SHARED_STYLE_IN_USE_CODE } from "./library-contract";
import { walkPages } from "./paged-walk";
import type { BuilderDocumentType } from "./site-style-route";
import { storedValuesAt } from "./stored-blocks-values";
// The one bounded race, so naming a refused use is held to a time box as
// every other bounded read is.
import { TIMED_OUT, within } from "./within-time";

/**
 * How long a removal may spend counting the pages, where the usage index is
 * not whole, before it judges: long enough to count a small site in one go,
 * short enough that the request stays responsive. A site larger than that is
 * refused as not counted yet; the next removal, or a scheduler, counts on.
 * Naming the first use a refusal names is held to a box of the same length.
 */
export const REMOVAL_COUNT_MS = 5_000;

/** How many rows one read of a collection asks for. */
export const RESCAN_PAGE_SIZE = 100;

/**
 * A guard against a store whose paging never says it is done, counted in
 * pages requested. Reaching it means the store is answering wrongly, not that
 * the site is large: 100 rows a page, this is a million documents per
 * collection.
 */
const RESCAN_PAGES_MAX = 10_000;

/**
 * The references one stored blocks value holds, by the walk an index records
 * from. Handed in, so one rescan serves every index.
 */
export type ReferencesOf = (stored: unknown) => readonly string[];

/** One stored document that still references a style. */
export interface StoredUse {
  readonly kind: "collection" | "single";
  /** The collection or Single holding it. */
  readonly slug: string;
  /** The document's id; empty for a Single, which is addressed by slug. */
  readonly id: string;
  /** The Single's label, which is how it is named; absent for a collection row. */
  readonly label?: string;
}

/** The stored documents the rescan reads, past every access rule. */
export interface StoredDocuments {
  /** Every collection declaring a blocks field the builder opens. */
  collections(): Promise<readonly BuilderDocumentType[]>;
  /** Every live Single declaring a blocks field the builder opens. */
  singles(): Promise<readonly BuilderDocumentType[]>;
  /**
   * The next rows of a collection, ordered by id, after the id named (from the
   * first when none is), with the blocks fields at `type.paths` and the id.
   */
  rowsAfter(
    type: BuilderDocumentType,
    after: string | undefined
  ): Promise<{ items: readonly unknown[]; hasNext: boolean }>;
  /**
   * Some rows' stored forms beyond the listed one, by id: each one's document
   * in each of the site's languages, and its pending working draft in each.
   * Asked for a page of rows at once, so a reader can answer a form for all of
   * them in one read where it can. A form a row does not have is left out;
   * one that cannot be read throws.
   */
  rowsForms(
    type: BuilderDocumentType,
    ids: readonly string[]
  ): Promise<ReadonlyMap<string, readonly unknown[]>>;
  /**
   * A Single's stored forms: its document and its pending draft, in each of
   * the site's languages.
   */
  singleForms(type: BuilderDocumentType): Promise<readonly unknown[]>;
}

/**
 * Some rows' stored forms beyond the listed one, by id, as {@link StoredDocuments.rowsForms}
 * answers them: for each form, its published copy of every row at once (`published`, one read
 * for the lot), and its working draft row by row (`draft`), since only a read by id overlays one.
 * `forms` are those to read: the listed one, the row already in hand, is left out by the caller.
 */
export async function formsOfRows(
  ids: readonly string[],
  forms: readonly StoredDocumentForm[],
  read: {
    readonly published: (
      form: StoredDocumentForm
    ) => Promise<readonly unknown[]>;
    readonly draft: (id: string, form: StoredDocumentForm) => Promise<unknown>;
  }
): Promise<ReadonlyMap<string, readonly unknown[]>> {
  const found = new Map<string, unknown[]>(ids.map(id => [id, []]));
  for (const form of forms) {
    if (form.variant === "draft") {
      for (const id of ids) {
        const draft = await read.draft(id, form);
        if (draft !== undefined) found.get(id)?.push(draft);
      }
      continue;
    }
    for (const row of await read.published(form)) {
      const id = (row as { id?: unknown } | null)?.id;
      found.get(String(id))?.push(row);
    }
  }
  return found;
}

/**
 * `documents`, read only until `signal` is aborted where a caller gave one
 * ({@link stoppedBy}), and unchanged where it gave none: what each
 * {@link StillUsed} reads its walk through.
 */
export function stoppedByIfGiven(
  documents: StoredDocuments,
  signal: AbortSignal | undefined
): StoredDocuments {
  return signal === undefined ? documents : stoppedBy(documents, signal);
}

/**
 * The same stored documents, read only until `signal` is aborted: every read
 * asked after that throws instead of reaching the database. A walk whose
 * answer nobody waits for any more (its time ran out) stops at its next read,
 * rather than going on through every page of every collection.
 */
export function stoppedBy(
  documents: StoredDocuments,
  signal: AbortSignal
): StoredDocuments {
  const reading = <T>(read: () => Promise<T>): Promise<T> => {
    if (signal.aborted) {
      return Promise.reject(
        NextlyError.internal({
          logContext: { reason: "stored-document-walk-stopped" },
        })
      );
    }
    return read();
  };
  return {
    collections: () => reading(() => documents.collections()),
    singles: () => reading(() => documents.singles()),
    rowsAfter: (type, after) => reading(() => documents.rowsAfter(type, after)),
    rowsForms: (type, ids) => reading(() => documents.rowsForms(type, ids)),
    singleForms: type => reading(() => documents.singleForms(type)),
  };
}

/**
 * Whether a stored row's blocks fields reference any of `ids`. A field inside
 * a repeater's rows is read in every row (`storedValuesAt`), so a style used
 * in one row alone still counts as used.
 */
export function referencesAny(
  row: unknown,
  paths: readonly string[],
  ids: ReadonlySet<string>,
  referencesOf: ReferencesOf
): boolean {
  return paths.some(path =>
    storedValuesAt(row, path).some(value =>
      referencesOf(value).some(id => ids.has(id))
    )
  );
}

/** A listed row's id as the cursor reads it, or `undefined` when it has none. */
function rowId(row: unknown): string | undefined {
  if (typeof row !== "object" || row === null) return undefined;
  const id = (row as { id?: unknown }).id;
  if (typeof id === "number") return String(id);
  return typeof id === "string" && id !== "" ? id : undefined;
}

/**
 * Which of some listed rows any other stored form of references one of `ids`,
 * the forms of all of them read at once. A form that cannot be read is
 * refused, so the removal fails closed rather than passing over a use it
 * could not see.
 */
async function otherFormsReferencing(
  type: BuilderDocumentType,
  rows: readonly string[],
  ids: ReadonlySet<string>,
  documents: StoredDocuments,
  referencesOf: ReferencesOf
): Promise<ReadonlySet<string>> {
  if (rows.length === 0) return new Set();
  let forms: ReadonlyMap<string, readonly unknown[]>;
  try {
    forms = await documents.rowsForms(type, rows);
  } catch (error) {
    throw NextlyError.internal({
      ...(error instanceof Error ? { cause: error } : {}),
      logContext: {
        reason: "shared-style-rescan-form-unreadable",
        collection: type.slug,
        ids: rows,
      },
    });
  }
  return new Set(
    rows.filter(id =>
      (forms.get(id) ?? []).some(form =>
        referencesAny(form, type.paths, ids, referencesOf)
      )
    )
  );
}

/**
 * The rows of one collection that reference any of `ids`.
 *
 * Paged by id rather than by offset: a document deleted behind an offset
 * shifts a later one back past the boundary, and a live document would be
 * skipped, which is the miss this read exists to prevent.
 */
async function collectionUses(
  type: BuilderDocumentType,
  ids: ReadonlySet<string>,
  documents: StoredDocuments,
  referencesOf: ReferencesOf
): Promise<StoredUse[]> {
  const uses: StoredUse[] = [];
  let after: string | undefined;
  await walkPages({
    fetchPage: async () => {
      const page = await documents.rowsAfter(type, after);
      return { items: [...page.items], meta: { hasNext: page.hasNext } };
    },
    onPage: async items => {
      const listed: { id: string; uses: boolean }[] = [];
      for (const row of items) {
        const id = rowId(row);
        // A row with no id cannot move the cursor or be named, and skipping
        // it could pass over a document that uses a style; refused, so the
        // removal fails closed.
        if (id === undefined) {
          throw NextlyError.internal({
            logContext: {
              reason: "shared-style-rescan-row-without-id",
              collection: type.slug,
            },
          });
        }
        listed.push({
          id,
          uses: referencesAny(row, type.paths, ids, referencesOf),
        });
      }
      // The other forms only of the rows whose listed form names none, all of the page's at once.
      const others = await otherFormsReferencing(
        type,
        listed.filter(row => !row.uses).map(row => row.id),
        ids,
        documents,
        referencesOf
      );
      for (const row of listed) {
        if (row.uses || others.has(row.id)) {
          uses.push({ kind: "collection", slug: type.slug, id: row.id });
        }
        after = row.id;
      }
    },
    maxPages: RESCAN_PAGES_MAX,
    describe: `the "${type.slug}" documents`,
  });
  return uses;
}

/**
 * Every stored document that still references any of `ids`: each collection
 * the builder opens, row by row, then each live Single the builder opens.
 */
export async function storedUsesOf(
  ids: readonly string[],
  documents: StoredDocuments,
  referencesOf: ReferencesOf
): Promise<StoredUse[]> {
  if (ids.length === 0) return [];
  const asked = new Set(ids);
  const uses: StoredUse[] = [];
  for (const type of await documents.collections()) {
    uses.push(...(await collectionUses(type, asked, documents, referencesOf)));
  }
  for (const type of await documents.singles()) {
    const forms = await documents.singleForms(type);
    if (
      forms.some(form => referencesAny(form, type.paths, asked, referencesOf))
    ) {
      uses.push({
        kind: "single",
        slug: type.slug,
        id: "",
        label: type.label ?? type.slug,
      });
    }
  }
  return uses;
}

/**
 * The refusal's words for styles still used on `count` documents, naming the
 * first the caller may open: "Still used on Home and 2 more. Remove it from
 * those pages first." `styles` is how many styles were asked to be removed.
 */
export function stillUsedMessage(
  count: number,
  firstReadable: string | undefined,
  styles: number
): string {
  const it = styles === 1 ? "it" : "them";
  if (firstReadable === undefined) {
    const pages = count === 1 ? "1 page" : `${count} pages`;
    return `Still used on ${pages} you can't open. Ask someone who can open ${count === 1 ? "it" : "them"} to remove ${it} first.`;
  }
  const more = count > 1 ? ` and ${count - 1} more` : "";
  const those = count === 1 ? "that page" : "those pages";
  return `Still used on ${firstReadable}${more}. Remove ${it} from ${those} first.`;
}

/**
 * The refusal's words for references still stored on `count` documents: the
 * first one the caller may open named where the caller was asked and answered
 * in time (`canName`), else the documents only counted, as for a write whose
 * author cannot be asked.
 */
function stillUsedWords(
  count: number,
  first: string | undefined,
  removing: number,
  canName: boolean
): string {
  if (canName) return stillUsedMessage(count, first, removing);
  // Counted in pages, as the named refusal counts what it can't open, so the
  // two read alike whichever one the author meets.
  const it = removing === 1 ? "it" : "them";
  const pages = count === 1 ? "1 page" : `${count} pages`;
  const those = count === 1 ? "that page" : "those pages";
  return `Still used on ${pages}. Remove ${it} from ${those} first.`;
}

/**
 * The stored documents' own answer to whether some shared styles or
 * variables are still referenced, and how the first use the caller may open
 * is named; without `firstReadable`, no document is named.
 */
export interface StillUsed {
  /**
   * Every stored document still referencing any of the ids, read past access.
   * `signal`, when given, is aborted once the caller stops waiting: a walk
   * reads through {@link stoppedBy} with it, so it stops at its next read.
   */
  uses(
    ids: readonly string[],
    signal?: AbortSignal
  ): Promise<readonly StoredUse[]>;
  /** The title of the first of these the caller may open, if any. */
  firstReadable?(uses: readonly StoredUse[]): Promise<string | undefined>;
}

/**
 * What asking for the first use the caller may open answered: its title, or
 * `undefined` where the caller may open none of them; or not answered, where
 * no one can be asked or the answer did not come in time.
 */
export type FirstNamed =
  | { readonly answered: true; readonly title: string | undefined }
  | { readonly answered: false };

/**
 * The first of `uses` the caller may open, asked within `ms`: the one way a
 * refusal names a use, for both removals. A refusal is decided before its
 * use is named, so a lookup that stalls (a slow read of the caller's rows)
 * must not hold the refusal back: once the time is spent it answers
 * unanswered, and the refusal counts the uses instead. Time already spent
 * asks nothing. A lookup still running then is left to finish unobserved; it
 * writes nothing.
 */
export async function firstReadableWithin(
  namer: Pick<StillUsed, "firstReadable">,
  uses: readonly StoredUse[],
  ms: number
): Promise<FirstNamed> {
  if (namer.firstReadable === undefined || ms <= 0) return { answered: false };
  const title = await within(namer.firstReadable(uses), ms);
  return title === TIMED_OUT ? { answered: false } : { answered: true, title };
}

/**
 * The words a removal is refused in when its walk of the stored pages ran out
 * of time: nothing was removed, and it can be tried again. A conflict, as every
 * removal refused for a reason other than a use is (`removalRefusalOf`), so
 * the in-use code never marks a removal no page was found to use.
 */
export const USES_NOT_CHECKED_MESSAGE =
  "Nothing was removed. The site's pages could not all be checked in time. Try again shortly.";

function usesNotCheckedRefusal(
  ids: readonly string[],
  logKey: string
): NextlyError {
  return NextlyError.conflict({
    reason: "state",
    message: USES_NOT_CHECKED_MESSAGE,
    logContext: { [logKey]: ids, cause: "stored-uses-timed-out" },
  });
}

/**
 * Refuse, with the in-use refusal, when a stored document still references
 * any of the ids: the stored documents' own answer, read past the index,
 * which every removal of a shared style or a variable asks. One
 * implementation for both, so the two refusals cannot drift. `logKey` names
 * what the ids are in the server log (`classIds`, `variableIds`).
 *
 * The walk itself is held to {@link REMOVAL_COUNT_MS}, the removal's time box,
 * as the uncovered pages' reads are: past it the removal is refused, nothing
 * removed, and the walk is told to stop, since an answer nobody waits for is
 * not worth the rest of the reads. A walk that fails fails as before.
 *
 * The first use is named within {@link REMOVAL_COUNT_MS}; past it the uses
 * are counted, as for a write whose author cannot be asked, so the refusal
 * never waits on its own wording and never says a page cannot be opened
 * when that was not found out.
 */
export async function refuseStoredUses(
  ids: readonly string[],
  stillUsed: StillUsed,
  logKey: string
): Promise<void> {
  const stop = new AbortController();
  const uses = await within(stillUsed.uses(ids, stop.signal), REMOVAL_COUNT_MS);
  if (uses === TIMED_OUT) {
    stop.abort();
    throw usesNotCheckedRefusal(ids, logKey);
  }
  if (uses.length === 0) return;
  const named = await firstReadableWithin(stillUsed, uses, REMOVAL_COUNT_MS);
  const message = stillUsedWords(
    uses.length,
    named.answered ? named.title : undefined,
    ids.length,
    named.answered
  );
  throw NextlyError.validation({
    errors: [{ path: "", code: SHARED_STYLE_IN_USE_CODE, message }],
    logContext: {
      [logKey]: ids,
      uses: uses.map(use => `${use.kind}:${use.slug}:${use.id}`),
    },
  });
}
