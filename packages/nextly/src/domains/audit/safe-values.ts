/**
 * The one short list of settings whose value before and after a change a row
 * may keep, and the rule every row is held to by it.
 *
 * Every other row keeps the NAMES of the fields a change touched, never what
 * they held (`record-settings-activity.ts`). An audit row is read by more
 * people than the record it describes, so a value reaches it only where the
 * value can hold no secret, no personal data and no content, and where the
 * same reader can already see it on the screen the setting lives on. Four
 * kinds of setting qualify, and no other:
 *
 * - a role's name;
 * - what a role grants, as the permissions it gained and lost, by id;
 * - an on/off switch, whose before is read under the change's own lock;
 * - the site's name, as its visitors see it.
 *
 * The list lives here, in core, closed: a plugin, a setting or the site's
 * configuration cannot add to it. Adding an entry changes what a row may hold
 * and needs the maintainers' sign-off.
 *
 * **How a value is kept.** Under one reserved metadata key, `values`, as
 * `{ [field]: { before, after } }`; no new column, and no kind declares the
 * key among its facts. Every row passes {@link keepSafeValues} when it is
 * written and again when it is read, so a pair the list does not name is
 * dropped whoever wrote it.
 *
 * @module domains/audit/safe-values
 */
import type { LockedBaseline } from "../../shared/lib/locked-baseline";

import type { ActivityTrail } from "./activity-types";
import { holdsKnownCredential } from "./attribution";
import type { SettingsActivityNamespace } from "./settings-activity-namespaces";

/** The four kinds of setting whose before and after a row may keep. Closed. */
export const SAFE_VALUE_KINDS = [
  "role-name",
  "role-permissions",
  "switch",
  "site-name",
] as const;

/** One of the four kinds. */
export type SafeValueKind = (typeof SAFE_VALUE_KINDS)[number];

/** A role's own name, on its own row, and no other field of it. */
export interface RoleNameEntry {
  readonly kind: "role-name";
  readonly trail: "audit";
  readonly at: "role-updated";
  readonly field: "name";
}

/**
 * What a role grants: the permissions a save gave and took, by id, which
 * that row already keeps as its `added` and `removed` facts. It names no
 * `field`, so it admits no `values` pair.
 */
export interface RolePermissionsEntry {
  readonly kind: "role-permissions";
  readonly trail: "audit";
  readonly at: "role-permissions-changed";
  readonly facts: readonly ["added", "removed"];
}

/**
 * An on/off switch. The only kind whose field is open, so it names the
 * column it is stored in, which a test holds to a boolean on every dialect.
 */
export interface SwitchEntry {
  readonly kind: "switch";
  readonly trail: "activity";
  readonly at: SettingsActivityNamespace;
  /** Which of the site's settings, where the namespace holds several. */
  readonly area?: string;
  readonly field: string;
  /** The stored column, by its table's and its own SQL names. */
  readonly column: { readonly table: string; readonly name: string };
}

/** The site's name, on the general settings' row, and no other setting. */
export interface SiteNameEntry {
  readonly kind: "site-name";
  readonly trail: "activity";
  readonly at: "settings";
  readonly area: "general";
  readonly field: "applicationName";
}

/** One entry of the list. */
export type SafeValueEntry =
  | RoleNameEntry
  | RolePermissionsEntry
  | SwitchEntry
  | SiteNameEntry;

/**
 * The list. A switch joins it only where its writer reads the before under
 * the change's own lock (`LockedBaseline`), so "Off → On" is never a guess.
 */
export const SAFE_VALUE_LIST: readonly SafeValueEntry[] = Object.freeze([
  { kind: "role-name", trail: "audit", at: "role-updated", field: "name" },
  {
    kind: "role-permissions",
    trail: "audit",
    at: "role-permissions-changed",
    facts: ["added", "removed"],
  },
  {
    kind: "site-name",
    trail: "activity",
    at: "settings",
    area: "general",
    field: "applicationName",
  },
  {
    kind: "switch",
    trail: "activity",
    at: "webhooks",
    field: "enabled",
    column: { table: "nextly_webhooks", name: "enabled" },
  },
  // "Send from this staging site": whether a staging site sends the
  // webhook's deliveries, shown on the webhook's own page.
  {
    kind: "switch",
    trail: "activity",
    at: "webhooks",
    field: "sendFromStaging",
    column: { table: "nextly_webhooks", name: "send_from_staging" },
  },
  {
    kind: "switch",
    trail: "activity",
    at: "settings",
    area: "user-fields",
    field: "required",
    column: { table: "user_field_definitions", name: "required" },
  },
  {
    kind: "switch",
    trail: "activity",
    at: "settings",
    area: "user-fields",
    field: "isActive",
    column: { table: "user_field_definitions", name: "is_active" },
  },
] as const satisfies readonly SafeValueEntry[]);

/** The one metadata key the pairs are kept under. No kind declares it. */
export const SAFE_VALUES_FACT = "values";

/**
 * The longest text a pair keeps, in characters (code points). A longer one is
 * cut to one short of it and ends in "…": enough to recognise a name, too
 * little to copy a paragraph pasted into one.
 */
export const SAFE_TEXT_MAX = 100;

/** A value a pair may hold: text, or `null` for none, or a switch's state. */
export type SafeValue = string | boolean | null;

/** One field's value before and after a change. */
export interface SafeValuePair {
  readonly before: SafeValue;
  readonly after: SafeValue;
}

/** Where a row is written: its trail, its kind and, for settings, its area. */
export interface SafeValuePlace {
  readonly trail: ActivityTrail;
  readonly kind: string;
  readonly area?: string;
}

/** One field a writer hands over: its before, read under the change's lock. */
export interface SafeValueInput {
  readonly field: string;
  readonly before: LockedBaseline<unknown>;
  readonly after: unknown;
}

/** An entry that names a field, as a pair is matched to it. */
type FieldEntry = Extract<SafeValueEntry, { field: string }>;

/**
 * The pairs a writer hands its row. Made only from a before read under the
 * change's lock ({@link safeValueChanges}): the constructor is private, so a
 * value read any other way cannot fill a row's `values` through a writer's
 * typed input.
 */
export class SafeValueChanges {
  private constructor(
    readonly pairs: Readonly<Record<string, SafeValuePair>>
  ) {}

  /**
   * The pairs to keep for the fields a change moved, or `undefined` when none
   * is left: each side as its entry holds it (a switch as true or false,
   * which SQLite hands back as 0 or 1), and a field whose two sides read the
   * same left out. A field the list does not name at `place` is handed over
   * as given, and the row's writer drops it and says so
   * ({@link keepSafeValues}): one gate decides, not two.
   */
  static from(
    place: SafeValuePlace,
    pairs: readonly SafeValueInput[]
  ): SafeValueChanges | undefined {
    const kept: Record<string, SafeValuePair> = {};
    for (const pair of pairs) {
      const entry = entriesAt(place, place.area).find(
        each => each.field === pair.field
      );
      const before = entry
        ? asEntryHolds(entry, pair.before.value)
        : plainValue(pair.before.value);
      const after = entry
        ? asEntryHolds(entry, pair.after)
        : plainValue(pair.after);
      if (before === after) continue;
      kept[pair.field] = { before, after };
    }
    return Object.keys(kept).length > 0
      ? new SafeValueChanges(kept)
      : undefined;
  }
}

/** {@link SafeValueChanges.from}, as a writer calls it. */
export function safeValueChanges(
  place: SafeValuePlace,
  pairs: readonly SafeValueInput[]
): SafeValueChanges | undefined {
  return SafeValueChanges.from(place, pairs);
}

/** What {@link keepSafeValues} keeps of a row's `values`, and what it drops. */
export interface KeptSafeValues {
  kept: Record<string, SafeValuePair> | undefined;
  /** Dropped as not on the list, by field or by shape: `values.<field>`. */
  unlisted: string[];
  /** Dropped as holding a credential: `values.<field>`. */
  credentials: string[];
}

/**
 * The part of a row's `values` the list admits at `at`, for a row whose
 * metadata is `metadata`: each pair whose field the list names for this
 * trail, kind and area, of the shape its entry holds (a switch true or
 * false, a name text or `null`), text cut to {@link SAFE_TEXT_MAX}. A pair
 * holding a credential is dropped too, and so is one whose two sides read
 * the same once cut, which says nothing moved.
 *
 * The credential is looked for in the values as given, before anything is
 * cut: a cut can take away what makes a credential recognisable (a token's
 * last dot) and leave a fragment that still carries what it holds. Either
 * side holding one drops the whole pair; no part of it is kept.
 */
export function keepSafeValues(
  at: { trail: ActivityTrail; kind: string },
  metadata: Record<string, unknown>,
  values: unknown
): KeptSafeValues {
  const unlisted: string[] = [];
  const credentials: string[] = [];
  if (!isRecord(values)) {
    return { kept: undefined, unlisted: [SAFE_VALUES_FACT], credentials };
  }
  const area = typeof metadata.area === "string" ? metadata.area : undefined;
  const entries = entriesAt(at, area);
  const kept: Record<string, SafeValuePair> = {};
  for (const [field, raw] of Object.entries(values)) {
    const name = `${SAFE_VALUES_FACT}.${field}`;
    const entry = entries.find(each => each.field === field);
    const pair = entry ? pairAsEntryHolds(entry, raw) : undefined;
    if (pair === undefined) {
      unlisted.push(name);
      continue;
    }
    if (pairHoldsCredential(pair)) {
      credentials.push(name);
      continue;
    }
    const cut = { before: cutSide(pair.before), after: cutSide(pair.after) };
    if (cut.before === cut.after) continue;
    kept[field] = cut;
  }
  return {
    kept: Object.keys(kept).length > 0 ? kept : undefined,
    unlisted,
    credentials,
  };
}

/** The entries that name a field at this trail and kind, in this area. */
function entriesAt(
  at: { trail: ActivityTrail; kind: string },
  area: string | undefined
): FieldEntry[] {
  return SAFE_VALUE_LIST.filter(
    (entry): entry is FieldEntry =>
      "field" in entry &&
      entry.trail === at.trail &&
      entry.at === at.kind &&
      (!("area" in entry) || entry.area === undefined || entry.area === area)
  );
}

/** A stored pair as its entry holds it, or `undefined` for any other shape. */
function pairAsEntryHolds(
  entry: FieldEntry,
  raw: unknown
): SafeValuePair | undefined {
  if (!isRecord(raw)) return undefined;
  const keys = Object.keys(raw);
  if (
    keys.length !== 2 ||
    !Object.hasOwn(raw, "before") ||
    !Object.hasOwn(raw, "after")
  ) {
    return undefined;
  }
  const before = storedAsEntryHolds(entry, raw.before);
  const after = storedAsEntryHolds(entry, raw.after);
  return before === undefined || after === undefined
    ? undefined
    : { before, after };
}

/**
 * A value read back from a row, if it is of the shape its entry holds: a
 * switch's true or false; a name's text, whole, or `null`. Anything else is
 * `undefined`, which drops the pair. Never cut here: the credential check
 * reads the whole text first.
 */
function storedAsEntryHolds(
  entry: FieldEntry,
  value: unknown
): SafeValue | undefined {
  if (entry.kind === "switch") {
    return typeof value === "boolean" ? value : undefined;
  }
  if (value === null) return null;
  return typeof value === "string" ? value : undefined;
}

/**
 * A value a writer hands over, as its entry holds it: a switch's flag as true
 * or false (SQLite keeps it as 0 or 1, and none is off), a name's text whole,
 * with none or an empty one as `null`. The row's gate checks the whole text
 * for a credential, then cuts it ({@link keepSafeValues}).
 */
function asEntryHolds(entry: FieldEntry, value: unknown): SafeValue {
  if (entry.kind === "switch") return Boolean(Number(value ?? 0));
  return typeof value === "string" && value !== "" ? value : null;
}

/** One side of a pair as kept: text cut, a switch or none as it is. */
function cutSide(side: SafeValue): SafeValue {
  return typeof side === "string" ? cutText(side) : side;
}

/**
 * A value for a field no entry names, kept only as far as a pair can hold
 * one, for the writer's gate to drop: never anything nested.
 */
function plainValue(value: unknown): SafeValue {
  return typeof value === "string" || typeof value === "boolean" ? value : null;
}

/** `text` cut to {@link SAFE_TEXT_MAX} characters, ending in "…" when cut. */
function cutText(text: string): string {
  const characters = [...text];
  return characters.length > SAFE_TEXT_MAX
    ? `${characters.slice(0, SAFE_TEXT_MAX - 1).join("")}…`
    : text;
}

function pairHoldsCredential(pair: SafeValuePair): boolean {
  return [pair.before, pair.after].some(
    side => typeof side === "string" && holdsKnownCredential(side)
  );
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
