/**
 * What content differs between two sites.
 *
 * Each site summarises only what the person asking may read there: for every
 * collection and Single, how many entries it holds and, for each entry, its
 * id, its title where the title is readable, and a short hash of each
 * readable field's value. No value leaves a site, only its hash, and a field
 * the person may not read is never hashed, so nothing they may not see can
 * be told from the comparison.
 *
 * The comparison matches entries by id (a copy between sites keeps them),
 * and compares only the fields readable on both sides: a field readable on
 * one side alone is named as not compared, never as changed or as the same.
 *
 * @module domains/environments/diff/content
 * @experimental
 */
import { createHash } from "node:crypto";

import { z } from "zod";

/** Collections and Singles, in the order a comparison lists them. */
export const CONTENT_SCOPE_KINDS = ["collection", "single"] as const;

/**
 * One entry as a site summarises it: its id, its title where the person may
 * read it, and a hash per readable field.
 *
 * @experimental
 */
export const contentEntrySummarySchema = z.object({
  id: z.string(),
  title: z.string().nullable(),
  fields: z.record(z.string(), z.string()),
});

/**
 * One collection or Single as a site summarises it. `readable` false where
 * the person may not read it there, with no count and no entries, so a
 * refused scope says only that it exists.
 *
 * @experimental
 */
export const contentScopeSummarySchema = z.object({
  kind: z.enum(CONTENT_SCOPE_KINDS),
  slug: z.string(),
  readable: z.boolean(),
  /** The fields the person may read here: the only ones hashed. */
  fields: z.array(z.string()),
  count: z.number().int().nonnegative().nullable(),
  entries: z.array(contentEntrySummarySchema),
});

/** @experimental */
export type ContentEntrySummary = z.output<typeof contentEntrySummarySchema>;
/** @experimental */
export type ContentScopeSummary = z.output<typeof contentScopeSummarySchema>;

/**
 * A site's whole summary, named by the saved site it came from, with the
 * schema version the site reports.
 *
 * @experimental
 */
export interface SiteContentSummary {
  readonly site: string;
  readonly schemaVersion: string | null;
  readonly scopes: readonly ContentScopeSummary[];
}

/** An entry a comparison names. @experimental */
export const entryRefSchema = z.object({
  id: z.string(),
  title: z.string().nullable(),
});

/** An entry both sites hold, whose readable fields differ. @experimental */
export const changedEntrySchema = entryRefSchema.extend({
  /** The fields readable on both sides whose values differ, by name. */
  fields: z.array(z.string()),
});

/**
 * How a collection or Single compares:
 * - `same`: readable on both sides, and nothing compared differs;
 * - `differs`: readable on both sides, and something does;
 * - `only-from` / `only-to`: only one site has it;
 * - `not-readable`: both have it, and the person may not read it on one or
 *   both, so nothing of it is compared.
 */
export const SCOPE_STATES = [
  "same",
  "differs",
  "only-from",
  "only-to",
  "not-readable",
] as const;

/** One side of a scope's comparison: whether the person could read it, and its count. */
const scopeSideSchema = z.object({
  readable: z.boolean(),
  count: z.number().int().nonnegative().nullable(),
});

/** @experimental */
export const scopeDiffSchema = z.object({
  kind: z.enum(CONTENT_SCOPE_KINDS),
  slug: z.string(),
  state: z.enum(SCOPE_STATES),
  from: scopeSideSchema,
  to: scopeSideSchema,
  /** On the second site and not the first. */
  added: z.array(entryRefSchema),
  changed: z.array(changedEntrySchema),
  /** On the first site and not the second. */
  missing: z.array(entryRefSchema),
  /** Fields readable on one side only, never compared. */
  notCompared: z.array(z.string()),
});

const comparedSiteSchema = z.object({
  site: z.string(),
  schemaVersion: z.string().nullable(),
});

/** @experimental */
export const contentDiffSchema = z.object({
  from: comparedSiteSchema,
  to: comparedSiteSchema,
  scopes: z.array(scopeDiffSchema),
  /** Whether every scope is the same on both sides. */
  same: z.boolean(),
});

/** @experimental */
export type EntryRef = z.output<typeof entryRefSchema>;
/** @experimental */
export type ChangedEntry = z.output<typeof changedEntrySchema>;
/** @experimental */
export type ScopeState = (typeof SCOPE_STATES)[number];
/** @experimental */
export type ScopeSide = z.output<typeof scopeSideSchema>;
/** @experimental */
export type ScopeDiff = z.output<typeof scopeDiffSchema>;
/** @experimental */
export type ContentDiff = z.output<typeof contentDiffSchema>;

/**
 * `value` as one string, the same for the same value: object keys sorted at
 * every depth, `undefined` (no value) told apart from `null`, and a key
 * holding `undefined` left out, as JSON leaves it.
 */
function canonical(value: unknown): string {
  if (value === undefined) return "u";
  if (value === null || typeof value !== "object") {
    return `j${JSON.stringify(value)}`;
  }
  if (value instanceof Date) return `j${JSON.stringify(value.toISOString())}`;
  if (Array.isArray(value)) {
    return `[${value.map(item => canonical(item)).join(",")}]`;
  }
  const keys = Object.keys(value)
    .filter(key => (value as Record<string, unknown>)[key] !== undefined)
    .sort();
  return `{${keys
    .map(
      key =>
        `${JSON.stringify(key)}:${canonical((value as Record<string, unknown>)[key])}`
    )
    .join(",")}}`;
}

/**
 * A field value's hash, as a site summary carries it: the first 16 hex
 * characters of the SHA-256 of its canonical form. Enough to tell two values
 * apart; never the value.
 *
 * @experimental
 */
export function fieldHash(value: unknown): string {
  return createHash("sha256")
    .update(canonical(value))
    .digest("hex")
    .slice(0, 16);
}

/** The hash an entry's summary gives a field it holds no value for. */
const NO_VALUE = fieldHash(undefined);

const byId = (a: EntryRef, b: EntryRef): number =>
  a.id < b.id ? -1 : a.id > b.id ? 1 : 0;

/** A scope's side as the comparison shows it; a side that lacks the scope reads as not readable. */
function sideOf(scope: ContentScopeSummary | undefined): ScopeSide {
  return scope === undefined
    ? { readable: false, count: null }
    : { readable: scope.readable, count: scope.readable ? scope.count : null };
}

/** The entries `from` and `to` hold of one scope readable on both, compared. */
function compareEntries(
  from: ContentScopeSummary,
  to: ContentScopeSummary
): Pick<ScopeDiff, "added" | "changed" | "missing" | "notCompared"> {
  const toFields = new Set(to.fields);
  const fromFields = new Set(from.fields);
  const compared = from.fields.filter(field => toFields.has(field));
  const notCompared = [
    ...from.fields.filter(field => !toFields.has(field)),
    ...to.fields.filter(field => !fromFields.has(field)),
  ].sort();

  const fromById = new Map(from.entries.map(entry => [entry.id, entry]));
  const toById = new Map(to.entries.map(entry => [entry.id, entry]));

  const added: EntryRef[] = [];
  const changed: ChangedEntry[] = [];
  for (const entry of to.entries) {
    const before = fromById.get(entry.id);
    if (before === undefined) {
      added.push({ id: entry.id, title: entry.title });
      continue;
    }
    const fields = compared.filter(
      field =>
        (before.fields[field] ?? NO_VALUE) !== (entry.fields[field] ?? NO_VALUE)
    );
    if (fields.length > 0) {
      changed.push({ id: entry.id, title: entry.title, fields });
    }
  }
  const missing: EntryRef[] = from.entries
    .filter(entry => !toById.has(entry.id))
    .map(entry => ({ id: entry.id, title: entry.title }));

  return {
    added: added.sort(byId),
    changed: changed.sort(byId),
    missing: missing.sort(byId),
    notCompared,
  };
}

/** One scope, as it compares between the two sites. */
function compareScope(
  kind: ContentScopeSummary["kind"],
  slug: string,
  from: ContentScopeSummary | undefined,
  to: ContentScopeSummary | undefined
): ScopeDiff {
  const nothing = { added: [], changed: [], missing: [], notCompared: [] };
  const sides = { from: sideOf(from), to: sideOf(to) };
  if (from === undefined || to === undefined) {
    return {
      kind,
      slug,
      state: from === undefined ? "only-to" : "only-from",
      ...sides,
      ...nothing,
    };
  }
  // Nothing of a scope the person may not read on one side is compared, so
  // nothing read on the other side is shown against it.
  if (!from.readable || !to.readable) {
    return { kind, slug, state: "not-readable", ...sides, ...nothing };
  }
  const entries = compareEntries(from, to);
  const differs =
    from.count !== to.count ||
    entries.added.length > 0 ||
    entries.changed.length > 0 ||
    entries.missing.length > 0;
  return {
    kind,
    slug,
    state: differs ? "differs" : "same",
    ...sides,
    ...entries,
  };
}

/** A scope's key: its kind and slug. */
const keyOf = (scope: Pick<ContentScopeSummary, "kind" | "slug">): string =>
  `${scope.kind}:${scope.slug}`;

/**
 * What `to` holds next to `from`: per collection and Single, both counts and
 * the entries added, changed and missing on `to`, collections before Singles,
 * each by slug.
 *
 * @experimental
 */
export function compareContent(
  from: SiteContentSummary,
  to: SiteContentSummary
): ContentDiff {
  const fromScopes = new Map(from.scopes.map(scope => [keyOf(scope), scope]));
  const toScopes = new Map(to.scopes.map(scope => [keyOf(scope), scope]));
  const keys = new Map<string, Pick<ContentScopeSummary, "kind" | "slug">>();
  for (const scope of [...from.scopes, ...to.scopes]) {
    keys.set(keyOf(scope), { kind: scope.kind, slug: scope.slug });
  }
  const scopes = [...keys.entries()]
    .sort(([, a], [, b]) => {
      const byKind =
        CONTENT_SCOPE_KINDS.indexOf(a.kind) -
        CONTENT_SCOPE_KINDS.indexOf(b.kind);
      if (byKind !== 0) return byKind;
      return a.slug < b.slug ? -1 : a.slug > b.slug ? 1 : 0;
    })
    .map(([key, scope]) =>
      compareScope(
        scope.kind,
        scope.slug,
        fromScopes.get(key),
        toScopes.get(key)
      )
    );
  return {
    from: { site: from.site, schemaVersion: from.schemaVersion },
    to: { site: to.site, schemaVersion: to.schemaVersion },
    scopes,
    same: scopes.every(scope => scope.state === "same"),
  };
}
