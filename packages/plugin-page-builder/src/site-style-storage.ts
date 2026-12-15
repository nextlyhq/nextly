/**
 * Where a site's style edits persist: the plugin-owned Site Style single.
 *
 * One global document — versioned, access-controlled, written through the
 * ordinary single write path — holding the stored tier of the site style that
 * `site-style.ts` layers over the config-supplied defaults. The arrangement is
 * WordPress's theme.json + global-styles pairing: the code states a baseline,
 * the stored document carries what admins changed, and one merge point
 * resolves them.
 *
 * The section checkers live in `site-style-record`, which reads a stored
 * document with the same rules these validators write by; this module is the
 * server half — the single's schema, its fail-closed write validation, and
 * the per-request loader a published route calls.
 *
 * Node-safe: no React, no admin imports. The single's validators run
 * server-side on every write.
 *
 * @module @nextlyhq/plugin-page-builder/site-style-storage
 */
import {
  isPlainRecord,
  resolveSiteTokens,
  tokenDisplayLabel,
  tokenIdentity,
  type NamedClass,
  type SiteTokenSet,
} from "@nextlyhq/blocks-engine";
import { defineSingle, json, type SingleConfig } from "nextly/config";
import { NextlyError } from "nextly/errors";

import {
  openRemovalFor,
  type OpenRemovalReader,
  type OpenWork,
} from "./breakpoint-removal/lock-acceptance";
import { restoreClasses } from "./breakpoint-removal/restore";
import { splitClass, stripClass } from "./breakpoint-removal/strip";
import { documentVersionOf } from "./document-version";
import {
  SHARED_STYLE_IN_USE_CODE,
  type StoredSiteStyle,
} from "./library-contract";
import {
  codeLocks,
  codeSiteStyle,
  resolveSiteStyle,
  sameSettingValue,
  siteCssPrefix,
  siteSetting,
  type SiteSettingKey,
  type SiteStyleData,
  type SiteStyleOptions,
} from "./site-style";
import {
  DESIGN_CHANGES_FIELD,
  designChangesIssues,
  designValues,
  type DesignSections,
  type PendingDesignChange,
  designSectionsAfter,
  designSectionsOf,
  draftedChanges,
  publishedSections,
  readDesignChanges,
  type StoredDesignChanges,
  touchedChanges,
  withoutSettledChanges,
} from "./site-style-drafts";
import { fluidClassesFollowRange } from "./site-style-fluid-classes";
import {
  checkStoredBreakpoints,
  checkStoredClasses,
  checkStoredFonts,
  checkStoredTokens,
  configuredClassesOver,
  readSiteStyleRecord,
  type SectionCheck,
  type SectionPolicy,
} from "./site-style-record";
import { siteTextReasons } from "./site-text-uses";
import { readStoredJson, sameStoredValue } from "./stored-json";
import {
  sharedStyleVariables,
  UNKNOWN_TOKEN_CODE,
  undefinedVariablesMessage,
} from "./token-usage";
import { newUndefinedIds } from "./undefined-references";

/** The single the stored tier lives in. One document per site, by design. */
export const SITE_STYLE_SLUG = "site-style";

/**
 * A field `validate` that fails closed over one section checker.
 *
 * Any issue refuses the write — including the entries the shape check had to
 * exclude, which each carry an issue of their own — so nothing that would be
 * silently narrowed on read can be stored in the first place. An absent value
 * is an empty section, exactly as for every other optional field.
 */
const refusing =
  (check: (raw: unknown) => SectionCheck<unknown>) =>
  (value: unknown): string | true => {
    if (value === null || value === undefined) return true;
    const { issues } = check(value);
    return issues.length === 0 ? true : issues.join(" ");
  };

/** The mark the Settings route puts on its own write. */
const SITE_SETTINGS_WRITE = "pageBuilder.siteSettingsWrite";

/**
 * The context the Settings route writes the site's breakpoints with: the one
 * write {@link refuseBreakpointsOutsideSettings} lets change them.
 */
export const SITE_SETTINGS_WRITE_CONTEXT: Readonly<Record<string, unknown>> = {
  [SITE_SETTINGS_WRITE]: true,
};

/** What any other write that changes the site's breakpoints is told. */
export const BREAKPOINTS_OUTSIDE_SETTINGS =
  "The site's screen sizes are changed in the page builder's Settings.";

/**
 * Refuse a write to this Single that changes its breakpoints, unless the
 * Settings route made it.
 *
 * The breakpoints have one door: redefining the site's devices needs the site
 * permission, which the route asks for. This hook could not ask it itself,
 * since core answers a permission here only for the content verbs, and two
 * places judging who may change them would be two answers that drift.
 *
 * A write that names the breakpoints without changing them passes, as does
 * server code acting as nobody (the Direct API, an import), which is trusted
 * to say what the site is.
 */
export function refuseBreakpointsOutsideSettings(hook: {
  data?: Record<string, unknown>;
  originalData?: Record<string, unknown>;
  user?: { id: string };
  principal?: unknown;
  context?: Record<string, unknown>;
}): void {
  if (hook.context?.[SITE_SETTINGS_WRITE] === true) return;
  const data = hook.data;
  if (data === undefined || !Object.hasOwn(data, "breakpoints")) return;
  if (sameStoredValue(data.breakpoints, hook.originalData?.breakpoints)) return;
  if (hook.user === undefined && hook.principal === undefined) return;
  throw new NextlyError({
    code: "FORBIDDEN",
    publicMessage: BREAKPOINTS_OUTSIDE_SETTINGS,
    logContext: { reason: "site-breakpoints-outside-settings" },
  });
}

/** What a refused change to a setting the site's code locks is told, by setting. */
const LOCKED_SETTING_WORDS: Readonly<Record<SiteSettingKey, string>> = {
  breakpoints:
    "Screen sizes are set by your developer in the site's code, so they can't be changed here.",
  prefix:
    "The CSS variable prefix is set by your developer in the site's code, so it can't be changed here.",
  fluidRange:
    "The fluid text range is set by your developer in the site's code, so it can't be changed here.",
  darkMode:
    "Dark mode is set by your developer in the site's code, so it can't be changed here.",
};

/**
 * The refusal of a change to a setting the site's code locks, from any
 * route: the Settings routes before they read anything, and the Single's
 * own guard for every other write.
 */
function lockedSettingRefusal(key: SiteSettingKey): NextlyError {
  return new NextlyError({
    code: "FORBIDDEN",
    publicMessage: LOCKED_SETTING_WORDS[key],
    logContext: { reason: "site-setting-locked-in-code", setting: key },
  });
}

/**
 * Refuse a route's change to `key` where the site's code locks it, before
 * the route reads or counts anything.
 */
export function refuseLockedSetting(
  defaults: Pick<SiteStyleData, "locked"> | undefined,
  key: SiteSettingKey
): void {
  if (codeLocks(defaults, key)) throw lockedSettingRefusal(key);
}

/** The section of the Single a setting is stored in. */
function sectionOfSetting(key: SiteSettingKey): "breakpoints" | "tokens" {
  return key === "breakpoints" ? "breakpoints" : "tokens";
}

/** The setting `key` as a stored or sent section holds it, SQLite's text included. */
function storedSetting(key: SiteSettingKey, section: unknown): unknown {
  const held = readStoredJson(section);
  if (key === "breakpoints") {
    // Read through the section's own check, so a malformed set is left to
    // the field's validation to refuse, never misread here.
    const set = checkStoredBreakpoints(held).value;
    return siteSetting(
      key,
      undefined,
      set === undefined || set === null ? undefined : { breakpoints: set }
    ).stored;
  }
  return isPlainRecord(held) ? held[key] : undefined;
}

/**
 * Refuse a write to this Single that stores a value of a setting the site's
 * code locks, from any door and anyone, the server's own code included: a
 * lock is the code's say over that setting.
 *
 * A write that leaves the setting as stored passes (so a Design save carrying
 * an older change through is not refused for it, though the site does not
 * use it), as does one clearing it, and one storing the code's own value,
 * which changes nothing the site draws.
 */
function lockedSettingsGuard(
  defaults: SiteStyleData | undefined
): (hook: {
  data?: Record<string, unknown>;
  originalData?: Record<string, unknown>;
}) => void {
  return hook => {
    const data = hook.data;
    if (data === undefined) return;
    for (const key of defaults?.locked ?? []) {
      const section = sectionOfSetting(key);
      if (!Object.hasOwn(data, section)) continue;
      const next = storedSetting(key, data[section]);
      if (next === undefined) continue;
      if (
        sameSettingValue(key, next, siteSetting(key, defaults, undefined).code)
      ) {
        continue;
      }
      const before = storedSetting(key, hook.originalData?.[section]);
      if (before !== undefined && sameSettingValue(key, next, before)) continue;
      throw lockedSettingRefusal(key);
    }
  };
}

/** What any other write that changes the site's CSS variable prefix is told. */
const PREFIX_OUTSIDE_SETTINGS =
  "The CSS variable prefix is changed in Settings → Site.";

/**
 * The prefix a stored `tokens` section has the site's pages written under,
 * over the code's: `siteCssPrefix`'s own answer, so the guard judges the
 * prefix the compiler writes and not the spelling stored. SQLite hands the
 * section back as text.
 */
function writtenPrefixOf(
  defaults: SiteStyleData | undefined,
  section: unknown
): string {
  const held = readStoredJson(section);
  const prefix =
    isPlainRecord(held) && typeof held.prefix === "string"
      ? held.prefix
      : undefined;
  return siteCssPrefix(
    defaults,
    prefix === undefined ? undefined : { tokens: { tokens: [], prefix } }
  ).current;
}

/**
 * Refuse a write to this Single that changes the prefix the site's variables
 * are written under, unless the Settings route made it.
 *
 * The prefix has one door, as the breakpoints do: it is a site setting under
 * the site permission, since a change breaks any CSS of the site's own that
 * names the old prefix, and the `tokens` section it is stored in is otherwise
 * Design's to save. A save that carries the prefix through unchanged passes
 * (judged on the prefix written, so dropping a saved prefix equal to the
 * code's passes too), as does server code acting as nobody.
 */
function prefixOutsideSettingsGuard(
  defaults: SiteStyleData | undefined
): (hook: {
  data?: Record<string, unknown>;
  originalData?: Record<string, unknown>;
  user?: { id: string };
  principal?: unknown;
  context?: Record<string, unknown>;
}) => void {
  return hook => {
    if (hook.context?.[SITE_SETTINGS_WRITE] === true) return;
    const data = hook.data;
    if (data === undefined || !Object.hasOwn(data, "tokens")) return;
    if (hook.user === undefined && hook.principal === undefined) return;
    if (
      writtenPrefixOf(defaults, data.tokens) ===
      writtenPrefixOf(defaults, hook.originalData?.tokens)
    ) {
      return;
    }
    throw new NextlyError({
      code: "FORBIDDEN",
      publicMessage: PREFIX_OUTSIDE_SETTINGS,
      logContext: { reason: "site-css-prefix-outside-settings" },
    });
  };
}

/** The mark the shared-style lock route puts on its own write. */
const SHARED_STYLE_LOCK_WRITE = "pageBuilder.sharedStyleLockWrite";

/**
 * The context the lock route writes with: the one write that may lock or
 * unlock a shared style.
 */
export const SHARED_STYLE_LOCK_WRITE_CONTEXT: Readonly<
  Record<string, unknown>
> = { [SHARED_STYLE_LOCK_WRITE]: true };

/** What a write that moves a lock outside the lock route is told. */
const LOCK_OUTSIDE_ITS_ROUTE =
  "A shared style is locked and unlocked with its own action, which needs the permission to lock shared styles.";

/** A stored or sent class list, by id: only entries that carry one. */
function classEntriesById(raw: unknown): Map<string, Record<string, unknown>> {
  const entries = new Map<string, Record<string, unknown>>();
  // SQLite hands a JSON column back as text; the other dialects as values.
  const list = readStoredJson(raw);
  if (!Array.isArray(list)) return entries;
  for (const entry of list) {
    if (!isPlainRecord(entry) || typeof entry.id !== "string") continue;
    // The first entry with an id is the one the compiler applies, so it is
    // the one a lock holds.
    if (!entries.has(entry.id)) entries.set(entry.id, entry);
  }
  return entries;
}

/** The name a refusal calls a shared style by: its name, else its slug. */
export function sharedStyleName(entry: Record<string, unknown>): string {
  if (typeof entry.label === "string" && entry.label.trim() !== "") {
    return entry.label;
  }
  return typeof entry.slug === "string" ? entry.slug : "This shared style";
}

function refusedOnClasses(message: string, reason: string): NextlyError {
  return NextlyError.validation({
    errors: [{ path: "classes", code: "INVALID_VALUE", message }],
    logContext: { reason },
  });
}

function lockOutsideItsRoute(): NextlyError {
  return refusedOnClasses(
    LOCK_OUTSIDE_ITS_ROUTE,
    "shared-style-lock-outside-route"
  );
}

/**
 * Whether a write changes a locked entry. Still locked after the write, the
 * entry must come back as it was; an unlock through the lock route is the one
 * change a locked entry takes. While a breakpoint removal is open, the
 * settings write may bring it back with exactly the removed breakpoints'
 * values stripped (`removed`), and no other way. While its undo is open, the
 * settings write may bring it back exactly as the undo leaves it
 * (`restored`, the stored tier after the undo by id), or take it out where
 * the undo does.
 */
function lockedEntryChanged(
  id: string,
  was: Record<string, unknown>,
  now: Record<string, unknown> | undefined,
  removed: ReadonlySet<string> | undefined,
  restored: ReadonlyMap<string, unknown> | undefined
): boolean {
  // Taken out: only the strip's override of a code class, which an undo
  // takes out again (absent from what the undo leaves).
  if (now === undefined) return restored === undefined || restored.has(id);
  if (now.locked !== true || sameStoredValue(was, now)) return false;
  if (restored !== undefined) return !sameStoredValue(restored.get(id), now);
  return (
    removed === undefined || !sameStoredValue(stripClass(was, removed), now)
  );
}

/**
 * Refuse what a write does to one stored entry: a locked one changed or
 * removed by anyone, or a lock moved outside the lock route. `now` is the
 * entry as written, absent if removed.
 *
 * An unlocked entry may be removed by a whole-list write: undoing the making
 * of a style writes the section back without it. The usage index's check is
 * the remove route's, which refuses while the index is not whole; a style a
 * stored page still applies is refused on every path all the same, by the
 * read of the stored documents the write makes under the composition graph
 * lock (`site-style-removal-lock`).
 */
function refuseStoredEntryChange(
  id: string,
  was: Record<string, unknown>,
  now: Record<string, unknown> | undefined,
  lockRoute: boolean,
  removed: ReadonlySet<string> | undefined,
  restored: ReadonlyMap<string, unknown> | undefined
): void {
  const wasLocked = was.locked === true;
  if (wasLocked && lockedEntryChanged(id, was, now, removed, restored)) {
    throw NextlyError.conflict({
      reason: "state",
      message: `${sharedStyleName(was)} is locked, so it can't be changed, renamed or removed. Unlock it first.`,
      logContext: { classId: id },
    });
  }
  if (now === undefined) return;
  if (wasLocked !== (now.locked === true) && !lockRoute) {
    throw lockOutsideItsRoute();
  }
}

/**
 * Refuse a write to this Single that changes or removes a locked shared style,
 * or moves a lock outside the lock route.
 *
 * A locked style holds for everyone, whatever they may otherwise change: its
 * styles, name and slug stay as they are, and it is not removed, until someone
 * allowed to lock shared styles unlocks it through the route that asks for
 * that permission. The lock is a fact about the style rather than about the
 * caller, so the refusal is a conflict naming the style, not a permission
 * error.
 *
 * An unlocked style may still be removed by a whole-list write, which is how
 * an undo of making one is written, unless a stored page applies it: that is
 * refused inside the write's transaction (`site-style-removal-lock`). The
 * remove route is the editor's delete: it checks, just before it writes, that
 * the usage index is whole and that nothing uses the style.
 *
 * Applying a style to a block, detaching it and overriding it on one block are
 * page writes, which never reach this Single, so a lock does not stop them.
 *
 * Server code acting as nobody (the Direct API, an import) is trusted, as for
 * the breakpoints.
 */
export function refuseSharedStyleChangesOutsideTheirRoutes(
  hook: {
    data?: Record<string, unknown>;
    originalData?: Record<string, unknown>;
    user?: { id: string };
    principal?: unknown;
    context?: Record<string, unknown>;
  },
  /**
   * The breakpoints an open removal is stripping, for the settings write that
   * strips them; absent for every other write, and where none is open.
   */
  removed?: ReadonlySet<string>,
  /**
   * The code's classes, which that write may store a stripped override of: a
   * locked one comes in as a new stored entry already locked.
   */
  supplied?: ReadonlyMap<string, unknown>,
  /**
   * For the settings write of an open undo: the stored tier as the undo
   * leaves it, by id. A locked style may come back exactly so, and the
   * removal's override of a locked code class may be taken out.
   */
  restored?: ReadonlyMap<string, unknown>
): void {
  const data = hook.data;
  if (data === undefined || !Object.hasOwn(data, "classes")) return;
  if (hook.user === undefined && hook.principal === undefined) return;
  const lockRoute = hook.context?.[SHARED_STYLE_LOCK_WRITE] === true;
  const before = classEntriesById(hook.originalData?.classes);
  const after = classEntriesById(data.classes);
  for (const [id, was] of before) {
    refuseStoredEntryChange(
      id,
      was,
      after.get(id),
      lockRoute,
      removed,
      restored
    );
  }
  for (const [id, now] of after) {
    // A style written already locked is a lock moved outside its route,
    // except the removal's override of a locked code class: exactly that
    // class with the removed breakpoints' values stripped.
    if (!before.has(id) && now.locked === true && !lockRoute) {
      const code = supplied?.get(id);
      const stripped =
        removed !== undefined &&
        code !== undefined &&
        sameStoredValue(stripClass(code, removed), now);
      if (!stripped) throw lockOutsideItsRoute();
    }
  }
}

/** The mark the variables remove route puts on its own write. */
const VARIABLE_REMOVE_WRITE = "pageBuilder.variableRemoveWrite";

/**
 * The context the variables remove route writes with: it has just made the
 * in-use check itself, so the Single's guard does not walk the site again.
 */
export const VARIABLE_REMOVE_WRITE_CONTEXT: Readonly<Record<string, unknown>> =
  { [VARIABLE_REMOVE_WRITE]: true };

/** One stored variable as a removal names it: its identity and its name. */
export interface NamedVariable {
  readonly id: string;
  readonly name: string;
}

/**
 * The variables a stored or sent tokens section holds, by identity (`id`,
 * else `name`), each with the name an author knows it by. Read with the
 * Single's own token rules, so an entry the write gate would refuse, which no
 * page can resolve, is no variable here either; SQLite hands the section back
 * as text.
 */
export function storedVariables(raw: unknown): Map<string, NamedVariable> {
  const variables = new Map<string, NamedVariable>();
  const tokens = checkStoredTokens(readStoredJson(raw)).value?.tokens ?? [];
  for (const token of tokens) {
    const id = tokenIdentity(token);
    if (!variables.has(id)) {
      variables.set(id, { id, name: tokenDisplayLabel(token) });
    }
  }
  return variables;
}

/**
 * One stored token entry's identity, read by the Single's own token rules,
 * or `undefined` for an entry they cannot read. What a writer changing some
 * entries keys the others by, so one it cannot read is kept as stored.
 */
export function storedVariableIdentity(entry: unknown): string | undefined {
  const [only] = storedVariables({ tokens: [entry] }).keys();
  return only;
}

/**
 * The identities of the variables the site's code supplies, the engine's own
 * defaults among them: these merge back on every read, so dropping a stored
 * override of one resets it and removes nothing.
 */
export function suppliedVariableIds(
  defaults: SiteStyleData | undefined
): ReadonlySet<string> {
  return new Set(resolveSiteTokens(defaults?.tokens).tokens.map(tokenIdentity));
}

/**
 * Whether the variables are still used, refusing (by throwing) when any is:
 * the one check a removal makes, handed the site's shared styles and its
 * variables (every tier merged, {@link siteTokensOverCode}) as they will be
 * once the write lands. The variables say which custom property each one is
 * written under, so a `var()` naming it counts, and which of them name
 * another in their own values. The plugin supplies it once installed.
 */
export type VariablesInUseCheck = (
  removable: readonly NamedVariable[],
  classes: readonly unknown[],
  variables: SiteTokenSet
) => Promise<void>;

/**
 * Refuse a write to this Single that drops a variable still in use.
 *
 * A whole-section write of the tokens (the Variables panel's save, an undo,
 * an import of a token file) removes a variable as surely as the remove
 * route does, so it is judged by the same check: refused, with the same
 * in-use refusal, when a block, a page's settings or a shared style still
 * uses it. Shared styles are unlike that before the transaction: their
 * removal by a whole list is let through here and the remove route is their
 * delete, while a variable removed in use leaves every reference resolving to
 * nothing, so it is refused here on every path. Inside the write's
 * transaction both are judged alike, against the stored documents, under the
 * composition graph lock (`site-style-removal-lock`).
 *
 * The cost falls only on a write that drops one. The stored identities are
 * compared first, from values in hand, so a write that edits values or labels,
 * or adds a variable, asks nothing more. Dropping the stored override of a
 * variable the code supplies is a reset and drops nothing. The remove route's
 * own write, which has just made this check, and server code acting as
 * nobody (an import's take-back), are not judged again.
 */
function variableRemovalGuard(
  check: (() => VariablesInUseCheck | undefined) | undefined,
  defaults: SiteStyleData | undefined
): (hook: {
  data?: Record<string, unknown>;
  originalData?: Record<string, unknown>;
  user?: { id: string };
  principal?: unknown;
  context?: Record<string, unknown>;
}) => Promise<void> {
  return async hook => {
    const data = hook.data;
    if (data === undefined || !Object.hasOwn(data, "tokens")) return;
    if (!variableGuardsJudge(hook)) return;
    const dropped = droppedVariables(
      hook.originalData?.tokens,
      data.tokens,
      suppliedVariableIds(defaults)
    );
    if (dropped.length === 0) return;
    // A Site text row the write leaves pointing at a dropped variable, from
    // the section in hand: a value of this write, asked before any read.
    refuseDroppedSiteTextUses(
      dropped,
      siteTokensOverCode(defaults, data.tokens)
    );
    const inUse = check?.();
    if (inUse === undefined) return;
    // The shared styles as they will be once this write lands: the classes it
    // writes beside the tokens, else the stored ones, over the code's.
    const classes = Object.hasOwn(data, "classes")
      ? data.classes
      : hook.originalData?.classes;
    await inUse(
      dropped,
      sharedStylesOverCode(defaults, classes),
      siteTokensOverCode(defaults, data.tokens)
    );
  };
}

/**
 * Refuse a write that drops a variable a Site text row still points at, the
 * code's rows included, as the write leaves them, naming each row, as the
 * remove route does.
 */
export function refuseDroppedSiteTextUses(
  dropped: readonly NamedVariable[],
  merged: SiteTokenSet
): void {
  const reasons = siteTextReasons(dropped, merged);
  if (reasons.length === 0) return;
  throw NextlyError.validation({
    errors: reasons.map(reason => ({
      path: "tokens",
      code: SHARED_STYLE_IN_USE_CODE,
      message: reason.message,
    })),
    logContext: { variableIds: dropped.map(variable => variable.id) },
  });
}

/**
 * Whether the variable guards judge a write of this Single: not one made as
 * nobody (server code, an import's take-back), which is trusted to say what
 * the site is, and not the variables remove route's own, which has just made
 * its check. One predicate, so the guards before the transaction and the
 * judgement inside it (`site-style-removal-lock`) trust the same writes.
 */
export function variableGuardsJudge(hook: {
  user?: unknown;
  principal?: unknown;
  context?: Readonly<Record<string, unknown>>;
}): boolean {
  if (hook.user === undefined && hook.principal === undefined) return false;
  return hook.context?.[VARIABLE_REMOVE_WRITE] !== true;
}

/**
 * The site's shared styles as the compiler merges them, the code's and the
 * stored section `classes` (as stored or as written; SQLite hands it back as
 * text), in that order.
 */
export function sharedStylesOverCode(
  defaults: SiteStyleData | undefined,
  classes: unknown
): readonly unknown[] {
  return (
    resolveSiteStyle(
      defaults,
      readSiteStyleRecord({ classes: readStoredJson(classes) })
    ).classes ?? []
  );
}

/**
 * The site's variables as the stylesheet resolves them: the engine's, the
 * code's, then the stored tokens section `tokens` over them (as stored or as
 * written; SQLite hands it back as text), with the site's prefix.
 */
export function siteTokensOverCode(
  defaults: SiteStyleData | undefined,
  tokens: unknown
): SiteTokenSet {
  return resolveSiteTokens(
    resolveSiteStyle(
      defaults,
      readSiteStyleRecord({ tokens: readStoredJson(tokens) })
    ).tokens
  );
}

/** Every variable the stored shared styles name, the first entry per id. */
function sharedStylesVariables(raw: unknown): Set<string> {
  const found = new Set<string>();
  for (const entry of classEntriesById(raw).values()) {
    for (const identity of sharedStyleVariables(entry)) found.add(identity);
  }
  return found;
}

/**
 * The variables the shared styles `classes` ADD, over the ones `held`
 * already named, that the site does not define with the tokens section
 * `tokens`: every tier as the stylesheet resolves them. Both sections as
 * stored or as written; SQLite hands them back as text. Empty, and the
 * variables not resolved, where the shared styles name no variable.
 */
export function undefinedSharedStyleVariables(
  defaults: SiteStyleData | undefined,
  sections: { classes: unknown; held: unknown; tokens: unknown }
): string[] {
  const used = sharedStylesVariables(sections.classes);
  // Nothing named, nothing to resolve: an ordinary class save pays nothing.
  if (used.size === 0) return [];
  const defined = new Set(
    siteTokensOverCode(defaults, sections.tokens).tokens.map(tokenIdentity)
  );
  return newUndefinedIds(used, defined, sharedStylesVariables(sections.held));
}

/** The refusal of shared styles naming variables the site does not define. */
export function undefinedSharedStyleVariablesRefusal(
  added: readonly string[]
): NextlyError {
  return NextlyError.validation({
    errors: [
      {
        path: "classes",
        code: UNKNOWN_TOKEN_CODE,
        message: undefinedVariablesMessage(
          "Shared styles",
          added,
          "the shared style"
        ),
      },
    ],
  });
}

/**
 * Refuse a write to this Single whose shared styles ADD a reference to a
 * variable the site will not define once the write lands.
 *
 * A write of the classes alone asks no variable check, so without this a
 * shared style could be saved naming a variable just removed, and every page
 * wearing it would style with nothing. The rule is the page fence's
 * (`fields/token-reference-judgement`), judged by the same comparison: a
 * reference the stored shared styles already held is kept, since a variable
 * removed before this rule existed must not make them unsavable, and only a
 * reference this write adds is refused. The variables defined are every tier
 * as the stylesheet resolves them, with this write's tokens when it writes
 * them, else the stored ones. Server code acting as nobody, and the remove
 * route's own write, are not judged, as the variable guard does not judge
 * them.
 */
function sharedStyleVariableGuard(
  defaults: SiteStyleData | undefined
): (hook: {
  data?: Record<string, unknown>;
  originalData?: Record<string, unknown>;
  user?: { id: string };
  principal?: unknown;
  context?: Record<string, unknown>;
}) => void {
  return hook => {
    const data = hook.data;
    if (data === undefined || !Object.hasOwn(data, "classes")) return;
    if (!variableGuardsJudge(hook)) return;
    // The same judgement the site style's write makes again inside its
    // transaction (`site-style-removal-lock`).
    const added = undefinedSharedStyleVariables(defaults, {
      classes: data.classes,
      held: hook.originalData?.classes,
      tokens: Object.hasOwn(data, "tokens")
        ? data.tokens
        : hook.originalData?.tokens,
    });
    if (added.length === 0) return;
    throw undefinedSharedStyleVariablesRefusal(added);
  };
}

/**
 * The stored variables a write drops: held before, absent after, and not
 * supplied by the code, by identity.
 */
export function droppedVariables(
  before: unknown,
  after: unknown,
  supplied: ReadonlySet<string>
): NamedVariable[] {
  const kept = storedVariables(after);
  return [...storedVariables(before).values()].filter(
    variable => !kept.has(variable.id) && !supplied.has(variable.id)
  );
}

/**
 * The stored shared styles a write drops: an id held before, absent after,
 * and not one the code supplies, read by the same entry identity the lock
 * guard reads (the first entry with an id). Dropping a stored override of a
 * code class resets it, and the class is still defined, so that drops
 * nothing.
 */
export function droppedSharedStyles(
  before: unknown,
  after: unknown,
  supplied: ReadonlySet<string>
): string[] {
  const kept = classEntriesById(after);
  return [...classEntriesById(before).keys()].filter(
    id => !kept.has(id) && !supplied.has(id)
  );
}

/**
 * The shared-style guard as the Single runs it. The settings write, and only
 * it, is judged with the open breakpoint removal's ids, read from the
 * plugin's own table: a locked style may come back stripped of exactly those,
 * or, while an undo is open, exactly as the undo puts it back. Where the open
 * work cannot be read, nothing extra is accepted.
 */
function sharedStyleGuard(
  openRemoval: OpenRemovalReader | undefined,
  defaults: SiteStyleData | undefined
): (
  hook: Parameters<typeof refuseSharedStyleChangesOutsideTheirRoutes>[0]
) => Promise<void> {
  return async hook => {
    const settingsWrite = hook.context?.[SITE_SETTINGS_WRITE] === true;
    const touchesClasses =
      hook.data !== undefined && Object.hasOwn(hook.data, "classes");
    // The settings route writes the Single on its own, never inside a
    // transaction, so its write may read the removal on the pool.
    const work =
      settingsWrite && touchesClasses
        ? await openRemovalFor(openRemoval, { inTransaction: false })
        : null;
    const supplied = suppliedForWrite(defaults, hook);
    refuseSharedStyleChangesOutsideTheirRoutes(
      hook,
      work?.kind === "strip" ? work.removal.ids : undefined,
      new Map(supplied.map(entry => [entry.id, entry])),
      work?.kind === "restore" && work.classes !== undefined
        ? restoredTier(hook.originalData?.classes, supplied, work.classes)
        : undefined
    );
  };
}

/**
 * The code's classes as a removal's strip and its undo met them: across the
 * range the write leaves stored (its own tokens, else those stored), so the
 * override either stored of a text style made with "Fluid…" matches.
 */
function suppliedForWrite(
  defaults: SiteStyleData | undefined,
  hook: {
    readonly data?: Record<string, unknown>;
    readonly originalData?: Record<string, unknown>;
  }
): readonly NamedClass[] {
  const tokens =
    hook.data !== undefined && Object.hasOwn(hook.data, "tokens")
      ? hook.data.tokens
      : hook.originalData?.tokens;
  return configuredClassesOver(defaults, tokens);
}

/** What an open undo kept of the shared styles, with every id it took out. */
type RestoredClasses = NonNullable<
  Extract<OpenWork, { readonly kind: "restore" }>["classes"]
>;

/**
 * The stored class tier as an undo's settings write leaves it, by id: the
 * same restore the undo writes (`restoreClasses`), so the lock accepts that
 * write and nothing else.
 */
function restoredTier(
  stored: unknown,
  supplied: readonly NamedClass[],
  classes: RestoredClasses
): ReadonlyMap<string, unknown> {
  const tier = readStoredJson(stored);
  return classEntriesById(
    restoreClasses(
      Array.isArray(tier) ? tier : [],
      supplied,
      classes.fragment,
      classes.ids
    ).value
  );
}

/** The mark the publish and discard routes put on their own writes. */
const DESIGN_CHANGES_WRITE = "pageBuilder.designChangesWrite";

/**
 * The context the design changes routes write with: the one write that may
 * set which design changes wait, and that is not itself a design change.
 */
export const DESIGN_CHANGES_WRITE_CONTEXT: Readonly<Record<string, unknown>> = {
  [DESIGN_CHANGES_WRITE]: true,
};

/** A write's hook call, as the design changes judge it. */
interface DesignWriteHook {
  data?: Record<string, unknown>;
  originalData?: Record<string, unknown>;
  user?: { id: string };
  principal?: unknown;
  context?: Record<string, unknown>;
}

/** Whether a person (or a key acting for one) made the write. */
function madeByCaller(hook: DesignWriteHook): boolean {
  return hook.user !== undefined || hook.principal !== undefined;
}

/**
 * Leave out of a caller's write the waiting design changes it sends: what
 * waits is recorded by the Single from the values a write changes, and moved
 * only by the publish and discard routes, which judge who may and what the
 * author was shown. Left out rather than refused, so a write that carries the
 * field through unread (a restored version's snapshot, a form sending every
 * field) still stores its sections, which then wait as any change does.
 * Server code acting as nobody is trusted, as everywhere on this Single.
 */
function ignoreDesignChangesOutsideTheirRoutes(
  hook: DesignWriteHook
): Record<string, unknown> | undefined {
  const data = hook.data;
  if (data === undefined || !Object.hasOwn(data, DESIGN_CHANGES_FIELD)) {
    return undefined;
  }
  if (hook.context?.[DESIGN_CHANGES_WRITE] === true) return undefined;
  if (!madeByCaller(hook)) return undefined;
  const { [DESIGN_CHANGES_FIELD]: _ignored, ...rest } = data;
  return rest;
}

/**
 * Whether a write's changes to the design values wait for Publish: a
 * person's, made from the builder's Design panel or any other door, except
 * the Settings routes (the site's settings reach the site at once), the
 * shared-style lock route (a lock is not a design value) and the design
 * changes routes themselves. Server code acting as nobody (an import's
 * take-back, a new site's starting values) writes the live site, as before.
 */
function designWriteWaits(hook: DesignWriteHook): boolean {
  if (!madeByCaller(hook)) return false;
  const context = hook.context ?? {};
  return (
    context[SITE_SETTINGS_WRITE] !== true &&
    context[SHARED_STYLE_LOCK_WRITE] !== true &&
    context[DESIGN_CHANGES_WRITE] !== true
  );
}

/** A stored set's screen size ids, both axes; none where it holds none. */
function breakpointIdsOf(raw: unknown): Set<string> {
  const set = checkStoredBreakpoints(readStoredJson(raw)).value;
  return new Set(
    [...(set?.viewport ?? []), ...(set?.container ?? [])].map(
      breakpoint => breakpoint.id
    )
  );
}

/** The screen sizes a write takes out of the site, and those it adds. */
function breakpointMoves(
  before: unknown,
  data: Readonly<Record<string, unknown>>
): { removed: ReadonlySet<string>; added: ReadonlySet<string> } {
  if (!Object.hasOwn(data, "breakpoints")) {
    return { removed: new Set(), added: new Set() };
  }
  const was = breakpointIdsOf(before);
  const now = breakpointIdsOf(data.breakpoints);
  return {
    removed: new Set([...was].filter(id => !now.has(id))),
    added: new Set([...now].filter(id => !was.has(id))),
  };
}

/** Two removals' takings as one: the later one's values over the earlier's. */
function mergedRemoved(
  held: PendingDesignChange["removed"],
  taken: Readonly<Record<string, Readonly<Record<string, unknown>>>>
): Record<string, Record<string, unknown>> {
  const merged: Record<string, Record<string, unknown>> = {};
  for (const source of [held ?? {}, taken]) {
    for (const [state, values] of Object.entries(source)) {
      merged[state] = { ...(merged[state] ?? {}), ...values };
    }
  }
  return merged;
}

/**
 * The waiting changes as a write that moves the site's screen sizes leaves
 * them, for each shared style that waits:
 *
 * - a size the write removes has its values taken out of the style's live
 *   copy too (`before`), as the write takes them out of the style as edited,
 *   and kept beside it (`removed`), so they cannot come back live just
 *   because a size of that id is added again;
 * - a size the write adds back while putting the style's own values back
 *   under it (a removal's undo) gets the kept values back in the live copy
 *   too. A size added afresh, its values not put back, brings none back.
 */
function withLiveBreakpoints(
  changes: StoredDesignChanges,
  moves: { removed: ReadonlySet<string>; added: ReadonlySet<string> },
  edited: DesignSections
): StoredDesignChanges {
  if (moves.removed.size === 0 && moves.added.size === 0) return changes;
  const now = designValues(edited);
  const pending = Object.fromEntries(
    Object.entries(changes.pending).map(([key, change]) => {
      if (!key.startsWith("style:") || !change.had) return [key, change];
      let next: PendingDesignChange = change;
      if (moves.removed.size > 0) {
        const split = splitClass(next.before, moves.removed);
        if (split.removed !== undefined) {
          next = {
            ...next,
            before: split.entry,
            removed: mergedRemoved(next.removed, split.removed),
          };
        }
      }
      const restoring = [...moves.added].filter(id =>
        heldUnder(next.removed, id)
      );
      if (restoring.length > 0) {
        const backIn = new Set(
          restoring.filter(
            id => splitClass(now.get(key), new Set([id])).removed !== undefined
          )
        );
        if (backIn.size > 0) next = restoredLive(key.slice(6), next, backIn);
      }
      return [key, next];
    })
  );
  return { ...changes, pending };
}

/** Whether the kept takings hold values under screen size `id`. */
function heldUnder(
  removed: PendingDesignChange["removed"],
  id: string
): boolean {
  return Object.values(removed ?? {}).some(values => Object.hasOwn(values, id));
}

/** A waiting style's live copy with the kept values under `ids` put back. */
function restoredLive(
  id: string,
  change: PendingDesignChange,
  ids: ReadonlySet<string>
): PendingDesignChange {
  const kept = change.removed ?? {};
  const back: Record<string, Record<string, unknown>> = {};
  const rest: Record<string, Record<string, unknown>> = {};
  for (const [state, values] of Object.entries(kept)) {
    for (const [size, value] of Object.entries(values)) {
      const into = ids.has(size) ? back : rest;
      into[state] = { ...(into[state] ?? {}), [size]: value };
    }
  }
  const [before] = restoreClasses(
    [change.before],
    [],
    { classes: { [id]: back }, overridden: [] },
    ids
  ).value;
  const { removed: _kept, ...without } = change;
  return {
    ...without,
    before,
    ...(Object.keys(rest).length === 0 ? {} : { removed: rest }),
  };
}

/**
 * The Single's last step before a write is stored: each design value an
 * author's write changes is recorded as waiting for Publish, with the value
 * the live site keeps using (`site-style-drafts`). After validation, so every
 * guard and validator has judged the sections as the builder will draw them.
 * A write that changes no design value stores nothing more.
 */
function recordDesignChanges(
  now: () => Date = () => new Date()
): (hook: DesignWriteHook) => Record<string, unknown> | undefined {
  return hook => {
    const data = hook.data;
    if (data === undefined || hook.context?.[DESIGN_CHANGES_WRITE] === true) {
      return undefined;
    }
    const touches = ["tokens", "fonts", "classes", "breakpoints"].some(
      section => Object.hasOwn(data, section)
    );
    if (!touches) return undefined;
    const stored = readDesignChanges(hook.originalData?.[DESIGN_CHANGES_FIELD]);
    const after = designSectionsAfter(hook.originalData, data);
    // A write that does not wait changes nothing that waits, except that a
    // waiting value it puts back to its live value waits no longer.
    const next = designWriteWaits(hook)
      ? draftedChanges(stored, {
          before: designSectionsOf(hook.originalData),
          after,
          ...(hook.user === undefined ? {} : { by: hook.user.id }),
          at: now().toISOString(),
        })
      : withLiveBreakpoints(
          touchedChanges(withoutSettledChanges(stored, after), {
            before: designSectionsOf(hook.originalData),
            after,
            ...(hook.user === undefined ? {} : { by: hook.user.id }),
            at: now().toISOString(),
          }),
          breakpointMoves(hook.originalData?.breakpoints, data),
          after
        );
    if (sameStoredValue(next, stored)) return undefined;
    return { ...data, [DESIGN_CHANGES_FIELD]: next };
  };
}

/**
 * The Site Style single: the one global, versioned, access-controlled
 * document a site's stored style edits live in.
 *
 * - `versions: true`, because a site's whole look changes in one write and a
 *   restorable history is the difference between an experiment and an
 *   accident.
 * - NO code-defined access block, so read and update alike fall through to the
 *   `read-site-style` / `update-site-style` permissions seeded with the single.
 *   A published render is unaffected: its loaders read the stored sections
 *   as the server, since every published page compiles them into the public
 *   CSS a visitor is served. Nothing else the permission guards (the version
 *   list, a version, a diff or the autosave) is read that way.
 * - Plain `json` fields rather than structured ones, because the shapes are
 *   the ENGINE's contracts and the style studios that will edit them write
 *   whole sections at a time; a field-per-property schema here would be a
 *   third statement of shapes two packages already agree on.
 */
export function siteStyleSingle(
  policy: SectionPolicy = {},
  /** The open breakpoint removal, which a locked shared style may be stripped by. */
  openRemoval?: OpenRemovalReader,
  /**
   * The in-use check a write dropping a variable is judged by, once the
   * plugin is installed; absent, such a write is not judged.
   */
  variablesInUse?: () => VariablesInUseCheck | undefined,
  /**
   * The variables the record holds when it is first created: a new site's
   * starter values (`site-style-starter`), or nothing. Read by core only
   * when it creates the row, so a stored record is never changed by it.
   */
  firstTokens?: () => unknown
): SingleConfig {
  return defineSingle({
    slug: SITE_STYLE_SLUG,
    label: { singular: "Site Style" },
    versions: true,
    // A precondition, so before validation: a refused write learns where the
    // change is made rather than what is wrong with a value it may not set.
    hooks: {
      beforeValidate: [
        // A setting the site's code locks is refused before anything else
        // judges the write: whichever door it came through, the answer is
        // that the code sets it.
        lockedSettingsGuard(policy.defaults),
        // Next, so every guard below judges the classes it remakes: a text
        // style's fluid size follows a change of the range in this same write.
        fluidClassesFollowRange(policy.defaults, sharedStyleName),
        refuseBreakpointsOutsideSettings,
        // The prefix's one door, judged like the breakpoints' above.
        prefixOutsideSettingsGuard(policy.defaults),
        sharedStyleGuard(openRemoval, policy.defaults),
        variableRemovalGuard(variablesInUse, policy.defaults),
        sharedStyleVariableGuard(policy.defaults),
        // What waits for Publish moves only through its routes.
        ignoreDesignChangesOutsideTheirRoutes,
      ],
      // Last, on the sections every guard above has judged: an author's
      // change of a design value waits for Publish.
      beforeChange: [recordDesignChanges()],
    },
    // No `access` block, deliberately: read and update both fall through to
    // the `read-site-style` / `update-site-style` permissions seeded with the
    // single and granted to super_admin, so a role reaches this document only
    // by being given one.
    //
    // A code-defined read rule cannot serve the anonymous render it would be
    // written for. A signed-in check refuses an absent user before consulting
    // any rule, singles are not public endpoints, and the published page does not
    // use the route at all — `loadSiteStyle` asks the Direct API for the
    // server's trust in so many words, which returns from `checkSingleAccess`
    // before the rule is reached. That trust is sound because the loader
    // returns only the sections every published page compiles into public
    // CSS (tokens, fonts, classes, breakpoints) and the document's version.
    // What such a rule DOES reach is every authenticated
    // principal, returning ahead of the permission lookup, and the `read`
    // action spans more than the published document: the version list, a
    // version, a version diff and the autosave recovery point all resolve to
    // `read` on this slug. None of those is emitted into a public page.
    admin: {
      // Kept out of the admin's Content menu and table: its form shows these
      // settings as JSON text, and they are edited in the builder's Design
      // panel and Settings instead. Hidden only from navigation; the Single
      // keeps its route, its API and its permissions, as the plugin's other
      // two Singles do.
      hidden: true,
      icon: "Palette",
      description:
        "Site-wide variables, fonts, shared styles and screen sizes for pages built from blocks.",
    },
    fields: [
      json({
        name: "tokens",
        label: "Variables",
        validate: refusing(raw => checkStoredTokens(raw, policy)),
        // Answering nothing leaves the column empty, as no default does:
        // core stores a default only where one is given.
        ...(firstTokens === undefined
          ? {}
          : {
              defaultValue: firstTokens as () => Record<string, unknown>,
            }),
        admin: {
          description:
            'The site\'s variables: { tokens: [{ id?, name, label?, kind, values: { light, dark? }, fluid?: { small, large }, group? }], prefix?, darkMode?, fluidRange?: { min, max }, order?: [identity], builtInColoursShown?: boolean, siteText?: { body?, h1?…h6?, link?, button?, caption? } }. Values are per mode; "light" is what a reader with no mode set resolves. `id` is the variable\'s stable identity — set it once and a later rename of `name` leaves every page that references the variable working; omit it and the name is the identity. `fluid` is the two sizes in px a fluid size was made from, and `fluidRange` the screen widths in px it grows between (360 to 1280 when absent). `group` is the named group a color is listed under and `order` the identities of the colors in the order they are listed, both display-only. `builtInColoursShown: false` leaves the built-in colors the site does not use out of the Design panel and the color pickers; they are still written on every page. `siteText` sets the text of every page: each row holds `fontFamily`, `fontSize` and `lineHeight` (a variable reference such as { $token: "font-size.h2" } or a value; the Body font is `body.fontFamily` set to { $token: "font.body" } and the Headings font is `fontFamily` set to { $token: "font.heading" } on every heading row), and the `link` row `color`, `hoverColor` and `underline` ("always", "hover" or "never") instead; a row left out keeps its built-in value.',
        },
      }),
      json({
        name: "fonts",
        label: "Font faces",
        validate: refusing(checkStoredFonts),
        admin: {
          description:
            "Self-hosted @font-face definitions: [{ family, src: [{ url, format? }], weight?, style? }]. Files must live on this site.",
        },
      }),
      json({
        name: "classes",
        label: "Named classes",
        // The one section whose gate is given the site's host policy: a class
        // is emitted verbatim into every public page's sheet, so a `url()`
        // stored here is fetched by every visitor. Tokens reach the page as a
        // `var()` substitution, which is why their own gate is the last place
        // a URL can be stopped and this one is the last place a class's can.
        validate: refusing(raw => checkStoredClasses(raw, policy)),
        admin: {
          description:
            "Reusable style presets: [{ id, slug, label?, orderIndex, styles, locked? }]. Documents reference a class by id; a later orderIndex overrides an earlier one. `label` is the name authors see; `locked: true` holds the class as it is until it is unlocked.",
        },
      }),
      json({
        name: DESIGN_CHANGES_FIELD,
        label: "Design changes waiting to be published",
        validate: (value: unknown): string | true => {
          const issues = designChangesIssues(value);
          return issues.length === 0 ? true : issues.join(" ");
        },
        admin: {
          description:
            'The design changes waiting to be published: { pending: { [value]: { had, before?, by?, at } }, published: { [value]: { by?, at } } }. A value is "token:<identity>", "text:<row>", "tokens:<setting>", "font:<face>" or "style:<id>". A published page reads the sections above with each waiting value put back to `before` (absent where `had` is false). Written by the Single itself and by the publish and discard routes; empty on a site with nothing waiting.',
        },
      }),
      json({
        name: "breakpoints",
        label: "Screen sizes",
        validate: refusing(checkStoredBreakpoints),
        admin: {
          description:
            "The site's screen sizes: { viewport: [{ id, label, maxWidth? }], container: [...] }. Ids must be unique across both axes; the base screen size has no maxWidth.",
        },
      }),
    ],
  });
}

/**
 * The one read a route needs: the stored single. Structural rather than the
 * generated reader type, because the generated single-slug union is the HOST
 * app's — it may not exist yet when this plugin is being wired, and this
 * document's slug is the plugin's to know.
 */
export interface SiteStyleReader {
  findSingle(args: {
    slug: string;
    overrideAccess?: boolean;
  }): Promise<unknown>;
}

/**
 * The stored document's four sections exactly as stored, each `null` where
 * nothing is stored, and nothing else the row carries (its id, timestamps or
 * any field a host added).
 */
function storedSiteStyleOf(doc: unknown): StoredSiteStyle {
  const record =
    typeof doc === "object" && doc !== null
      ? (doc as Record<string, unknown>)
      : {};
  return {
    tokens: record.tokens ?? null,
    fonts: record.fonts ?? null,
    classes: record.classes ?? null,
    breakpoints: record.breakpoints ?? null,
  };
}

/**
 * The stored site style: the one server-side read of the document, which the
 * published render layers over the defaults ({@link loadSiteStyle}) and the
 * editor's route answers as it is.
 *
 * Read with whatever access posture the reader has, unless `overrideAccess` is
 * set. The published render's loaders set it ({@link loadSiteStyle} and the
 * package root's), since every published page compiles these sections into
 * the CSS a visitor is served; a route sets it after deciding who may ask.
 * What this returns is those four sections and the version, never the
 * Single's version list, a diff or the autosave.
 */
export async function readStoredSiteStyle(args: {
  nextly: SiteStyleReader;
  /** The Single's RESOLVED slug, where a host renamed it. */
  slug?: string;
  /** Read past the Single's own read permission. */
  overrideAccess?: true;
}): Promise<StoredSiteStyle> {
  return (await readStoredSiteStyleVersioned(args)).stored;
}

/**
 * The stored site style, and the Single's version as the same read gave it,
 * for a write made from that read to send back.
 */
export async function readStoredSiteStyleVersioned(
  args: Parameters<typeof readStoredSiteStyle>[0]
): Promise<{
  stored: StoredSiteStyle;
  rev: string | undefined;
  /** The design changes waiting to be published, as the same read gave them. */
  changes: StoredDesignChanges;
}> {
  const doc = await args.nextly.findSingle({
    slug: args.slug ?? SITE_STYLE_SLUG,
    ...(args.overrideAccess === true ? { overrideAccess: true } : {}),
  });
  return {
    stored: storedSiteStyleOf(doc),
    rev: documentVersionOf(doc),
    changes: readDesignChanges(
      typeof doc === "object" && doc !== null
        ? (doc as Record<string, unknown>)[DESIGN_CHANGES_FIELD]
        : undefined
    ),
  };
}

/**
 * The stored site style as the live site uses it: each design change still
 * waiting put back to the value the site published. The stored record as it
 * is where nothing waits, so a site with no unpublished design change pays
 * nothing for this, and nothing an author is still trying reaches a visitor.
 */
export function publishedStoredSiteStyle(
  stored: StoredSiteStyle,
  changes: StoredDesignChanges
): StoredSiteStyle {
  if (Object.keys(changes.pending).length === 0) return stored;
  return { ...stored, ...publishedSections(stored, changes) };
}

/**
 * The stored site style a published page is drawn with: one read of the
 * Single, past its own read permission for the reason {@link loadSiteStyle}
 * gives, with the design changes still waiting left out.
 */
export async function readPublishedSiteStyle(args: {
  nextly: SiteStyleReader;
  /** The Single's RESOLVED slug, where a host renamed it. */
  slug?: string;
}): Promise<StoredSiteStyle> {
  const { stored, changes } = await readStoredSiteStyleVersioned({
    nextly: args.nextly,
    overrideAccess: true,
    ...(args.slug === undefined ? {} : { slug: args.slug }),
  });
  return publishedStoredSiteStyle(stored, changes);
}

/**
 * The site style a published route serves: config defaults with the stored
 * document layered on top, ready to hand to a route helper's `siteStyles`.
 *
 * Called per request (route helpers accept it as an async provider), so an
 * admin's saved edit reaches the next page view rather than the next deploy.
 * A site that has never stored anything gets its defaults back: a single with
 * no row reads as a default document whose sections are all absent.
 *
 * Errors propagate. A read that cannot reach the database will fail the page
 * render anyway; catching here would serve an unstyled page that looks like a
 * content decision instead of an outage.
 */
export async function loadSiteStyle(args: {
  nextly: SiteStyleReader;
  /**
   * The site style the site's code states, as `pageBuilder({ siteStyle })`
   * takes it: hand both the same object.
   */
  defaults?: SiteStyleOptions;
  /** The Single's RESOLVED slug, where a host renamed it. */
  slug?: string;
}): Promise<SiteStyleData> {
  return (await loadSiteStyleVersioned(args)).style;
}

/**
 * The site style as {@link loadSiteStyle} gives it, and the Single's version
 * as that read gave it, for a write made from the style to send back.
 */
export async function loadSiteStyleVersioned(
  args: Parameters<typeof loadSiteStyle>[0]
): Promise<{ style: SiteStyleData; rev: string | undefined }> {
  // Read as the server, whoever the page is drawn for: this returns only the
  // stored tokens, fonts, classes and breakpoints and the document's version,
  // and every published page compiles those sections into the public CSS a
  // signed-out visitor is served. Nothing else the Single's read permission
  // guards (its version list, a version, a diff or the autosave) is read
  // here. The trust stays inside this loader; a caller has no option to
  // change it.
  const { stored, rev } = await readStoredSiteStyleVersioned({
    nextly: args.nextly,
    overrideAccess: true,
    ...(args.slug === undefined ? {} : { slug: args.slug }),
  });
  return {
    style: resolvedSiteStyleOf(stored, codeSiteStyle(args.defaults)),
    rev,
  };
}

/** The site style a stored record resolves to over the code's defaults. */
export function resolvedSiteStyleOf(
  stored: StoredSiteStyle,
  defaults: SiteStyleData | undefined
): SiteStyleData {
  return resolveSiteStyle(defaults, readSiteStyleRecord(stored));
}

/**
 * The site style the Single's document `doc` resolves to over the code's
 * defaults, as {@link loadSiteStyle} resolves it: the one reading for every
 * judgement of a write against the site's definitions, whether `doc` was read
 * through the Direct API or on a write's own transaction. Each section is
 * read as stored, SQLite's text included.
 */
export function siteStyleOfDocument(
  doc: unknown,
  defaults: SiteStyleData | undefined
): SiteStyleData {
  const stored = storedSiteStyleOf(doc);
  return resolvedSiteStyleOf(
    {
      ...stored,
      tokens: readStoredJson(stored.tokens) ?? null,
      fonts: readStoredJson(stored.fonts) ?? null,
      classes: readStoredJson(stored.classes) ?? null,
      breakpoints: readStoredJson(stored.breakpoints) ?? null,
    },
    defaults
  );
}
