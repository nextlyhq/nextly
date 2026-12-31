/**
 * Design changes that wait for Publish.
 *
 * The Site Style Single's three design sections (variables, font faces and
 * shared styles) hold the site's design as authors are shaping it: what the
 * builder, its canvas and Preview draw. Beside them the Single keeps one more
 * field, the design changes still waiting to be published: for each design
 * value an author changed, the value the live site still uses, who changed it
 * and when. A published page reads the sections with those values put back
 * ({@link publishedSections}), so a change reaches visitors only once it is
 * published, and a site upgrading from before this field existed has none
 * waiting: its stored values are what it publishes.
 *
 * One design value is one entry an author edits as a whole: a variable (by
 * its identity), a Default text row, a font face, a shared style (by id), and
 * each other design setting of the variables section, such as the fluid
 * text range Design's Type tab sets, which waits with the sizes it remakes so
 * the live site keeps one range. The screen sizes, the CSS variable prefix
 * and dark mode are not design values: they are changed in Settings and
 * reach the site at once. A setting the site's code locks never waits: the
 * Single refuses a write of it. A shared style's lock is not one either:
 * locking holds a style as it is and changes nothing a page draws.
 *
 * Why the values the live site uses are kept, rather than a whole published
 * copy: everything that is not waiting stays one stored value, so a setting
 * changed in Settings, a write made by the server's own code, and every guard
 * the Single runs over its sections keep working on one copy; and publishing
 * or discarding one value touches that value alone.
 *
 * Pure: no database, no React. The Single's write hook, the routes that
 * publish and discard, the published read and the editor's list all derive
 * from these functions, so they cannot disagree on what a value is.
 *
 * @module site-style-drafts
 */
import {
  isPlainRecord,
  resolveSiteTokens,
  SITE_TEXT_LABELS,
  tokenDisplayLabel,
  tokenIdentity,
  type SiteToken,
} from "@nextlyhq/blocks-engine";

import { faceIdentity, type SiteStyleData } from "./site-style";
import {
  readStoredJson,
  sameStoredValue,
  storedValueText,
} from "./stored-json";

/** The Single's field the waiting design changes are stored in. */
export const DESIGN_CHANGES_FIELD = "designChanges";

/** Where "Publish design changes" publishes the changes its list shows. */
export const DESIGN_CHANGES_PUBLISH_ROUTE_PATH = "/site/style/changes/publish";

/** Where "Publish design changes" discards one change, or all of them. */
export const DESIGN_CHANGES_DISCARD_ROUTE_PATH = "/site/style/changes/discard";

/**
 * The most changes one publish or discard names: well above what a whole
 * import of variables and styles leaves waiting, since the list publishes
 * every change in one request, all or nothing.
 */
export const DESIGN_CHANGES_MAX = 5000;

/** The three sections a design change is made in, as stored or as written. */
export interface DesignSections {
  readonly tokens: unknown;
  readonly fonts: unknown;
  readonly classes: unknown;
}

/** One design value waiting to be published. */
export interface PendingDesignChange {
  /** Whether the live site stored a value of its own for it. */
  readonly had: boolean;
  /** That value, where `had`; otherwise absent, and the code's value is live. */
  readonly before?: unknown;
  /** The account that last changed it, where a person did. */
  readonly by?: string;
  /** When it was last changed, as an ISO time. */
  readonly at: string;
}

/** Who last settled a design value (published or discarded it), and when. */
export interface SettledDesignValue {
  readonly by?: string;
  readonly at: string;
}

/**
 * One change as a list showed it: its value's key, and a digest of each side
 * (the value the live site used, the value waiting), derived from the values
 * themselves. A mark cannot go stale or repeat: it names those two values,
 * whatever wrote them and when, and stays a few bytes whatever they hold.
 */
export interface DesignChangeMark {
  readonly key: string;
  readonly before: string;
  readonly after: string;
}

/**
 * The stored field: what waits, and who last settled each value, publishing
 * or discarding it, which a refused publish names.
 */
export interface StoredDesignChanges {
  readonly pending: Readonly<Record<string, PendingDesignChange>>;
  readonly settled: Readonly<Record<string, SettledDesignValue>>;
}

/**
 * The site style as the editor reads it: the stored sections as the builder
 * draws them, the version, and the design changes waiting to be published.
 * `designChanges` is absent from an answer of a server without it, which
 * reads as nothing waiting.
 */
export interface EditorSiteStyle {
  readonly tokens: unknown;
  readonly fonts: unknown;
  readonly classes: unknown;
  readonly breakpoints: unknown;
  readonly _rev?: string;
  readonly designChanges?: StoredDesignChanges;
}

/** Nothing waiting and nothing recorded: a site that has published nothing since. */
export const NO_DESIGN_CHANGES: StoredDesignChanges = {
  pending: {},
  settled: {},
};

/**
 * The keys of the variables section that are not design values: the site's
 * settings, which Settings changes at once, and the two lists the section
 * holds entries in, whose entries are values of their own.
 */
const NOT_DESIGN_TOKEN_KEYS: ReadonlySet<string> = new Set([
  "tokens",
  "siteText",
  "prefix",
  "darkMode",
  // Display-only: they order and filter what the Design panel and the
  // pickers list, and change nothing a page draws.
  "order",
  "builtInColoursShown",
]);

/**
 * Whether `key` names a design value: one of the kinds below, and for the
 * variables section's own keys, a design setting rather than a site setting.
 */
function isDesignValueKey(key: string): boolean {
  const split = key.indexOf(":");
  if (split <= 0 || split === key.length - 1) return false;
  const kind = key.slice(0, split);
  if (kind === "tokens")
    return !NOT_DESIGN_TOKEN_KEYS.has(key.slice(split + 1));
  return ["token", "text", "font", "style"].includes(kind);
}

/** What `withValue` writes for a value the target is to hold none of. */
const NONE: unique symbol = Symbol("no design value");
type ValueOrNone = unknown;

/** A section as stored or as written, read as its value; SQLite hands back text. */
function sectionValue(raw: unknown): unknown {
  return readStoredJson(raw) ?? null;
}

/** The identity a stored variable entry is known by, or `undefined`. */
function variableKey(entry: unknown): string | undefined {
  if (!isPlainRecord(entry) || typeof entry.name !== "string") return undefined;
  if (entry.id !== undefined && typeof entry.id !== "string") return undefined;
  return tokenIdentity(entry as unknown as SiteToken);
}

/** The identity a stored font face is known by, or `undefined`. */
function faceKey(entry: unknown): string | undefined {
  if (!isPlainRecord(entry) || typeof entry.family !== "string") {
    return undefined;
  }
  return faceIdentity({
    family: entry.family,
    ...(typeof entry.weight === "string" || typeof entry.weight === "number"
      ? { weight: entry.weight as never }
      : {}),
    ...(typeof entry.style === "string" ? { style: entry.style } : {}),
    ...(typeof entry.unicodeRange === "string"
      ? { unicodeRange: entry.unicodeRange }
      : {}),
  });
}

/** The id a stored shared style is known by, or `undefined`. */
function styleKey(entry: unknown): string | undefined {
  return isPlainRecord(entry) && typeof entry.id === "string" && entry.id !== ""
    ? entry.id
    : undefined;
}

/** A shared style as a design value: everything but its lock. */
function styleValue(entry: Record<string, unknown>): Record<string, unknown> {
  const { locked: _locked, ...value } = entry;
  return value;
}

/** A design value's key: its kind and its identity, `<kind>:<identity>`. */
function designValueKey(kind: string, id: string): string {
  return `${kind}:${id}`;
}

/** The kind a shared style's design value is listed under. */
const STYLE_KIND = "style";

/**
 * The key a shared style's design value waits under, by the style's id: what
 * the page's Publish matches the styles a page draws with against.
 */
export function sharedStyleKey(id: string): string {
  return designValueKey(STYLE_KIND, id);
}

/** The kind a variable's design value is listed under. */
const VARIABLE_KIND = "token";

/**
 * The key a variable's design value waits under, by its identity: what the
 * page's Publish matches the new variables its styles name against.
 */
export function variableDesignKey(identity: string): string {
  return designValueKey(VARIABLE_KIND, identity);
}

/**
 * Every design value the sections hold, by key: `token:<identity>`,
 * `text:<row>`, `tokens:<setting>`, `font:<face>` and `style:<id>`. The first
 * entry of a list with a given identity is the one taken, as the compiler and
 * the Single's guards take it.
 */
export function designValues(sections: DesignSections): Map<string, unknown> {
  const values = new Map<string, unknown>();
  // The renderer's own precedence: a variable and a font face are merged by
  // identity, the last entry winning; a shared style is applied by the first
  // entry with its id.
  const last = (key: string, value: unknown) => {
    if (value !== undefined) values.set(key, value);
  };
  const first = (key: string, value: unknown) => {
    if (!values.has(key) && value !== undefined) values.set(key, value);
  };
  const tokens = sectionValue(sections.tokens);
  if (isPlainRecord(tokens)) addTokenValues(tokens, last);
  addListed(
    sectionValue(sections.fonts),
    "font",
    faceKey,
    entry => entry,
    last
  );
  addListed(
    sectionValue(sections.classes),
    STYLE_KIND,
    styleKey,
    entry => (isPlainRecord(entry) ? styleValue(entry) : undefined),
    first
  );
  return values;
}

/** Adds the design values of a variables section: its entries, rows and settings. */
function addTokenValues(
  tokens: Record<string, unknown>,
  add: (key: string, value: unknown) => void
): void {
  addListed(tokens.tokens, VARIABLE_KIND, variableKey, entry => entry, add);
  if (isPlainRecord(tokens.siteText)) {
    for (const [row, value] of Object.entries(tokens.siteText)) {
      add(`text:${row}`, value);
    }
  }
  for (const [key, value] of Object.entries(tokens)) {
    if (!NOT_DESIGN_TOKEN_KEYS.has(key)) add(`tokens:${key}`, value);
  }
}

/** Adds each entry of a list that has an identity, as `<kind>:<identity>`. */
function addListed(
  list: unknown,
  kind: string,
  keyOf: (entry: unknown) => string | undefined,
  valueOf: (entry: unknown) => unknown,
  add: (key: string, value: unknown) => void
): void {
  if (!Array.isArray(list)) return;
  for (const entry of list) {
    const id = keyOf(entry);
    if (id !== undefined) add(designValueKey(kind, id), valueOf(entry));
  }
}

/** Whether two readings of one value say the same: both absent, or equal. */
function sameValue(
  a: { has: boolean; value?: unknown },
  b: { has: boolean; value?: unknown }
): boolean {
  if (a.has !== b.has) return false;
  return !a.has || sameStoredValue(a.value, b.value);
}

/** One value of a reading by key, with whether it is there. */
function valueAt(
  values: ReadonlyMap<string, unknown>,
  key: string
): { has: boolean; value?: unknown } {
  return values.has(key)
    ? { has: true, value: values.get(key) }
    : { has: false };
}

/** The design values two readings hold differently, by key. */
function changedDesignKeys(
  before: DesignSections,
  after: DesignSections
): string[] {
  const was = designValues(before);
  const now = designValues(after);
  const keys = new Set([...was.keys(), ...now.keys()]);
  return [...keys].filter(
    key => !sameValue(valueAt(was, key), valueAt(now, key))
  );
}

/**
 * A list with the entry `keyOf` names `id` replaced, removed or appended.
 * Where the renderer takes the last entry of an identity (`lastWins`), every
 * entry of it is replaced by the one value, where the last one stood, so no
 * duplicate left beside it can draw instead.
 */
function listWith(
  list: unknown,
  id: string,
  keyOf: (entry: unknown) => string | undefined,
  value: ValueOrNone,
  options: {
    readonly lastWins?: boolean;
    readonly shape?: (next: unknown, current: unknown) => unknown;
  } = {}
): unknown[] {
  const entries = Array.isArray(list) ? list : [];
  const shape = options.shape ?? ((next: unknown) => next);
  if (value === NONE) return entries.filter(entry => keyOf(entry) !== id);
  if (options.lastWins === true) {
    let at = -1;
    entries.forEach((entry, index) => {
      if (keyOf(entry) === id) at = index;
    });
    if (at === -1) return [...entries, shape(value, undefined)];
    return entries.flatMap((entry, index) => {
      if (index === at) return [shape(value, entry)];
      return keyOf(entry) === id ? [] : [entry];
    });
  }
  const at = entries.findIndex(entry => keyOf(entry) === id);
  if (at === -1) return [...entries, shape(value, undefined)];
  return entries.map((entry, index) =>
    index === at ? shape(value, entry) : entry
  );
}

/** A record with `key` set to `value`, or taken out for `NONE`. */
function recordWith(
  record: unknown,
  key: string,
  value: ValueOrNone
): Record<string, unknown> {
  const held = isPlainRecord(record) ? record : {};
  if (value === NONE) {
    const { [key]: _gone, ...rest } = held;
    return rest;
  }
  return { ...held, [key]: value };
}

/**
 * The sections with one design value set to `value`, or taken out for
 * `NONE`: the one way a value is put back for the live site, discarded, or
 * carried. A shared style keeps the lock it has in these sections, since a
 * lock is not a design value.
 */
function withValue(
  sections: DesignSections,
  key: string,
  value: ValueOrNone
): DesignSections {
  const split = key.indexOf(":");
  const kind = key.slice(0, split);
  const id = key.slice(split + 1);
  if (kind === "token" || kind === "text" || kind === "tokens") {
    return {
      ...sections,
      tokens: tokensWith(sections.tokens, kind, id, value),
    };
  }
  if (kind === "font") {
    return {
      ...sections,
      fonts: listWith(sectionValue(sections.fonts), id, faceKey, value, {
        lastWins: true,
      }),
    };
  }
  return {
    ...sections,
    classes: listWith(sectionValue(sections.classes), id, styleKey, value, {
      shape: (next, current) =>
        isPlainRecord(current) && current.locked === true && isPlainRecord(next)
          ? { ...next, locked: true }
          : next,
    }),
  };
}

/**
 * The variables section with one of its values set to `value`, or taken out
 * for `NONE`: a variable (`token`, last-wins, as the renderer reads it), a
 * Default text row (`text`), or a design setting of the section (`tokens`).
 */
function tokensWith(
  section: unknown,
  kind: "token" | "text" | "tokens",
  id: string,
  value: ValueOrNone
): Record<string, unknown> {
  const tokens = sectionValue(section);
  const held = isPlainRecord(tokens) ? tokens : {};
  let next: Record<string, unknown>;
  if (kind === "token") {
    next = {
      ...held,
      tokens: listWith(held.tokens, id, variableKey, value, {
        lastWins: true,
      }),
    };
  } else if (kind === "text") {
    const rows = recordWith(held.siteText, id, value);
    const { siteText: _rows, ...rest } = held;
    next = Object.keys(rows).length === 0 ? rest : { ...rest, siteText: rows };
  } else {
    next = recordWith(held, id, value);
  }
  return Array.isArray(next.tokens) ? next : { ...next, tokens: [] };
}

/** A waiting change's value for the live site, or `NONE`. */
function liveValueOf(change: PendingDesignChange): ValueOrNone {
  return change.had ? change.before : NONE;
}

/** The stored field read as the waiting changes, empty where none is stored. */
export function readDesignChanges(raw: unknown): StoredDesignChanges {
  const held = readStoredJson(raw);
  if (!isPlainRecord(held)) return NO_DESIGN_CHANGES;
  return {
    pending: readEntries(held.pending, pendingChangeOf),
    settled: readEntries(held.settled, settledValueOf),
  };
}

/** A stored record of entries by design value, each read by `read`. */
function readEntries<T>(
  raw: unknown,
  read: (entry: Record<string, unknown>) => T | undefined
): Record<string, T> {
  const entries: Record<string, T> = {};
  if (!isPlainRecord(raw)) return entries;
  for (const [key, entry] of Object.entries(raw)) {
    // A key naming no design value is never read: a site setting reaches the
    // site at once, whatever a stored field says.
    if (!isDesignValueKey(key) || !isPlainRecord(entry)) continue;
    const value = read(entry);
    if (value !== undefined) entries[key] = value;
  }
  return entries;
}

/** One stored waiting change, or `undefined` where it is not readable. */
function pendingChangeOf(
  entry: Record<string, unknown>
): PendingDesignChange | undefined {
  if (typeof entry.had !== "boolean" || typeof entry.at !== "string") {
    return undefined;
  }
  // A value the live site had is its live value: without it, nothing could
  // be put back for visitors.
  if (entry.had && !Object.hasOwn(entry, "before")) return undefined;
  return {
    had: entry.had,
    ...(entry.had ? { before: entry.before } : {}),
    ...(typeof entry.by === "string" ? { by: entry.by } : {}),
    at: entry.at,
  };
}

/** Who last settled one value, or `undefined` where it is not readable. */
function settledValueOf(
  entry: Record<string, unknown>
): SettledDesignValue | undefined {
  if (typeof entry.at !== "string") return undefined;
  return {
    ...(typeof entry.by === "string" ? { by: entry.by } : {}),
    at: entry.at,
  };
}

/**
 * Why a stored or sent field is not one this module writes, each issue a
 * sentence; empty where it is. The field's own validation, so nothing the
 * published read would misread can be stored.
 */
export function designChangesIssues(raw: unknown): string[] {
  const held = readStoredJson(raw);
  if (held === null || held === undefined) return [];
  if (!isPlainRecord(held)) return ["Design changes must be an object."];
  return (["pending", "settled"] as const).flatMap(part =>
    partIssues(part, held[part])
  );
}

/** Why one part of the stored field is not one this module writes. */
function partIssues(part: "pending" | "settled", entries: unknown): string[] {
  if (entries === undefined) return [];
  if (!isPlainRecord(entries)) {
    return [`Design changes' ${part} must be an object.`];
  }
  const read = part === "pending" ? pendingChangeOf : settledValueOf;
  return Object.entries(entries).flatMap(([key, entry]) => {
    if (!isDesignValueKey(key)) return [`"${key}" is not a design value.`];
    return isPlainRecord(entry) && read(entry) !== undefined
      ? []
      : [`The design change of "${key}" is not readable.`];
  });
}

/**
 * The sections as the live site uses them: every waiting change put back to
 * the value the site published. The sections as they are where nothing waits,
 * which is every site that has not changed its design since.
 */
export function publishedSections(
  sections: DesignSections,
  changes: StoredDesignChanges
): DesignSections {
  let live = sections;
  for (const [key, change] of Object.entries(changes.pending)) {
    live = withValue(live, key, liveValueOf(change));
  }
  return live;
}

/** How a write to the design sections is recorded. */
export interface DesignWrite {
  /** The sections as stored before the write. */
  readonly before: DesignSections;
  /** The sections as the write leaves them. */
  readonly after: DesignSections;
  /** Who wrote it, where a person did. */
  readonly by?: string;
  /** When, as an ISO time. */
  readonly at: string;
}

/**
 * The waiting changes after an author's write of the design sections: each
 * value the write changes waits, with the value the live site uses kept from
 * the first change; a value changed back to that one waits no longer.
 */
export function draftedChanges(
  changes: StoredDesignChanges,
  write: DesignWrite
): StoredDesignChanges {
  const was = designValues(write.before);
  const now = designValues(write.after);
  const pending: Record<string, PendingDesignChange> = { ...changes.pending };
  for (const key of changedDesignKeys(write.before, write.after)) {
    const waiting = pending[key];
    const live = waiting ?? {
      had: was.has(key),
      ...(was.has(key) ? { before: was.get(key) } : {}),
      at: write.at,
    };
    const after = valueAt(now, key);
    const liveValue = live.had
      ? { has: true, value: live.before }
      : { has: false };
    if (sameValue(after, liveValue)) {
      delete pending[key];
      continue;
    }
    pending[key] = {
      had: live.had,
      ...(live.had ? { before: live.before } : {}),
      ...(write.by === undefined ? {} : { by: write.by }),
      at: write.at,
    };
  }
  return { ...changes, pending };
}

/**
 * The waiting changes after a write that does not itself wait (the server's
 * own, Settings'): it writes the live site, so each waiting value it changes
 * is settled as written, live and waiting no longer, recorded as settled by
 * its writer (nobody, for server code). A waiting value it leaves as it was
 * keeps waiting, and one already back at its live value waits no longer.
 */
export function liveWrittenChanges(
  changes: StoredDesignChanges,
  write: DesignWrite
): StoredDesignChanges {
  const written = new Set(changedDesignKeys(write.before, write.after));
  const now = designValues(write.after);
  const pending: Record<string, PendingDesignChange> = {};
  const settledKeys: string[] = [];
  for (const [key, change] of Object.entries(changes.pending)) {
    const back = sameValue(valueAt(now, key), {
      has: change.had,
      value: change.before,
    });
    if (written.has(key)) settledKeys.push(key);
    else if (!back) pending[key] = change;
  }
  if (Object.keys(pending).length === Object.keys(changes.pending).length) {
    return changes;
  }
  return {
    pending,
    settled: stampedSettled(changes, pending, settledKeys, write.after, {
      ...(write.by === undefined ? {} : { by: write.by }),
      at: write.at,
    }),
  };
}

/** What publishing or discarding names: the design values, by key. */
export type DesignChangeKeys = readonly string[];

/** Who settles values, and when. */
export interface SettleStamp {
  readonly by?: string;
  readonly at: string;
}

/**
 * The settled record with `keys` stamped, and bounded by the values the site
 * holds: a value no longer held, waiting or just settled is dropped from it.
 */
function stampedSettled(
  changes: StoredDesignChanges,
  pending: Readonly<Record<string, PendingDesignChange>>,
  keys: DesignChangeKeys,
  sections: DesignSections,
  stamp: SettleStamp
): Record<string, SettledDesignValue> {
  const settled: Record<string, SettledDesignValue> = { ...changes.settled };
  for (const key of keys) {
    settled[key] = {
      ...(stamp.by === undefined ? {} : { by: stamp.by }),
      at: stamp.at,
    };
  }
  const held = designValues(sections);
  for (const key of Object.keys(settled)) {
    if (!held.has(key) && !(key in pending) && !keys.includes(key)) {
      delete settled[key];
    }
  }
  return settled;
}

/** A side of a change as one short digest of its value. */
function sideDigest(side: { has: boolean; value?: unknown }): string {
  const text = side.has ? `1${storedValueText(side.value)}` : "0";
  // Two 32-bit FNV-1a passes, seeded apart: a digest names a value for a
  // staleness check, never for trust, and 64 bits keep two values a list
  // could show from sharing one.
  let a = 0x811c9dc5;
  let b = 0x01000193 ^ text.length;
  for (let at = 0; at < text.length; at += 1) {
    const code = text.charCodeAt(at);
    a = Math.imul(a ^ code, 0x01000193) >>> 0;
    b = Math.imul(b ^ code, 0x5bd1e995) >>> 0;
  }
  return `${a.toString(36)}.${b.toString(36)}`;
}

/** A listed change's mark: its key and the digest of each side. */
export function designChangeMark(
  change: Pick<DesignChange, "key" | "before" | "after">
): DesignChangeMark {
  return {
    key: change.key,
    before: sideDigest({ has: change.before.had, value: change.before.value }),
    after: sideDigest({ has: change.after.had, value: change.after.value }),
  };
}

/**
 * The waiting changes once `keys` are published: they wait no longer, and
 * each is recorded as settled by `stamp`.
 */
export function publishedChanges(
  changes: StoredDesignChanges,
  keys: DesignChangeKeys,
  sections: DesignSections,
  stamp: SettleStamp
): StoredDesignChanges {
  const pending = { ...changes.pending };
  for (const key of keys) delete pending[key];
  return {
    pending,
    settled: stampedSettled(changes, pending, keys, sections, stamp),
  };
}

/**
 * The sections and the waiting changes once `keys` are discarded by `stamp`: each value
 * is put back to the one the live site uses, and waits no longer. A key that
 * is not waiting is left alone.
 */
export function discardedChanges(
  sections: DesignSections,
  changes: StoredDesignChanges,
  keys: DesignChangeKeys,
  stamp: SettleStamp
): { sections: DesignSections; changes: StoredDesignChanges } {
  const pending = { ...changes.pending };
  let next = sections;
  const discarded: string[] = [];
  for (const key of keys) {
    const change = pending[key];
    if (change === undefined) continue;
    next = withValue(next, key, liveValueOf(change));
    delete pending[key];
    discarded.push(key);
  }
  return {
    sections: next,
    changes: {
      pending,
      // Recorded as settled, so a publish of a list showing the discarded
      // change names who discarded it.
      settled: stampedSettled(changes, pending, discarded, next, stamp),
    },
  };
}

/** One side of a listed change: the value stored, where one is. */
export interface DesignValueSide {
  readonly had: boolean;
  readonly value?: unknown;
}

/** One design change as the list shows it and a publish names it. */
export interface DesignChange {
  readonly key: string;
  /** The value the live site uses now. */
  readonly before: DesignValueSide;
  /** The value waiting to be published. */
  readonly after: DesignValueSide;
  /** The account that last changed it, where a person did. */
  readonly by?: string;
  readonly at: string;
}

/** Every waiting change, oldest first, read against the sections as stored. */
export function designChangeList(
  sections: DesignSections,
  changes: StoredDesignChanges
): DesignChange[] {
  const now = designValues(sections);
  return Object.entries(changes.pending)
    .map(([key, change]) => ({
      key,
      before: change.had ? { had: true, value: change.before } : { had: false },
      after: now.has(key) ? { had: true, value: now.get(key) } : { had: false },
      ...(change.by === undefined ? {} : { by: change.by }),
      at: change.at,
    }))
    .sort((a, b) => (a.at < b.at ? -1 : a.at > b.at ? 1 : 0));
}

/** A publish: each change by the mark the author's list showed. */
export interface DesignChangesPublishRequest {
  readonly changes: readonly DesignChangeMark[];
}

/** A discard: each change by the mark the author's list showed. */
export interface DesignChangesDiscardRequest {
  readonly changes: readonly DesignChangeMark[];
}

/** Why a listed change cannot be published, and whom to name. */
export interface DesignChangeConflict {
  readonly key: string;
  /** The account whose change came between, where one is known. */
  readonly by?: string;
}

/**
 * The listed changes that are no longer what the author was shown, judged
 * per value by its mark, against the sections and what waits now: a value
 * still waiting must still wait from the live value shown to the value
 * shown; one no longer waiting is no conflict only where it already stands
 * where the action would leave it (published as shown, for a publish; put
 * back, for a discard). The account named is who last changed it.
 */
export function designChangeConflicts(
  sections: DesignSections,
  changes: StoredDesignChanges,
  listed: readonly DesignChangeMark[],
  action: "publish" | "discard" = "publish"
): DesignChangeConflict[] {
  const now = designValues(sections);
  const by = (who: string | undefined) =>
    who === undefined ? {} : { by: who };
  return listed.flatMap(mark => {
    const current = sideDigest(valueAt(now, mark.key));
    const waiting = changes.pending[mark.key];
    if (waiting !== undefined) {
      const live = sideDigest({ has: waiting.had, value: waiting.before });
      return live === mark.before && current === mark.after
        ? []
        : [{ key: mark.key, ...by(waiting.by) }];
    }
    const leaves = action === "publish" ? mark.after : mark.before;
    return current === leaves
      ? []
      : [{ key: mark.key, ...by(changes.settled[mark.key]?.by) }];
  });
}

/** The waiting keys a list names that still wait, in its order. */
export function stillWaiting(
  changes: StoredDesignChanges,
  keys: DesignChangeKeys
): string[] {
  return keys.filter(key => key in changes.pending);
}

/** The design sections of a stored record or a write's data. */
export function designSectionsOf(
  doc: Readonly<Record<string, unknown>> | undefined
): DesignSections {
  return {
    tokens: doc?.tokens ?? null,
    fonts: doc?.fonts ?? null,
    classes: doc?.classes ?? null,
  };
}

/**
 * The sections a write leaves: the ones it sends, else the stored ones. A
 * write names the sections it changes, so one it does not send is as stored.
 */
export function designSectionsAfter(
  stored: Readonly<Record<string, unknown>> | undefined,
  data: Readonly<Record<string, unknown>>
): DesignSections {
  const was = designSectionsOf(stored);
  return {
    tokens: Object.hasOwn(data, "tokens") ? data.tokens : was.tokens,
    fonts: Object.hasOwn(data, "fonts") ? data.fonts : was.fonts,
    classes: Object.hasOwn(data, "classes") ? data.classes : was.classes,
  };
}

// --- How a design value is named and shown ---------------------------------

/**
 * The site's two font roles, named as the Design panel's Type tab names them
 * (the builder's `FONT_ROLE_WORDS`, which a test holds these to): the
 * engine's own labels for them ("Body", "Heading") would not say they are
 * fonts.
 */
export const FONT_ROLE_NAMES: Readonly<Record<string, string>> = {
  "font.body": "Body font",
  "font.heading": "Headings font",
};

/** The values the site's code supplies, by key, the engine's defaults among them. */
export function codeDesignValues(
  defaults: SiteStyleData | undefined
): Map<string, unknown> {
  return designValues({
    tokens: resolveSiteTokens(defaults?.tokens),
    fonts: defaults?.fonts ?? null,
    classes: defaults?.classes ?? null,
  });
}

/** What a design value is called where an author meets it. */
export function designValueName(
  key: string,
  values: readonly unknown[]
): string {
  const split = key.indexOf(":");
  const kind = key.slice(0, split);
  const id = key.slice(split + 1);
  const entry = values.find(isPlainRecord);
  const named = VALUE_NAMERS[kind] ?? styleName;
  return named(id, entry);
}

/** The variables section's own design settings, as Design names them. */
const TOKEN_SETTING_NAMES: Readonly<Record<string, string>> = {
  fluidRange: "Fluid text range",
};

/** How each kind of design value is named, by its identity and an entry. */
const VALUE_NAMERS: Readonly<
  Record<
    string,
    (id: string, entry: Record<string, unknown> | undefined) => string
  >
> = {
  token: (id, entry) =>
    FONT_ROLE_NAMES[id] ??
    (entry !== undefined && typeof entry.name === "string"
      ? tokenDisplayLabel(entry as unknown as SiteToken)
      : id),
  text: id =>
    `${(SITE_TEXT_LABELS as Readonly<Record<string, string>>)[id] ?? id} text`,
  tokens: id => TOKEN_SETTING_NAMES[id] ?? inWords(id),
  font: (id, entry) => {
    const face = entry ?? {};
    const family = typeof face.family === "string" ? face.family : id;
    const style = face.style === "italic" ? " italic" : "";
    return `${family} ${plain(face.weight ?? "normal")}${style} font file`;
  },
};

/** A shared style's name: its label, else its slug, else its id. */
function styleName(
  id: string,
  entry: Record<string, unknown> | undefined
): string {
  const label = entry?.label;
  if (typeof label === "string" && label.trim() !== "") return label;
  const slug = entry?.slug;
  return typeof slug === "string" && slug !== "" ? slug : id;
}

/** A value as one short line: text as it is, a reference by name, a list joined. */
function plain(value: unknown): string {
  const scalar = plainScalar(value);
  if (scalar !== undefined) return scalar;
  if (isPlainRecord(value) && typeof value.$token === "string") {
    return value.$token;
  }
  if (Array.isArray(value)) return value.map(plain).join(", ");
  return JSON.stringify(value);
}

/** A scalar as one short line, or `undefined` for a list or a record. */
function plainScalar(value: unknown): string | undefined {
  if (value === null || value === undefined) return "none";
  if (typeof value === "string") return value === "" ? "empty" : value;
  if (typeof value === "boolean") return value ? "Yes" : "No";
  if (typeof value === "number") return String(value);
  return undefined;
}

/** A value flattened to its leaves, by dotted path, each as one short line. */
function leaves(value: unknown, path = "", out = new Map<string, string>()) {
  if (isPlainRecord(value) && typeof value.$token !== "string") {
    for (const [key, child] of Object.entries(value)) {
      leaves(child, path === "" ? key : `${path}.${key}`, out);
    }
  } else {
    out.set(path, plain(value));
  }
  return out;
}

/** A stored property's name as words: "fontSize" reads "Font size". */
function inWords(name: string): string {
  const words = name.replace(/([a-z0-9])([A-Z])/g, "$1 $2").toLowerCase();
  return words.charAt(0).toUpperCase() + words.slice(1);
}

/** The words the leaves of a value are named by, where a path alone is unclear. */
function leafName(path: string): string {
  const parts = path
    .split(".")
    .filter(part => part !== "values" && part !== "styles" && part !== "base");
  if (parts.length === 0) return "";
  const last = inWords(parts[parts.length - 1] ?? "");
  const rest = parts.slice(0, -1);
  return rest.length === 0 ? last : `${last} (${rest.join(", ")})`;
}

/** The leaves every kind of value is shown by, rather than every property. */
const SHOWN_LEAVES: Readonly<Record<string, readonly string[]>> = {
  token: ["values.light", "values.dark"],
};

/** How one changed value reads: its parts that differ, old and new. */
export interface DesignChangeLine {
  /** What differs, where the value has parts; empty for a value shown whole. */
  readonly part: string;
  readonly from: string;
  readonly to: string;
}

/**
 * The lines one change is shown by: for a variable its light and dark values,
 * for a value of several parts each part that differs (a shared style's
 * properties, a Default text row's font, size and line height), and a value
 * added or removed whole as "Not set" or "Removed". Read against the code's
 * values, so a value the site took from the code shows the code's.
 */
export function designChangeLines(
  key: string,
  from: { has: boolean; value?: unknown },
  to: { has: boolean; value?: unknown },
  /** The most lines shown before the rest are counted. */
  most = 4
): DesignChangeLine[] {
  if (!to.has)
    return [{ part: "", from: summary(key, from.value), to: "Removed" }];
  if (!from.has)
    return [{ part: "", from: "Not set", to: summary(key, to.value) }];
  const was = leaves(from.value);
  const now = leaves(to.value);
  const kind = key.slice(0, key.indexOf(":"));
  const shown = SHOWN_LEAVES[kind];
  const paths = [...new Set([...was.keys(), ...now.keys()])].filter(
    path =>
      (shown === undefined || shown.includes(path)) &&
      was.get(path) !== now.get(path)
  );
  // A change only to a part not shown (a variable's name, say) is still a
  // change: said as the whole value changing.
  if (paths.length === 0) {
    return [
      { part: "", from: summary(key, from.value), to: summary(key, to.value) },
    ];
  }
  const lines = paths.map(path => ({
    part:
      paths.length === 1 && shown !== undefined && path === "values.light"
        ? ""
        : leafName(path),
    from: was.get(path) ?? "Not set",
    to: now.get(path) ?? "Not set",
  }));
  if (lines.length <= most) return lines;
  return [
    ...lines.slice(0, most - 1),
    { part: `${lines.length - most + 1} more`, from: "", to: "" },
  ];
}

/** A whole value in a few words: a variable's value, else its parts. */
function summary(key: string, value: unknown): string {
  if (key.startsWith("token:") && isPlainRecord(value)) {
    const values = isPlainRecord(value.values) ? value.values : {};
    const light = plain(values.light);
    return values.dark === undefined
      ? light
      : `${light} · dark ${plain(values.dark)}`;
  }
  if (key.startsWith("font:") && isPlainRecord(value)) return "Font file";
  if (key.startsWith("style:")) return "Shared style";
  if (isPlainRecord(value)) {
    return [...leaves(value)]
      .map(([path, leaf]) => `${leafName(path)} ${leaf}`)
      .join(", ");
  }
  return plain(value);
}
