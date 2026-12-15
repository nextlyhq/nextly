/**
 * The site's style inputs, in one place.
 *
 * Tokens, fonts, named classes and breakpoints are site-level data this plugin
 * owns: the engine never reads storage, so it validates and compiles against
 * whatever set it is handed, and the answer to "what does this site define"
 * has to come from here.
 *
 * The inputs are LAYERED, and this module is the one merge point:
 *
 * 1. Config-supplied defaults — what the host's code states on the
 *    `pageBuilder({ siteStyle })` factory. A site whose design lives in the
 *    repository states it here and needs no database row.
 * 2. The stored Site Style document — what admins write through the API or,
 *    later, the style studios. Stored values override config defaults,
 *    except a setting the code locks (`{ value, locked: true }`), which the
 *    code's value always gives ({@link siteSetting}).
 *
 * `resolveSiteStyle` is the one implementation of that layering. The engine
 * applies a third, lower tier on its own — `resolveSiteTokens` layers the
 * merged token set over the engine's guaranteed defaults — so the full order
 * on a published page is engine defaults, then config defaults, then stored
 * edits: the theme.json arrangement of core, then the theme, then the user's
 * saved styles.
 *
 * It lives in its own module because SEVERAL surfaces need it and they must
 * not disagree. The field validator compiles a document against these
 * breakpoints; the editor canvas compiles the site sheet against them to draw
 * the same document; the published route compiles the sheet it serves. Two
 * merges written separately look identical on the day they are written, and
 * the day they diverge the canvas draws a layout the validator does not
 * accept — with each side internally consistent, so nothing looks wrong.
 *
 * Node-safe: no React, no admin imports. The validator runs server-side.
 *
 * @module @nextlyhq/plugin-page-builder/site-style
 */
import {
  DEFAULT_FLUID_RANGE,
  authoredBreakpoints,
  breakpointsOrBuiltIn,
  classesAcrossFluidRange,
  fluidValue,
  isLook,
  resolveTokenPrefix,
  sameJsonValue,
  sameSiteToken,
  tokenIdentity,
} from "@nextlyhq/blocks-engine";
import type {
  BreakpointSet,
  DarkModeStrategy,
  FluidRangeWidths,
  FluidSizes,
  FontFaceDef,
  NamedClass,
  SiteSheetInput,
  SiteTextMap,
  SiteTextRole,
  SiteToken,
  SiteTokenSet,
} from "@nextlyhq/blocks-engine";

import type { SiteCssPrefixRead } from "./library-contract";
import { siteFluidRange } from "./site-fluid-range";

/**
 * One tier of site style: what a host's config states, or what the stored
 * Site Style document holds. Every shape is the engine's own — a parallel
 * declaration here would be a second statement of the same contract, free to
 * drift from the one the compiler reads.
 *
 * `tokens` carries modes already: a `SiteToken`'s `values` holds `light`
 * (required) and `dark` (optional), so a stored token set never needs a
 * format migration when the mode UI arrives.
 */
export interface SiteStyleData {
  /** Design tokens, with per-mode values. Emitted as custom properties. */
  tokens?: SiteTokenSet;
  /** Self-hosted font faces. Remote sources are refused by the engine. */
  fonts?: readonly FontFaceDef[];
  /** The named-class library, in the order classes override one another. */
  classes?: readonly NamedClass[];
  /** The site's breakpoints, on both axes. */
  breakpoints?: BreakpointSet;
  /**
   * The settings the site's code locks, worked out from the
   * `{ value, locked: true }` a host writes next to each value
   * ({@link codeSiteStyle}). Read from the code tier only: a stored record
   * never locks anything.
   */
  locked?: readonly SiteSettingKey[];
}

/**
 * The site-wide settings the site's code can set and an admin can change
 * too: the screen sizes, the CSS variable prefix, the screen sizes fluid
 * text grows between, and how dark mode is switched on. Each is one value,
 * read as three ({@link siteSetting}): the code's, the admin's saved change
 * if any, and whether the code locks it.
 */
export const SITE_SETTING_KEYS = [
  "breakpoints",
  "prefix",
  "fluidRange",
  "darkMode",
] as const;

/** One of the settings the code and the admin share. */
export type SiteSettingKey = (typeof SITE_SETTING_KEYS)[number];

/** Each shared setting's value. */
export interface SiteSettingValues {
  breakpoints: BreakpointSet;
  prefix: string;
  fluidRange: FluidRangeWidths;
  darkMode: DarkModeStrategy;
}

/**
 * A value the site's code sets, with whether it is locked: written next to
 * the value in `pageBuilder({ siteStyle })`, in place of the value alone.
 *
 * ```ts
 * siteStyle: { tokens: { tokens: [], prefix: { value: "--brand-", locked: true } } }
 * ```
 *
 * Locked, the site always uses the code's value: the admin shows it
 * read-only, "Set by your developer", and every write of it is refused.
 * `locked: false` is the same as the value alone, a starting value the
 * admin can change.
 */
export interface Locked<T> {
  readonly value: T;
  readonly locked: boolean;
}

/** A shared setting as the site's code may write it: the value, or locked. */
export type Lockable<T> = T | Locked<T>;

/**
 * The site's tokens as the site's code writes them: the engine's own set,
 * with each shared setting lockable.
 */
export type SiteTokenOptions = Omit<
  SiteTokenSet,
  "prefix" | "fluidRange" | "darkMode"
> & {
  /** The CSS variable prefix (`--site-` unless set). Lockable. */
  prefix?: Lockable<string>;
  /** The screen widths in px fluid text grows between. Lockable. */
  fluidRange?: Lockable<FluidRangeWidths>;
  /** How dark mode is switched on. Lockable. */
  darkMode?: Lockable<DarkModeStrategy>;
};

/**
 * The site style as `pageBuilder({ siteStyle })` and `loadSiteStyle`'s
 * `defaults` take it: a {@link SiteStyleData}, where each shared setting
 * may be written `{ value, locked: true }` to lock it.
 */
export type SiteStyleOptions = Omit<
  SiteStyleData,
  "tokens" | "breakpoints" | "locked"
> & {
  tokens?: SiteTokenOptions;
  /** The site's screen sizes, on both axes. Lockable. */
  breakpoints?: Lockable<BreakpointSet>;
};

/**
 * Whether `value` is a setting written with its lock: exactly `value` and a
 * boolean `locked`, which no shared setting's own value is.
 */
function isLocked(value: unknown): value is Locked<unknown> {
  if (typeof value !== "object" || value === null) return false;
  if (Array.isArray(value)) return false;
  const keys = Object.keys(value);
  return (
    keys.length === 2 &&
    Object.hasOwn(value, "value") &&
    typeof (value as { locked?: unknown }).locked === "boolean"
  );
}

/**
 * The code tier as the plugin reads it: each `{ value, locked }` a host
 * wrote replaced by its value, and the settings it locks listed in
 * `locked`. A style holding no lock comes back as the same object, so a
 * reader keeping it by identity keeps it; read again, a code tier comes
 * back as it is.
 */
export function codeSiteStyle(options: SiteStyleOptions): SiteStyleData;
export function codeSiteStyle(
  options: SiteStyleOptions | undefined
): SiteStyleData | undefined;
export function codeSiteStyle(
  options: SiteStyleOptions | undefined
): SiteStyleData | undefined {
  if (options === undefined) return undefined;
  const tokens = options.tokens;
  const wrapped =
    isLocked(options.breakpoints) ||
    (tokens !== undefined &&
      (isLocked(tokens.prefix) ||
        isLocked(tokens.fluidRange) ||
        isLocked(tokens.darkMode)));
  if (!wrapped) return options as SiteStyleData;
  // A code tier read before keeps the locks it lists.
  const locked = new Set<SiteSettingKey>(
    (options as Pick<SiteStyleData, "locked">).locked ?? []
  );
  const take = <T>(
    key: SiteSettingKey,
    value: Lockable<T> | undefined
  ): T | undefined => {
    if (!isLocked(value)) return value;
    if (value.locked) locked.add(key);
    return value.value;
  };
  const {
    tokens: _tokens,
    breakpoints,
    locked: _locked,
    ...rest
  } = options as SiteStyleOptions & Pick<SiteStyleData, "locked">;
  const breakpointSet = take("breakpoints", breakpoints);
  let codeTokens: SiteTokenSet | undefined;
  if (tokens !== undefined) {
    const { prefix, fluidRange, darkMode, ...own } = tokens;
    const values = {
      prefix: take("prefix", prefix),
      fluidRange: take("fluidRange", fluidRange),
      darkMode: take("darkMode", darkMode),
    };
    codeTokens = {
      ...own,
      ...Object.fromEntries(
        Object.entries(values).filter(([, value]) => value !== undefined)
      ),
    };
  }
  return {
    ...rest,
    ...(codeTokens === undefined ? {} : { tokens: codeTokens }),
    ...(breakpointSet === undefined ? {} : { breakpoints: breakpointSet }),
    ...(locked.size === 0 ? {} : { locked: [...locked] }),
  };
}

/**
 * A shared setting read as its three values, the answer every screen and
 * every write takes it from ({@link siteSetting}).
 */
export interface SiteSettingLayers<T> {
  /**
   * What the site uses: the code's value when it locks it, otherwise the
   * admin's change where there is one, otherwise the code's.
   */
  readonly value: T | undefined;
  /** The value the site's code sets; absent when it sets none. */
  readonly code: T | undefined;
  /**
   * The admin's saved change; absent when there is none. Kept while the
   * code locks the setting, though then the site does not use it.
   */
  readonly stored: T | undefined;
  /**
   * The site uses an admin's change in place of a value its code sets: the
   * screen says "Changed here", shows the code's value, and offers "Use the
   * code value", which removes the change.
   */
  readonly changed: boolean;
  /**
   * The code locks it: the screen shows it read-only, "Set by your
   * developer", and every write of another value is refused.
   */
  readonly locked: boolean;
}

/**
 * The setting `key` as one tier states it: a stored set of screen sizes
 * only where it defines one (an empty set means nothing is stored), and a
 * token setting as the tier's `tokens` hold it.
 */
function settingIn<K extends SiteSettingKey>(
  key: K,
  tier: SiteStyleData | undefined
): SiteSettingValues[K] | undefined {
  if (key === "breakpoints") {
    const set = tier?.breakpoints;
    return (hasBreakpoints(set) ? set : undefined) as
      | SiteSettingValues[K]
      | undefined;
  }
  // Read as the record of settings it is, so one key reads any of them.
  const tokens: Partial<Record<SiteSettingKey, unknown>> | undefined =
    tier?.tokens;
  return tokens?.[key] as SiteSettingValues[K] | undefined;
}

/**
 * Whether two values of the setting `key` are the same: screen sizes by
 * what they define (the built-in base row is no difference), the others as
 * JSON values.
 */
export function sameSettingValue(
  key: SiteSettingKey,
  a: unknown,
  b: unknown
): boolean {
  if (key !== "breakpoints") return sameJsonValue(a, b);
  if (a === undefined || b === undefined) return a === b;
  return sameJsonValue(
    authoredBreakpoints(a as BreakpointSet),
    authoredBreakpoints(b as BreakpointSet)
  );
}

/** Whether the site's code locks `key`. */
export function codeLocks(
  defaults: Pick<SiteStyleData, "locked"> | undefined,
  key: SiteSettingKey
): boolean {
  return defaults?.locked?.includes(key) === true;
}

/**
 * The one answer to "what does this setting come to, and where from", for
 * every setting the code and the admin share: the code's value when the
 * code locks it, otherwise the admin's change if present, otherwise the
 * code's. The merge ({@link resolveSiteStyle}), the screens' marks and
 * every write's refusal read it here, so they cannot disagree.
 *
 * `defaults` is the code tier ({@link codeSiteStyle}), `stored` the admin's
 * saved record. A change equal to the code's value is not "changed": it
 * draws the same, and a save of it stores nothing where a write can say so.
 */
export function siteSetting<K extends SiteSettingKey>(
  key: K,
  defaults: SiteStyleData | undefined,
  stored: SiteStyleData | undefined
): SiteSettingLayers<SiteSettingValues[K]> {
  // The code's screen sizes as it states them, an empty set included, which
  // is what the site draws with when nothing is stored.
  const raw =
    key === "breakpoints"
      ? (defaults?.breakpoints as SiteSettingValues[K] | undefined)
      : settingIn(key, defaults);
  const code = key === "breakpoints" ? settingIn(key, defaults) : raw;
  const saved = settingIn(key, stored);
  const locked = codeLocks(defaults, key);
  return {
    value: locked ? raw : (saved ?? raw),
    code,
    stored: saved,
    changed:
      !locked &&
      saved !== undefined &&
      code !== undefined &&
      !sameSettingValue(key, saved, code),
    locked,
  };
}

/**
 * What the server log says when a host still passes `siteStyle.spacingMode`,
 * or nothing when it does not. The option was removed: blocks are always
 * spaced by the gap of the container holding them. It is no longer in the
 * option's type, so only an untyped host reaches this, and it still starts:
 * the value is ignored rather than refused, since refusing would take a site
 * down over a setting that no longer does anything.
 */
export function removedSiteStyleOption(siteStyle: unknown): string | undefined {
  if (typeof siteStyle !== "object" || siteStyle === null) return undefined;
  if (!Object.hasOwn(siteStyle, "spacingMode")) return undefined;
  return "[page-builder] `siteStyle.spacingMode` was removed and is ignored: blocks are always spaced by the gap of the container holding them. Remove it from the pageBuilder() options.";
}

/**
 * The merged site style: config defaults with stored edits layered on top.
 *
 * The granularity of "layered" differs by section, and each choice follows
 * from what a partial override would mean there:
 *
 * - **Tokens merge by IDENTITY** — `id` when the token carries one, and the
 *   name when it does not. Per entry rather than whole-set, because a site
 *   storing one brand colour must not lose the config's `content.width`: an
 *   unresolved custom property invalidates the declaration silently, so
 *   replacement fails invisibly. The KEY is the identity rather than the name
 *   because a tier overrides the token and not the label — a site that renamed
 *   a config token holds it under the config token's identity with a name of
 *   its own, and keying on the name would leave the config entry standing
 *   beside it. Same key, for that reason, as the engine's `resolveSiteTokens`,
 *   which this result is later handed to for the engine-defaults tier. For a
 *   set where nothing carries an id this is exactly the name merge it has
 *   always been. `prefix` and `darkMode` are site-wide decisions, not per-token
 *   values, so the stored ones win when stated.
 * - **Classes merge by ID.** A document references a class by its id, so the
 *   id is the unit of override: a stored class replaces the config class with
 *   the same id and keeps every other one. Each entry keeps its own
 *   `orderIndex`; precedence stays the engine's question.
 *   The config's classes are first taken across the site's fluid range
 *   ({@link configuredClassesAt}), so a text style the code made fluid
 *   follows a range the site stores, as a stored one does.
 * - **Fonts merge by face identity** — family, weight, style and range
 *   together, because one family legitimately ships several faces and replacing by
 *   family alone would drop the italics when someone re-uploads the regular.
 * - **Breakpoints REPLACE as a whole set.** A breakpoint set is one designed
 *   cascade; splicing half of one set into half of another produces at-rules
 *   nobody chose. A stored set that defines any breakpoint wins outright; an
 *   empty stored set means "not configured" and leaves the defaults standing.
 *
 * Screen sizes, the prefix, the fluid range and the dark mode switch are
 * read through {@link siteSetting}, so a setting the code locks is the
 * code's whatever is stored.
 */
export function resolveSiteStyle(
  defaults?: SiteStyleData,
  storedTier?: SiteStyleData
): SiteStyleData {
  const stored = storedOnLockedRange(defaults, storedTier);
  const tokens = mergeTokens(defaults, stored);
  return siteStyleOf({
    tokens,
    fonts: mergeByKey(defaults?.fonts, stored?.fonts, faceIdentity),
    classes: mergeByKey(
      configuredClassesAt(defaults, tokens),
      withBuiltInNames(defaults?.classes, stored?.classes),
      c => c.id
    ),
    breakpoints: siteSetting("breakpoints", defaults, stored).value,
    // The code's locks go with the style it locks, so a style merged again
    // over another record keeps them.
    ...(defaults?.locked === undefined ? {} : { locked: defaults.locked }),
  });
}

/**
 * The stored tier as it draws across the fluid range the site's code locks:
 * each size it made with "Fluid…" (a variable's, a Site text row's, a text
 * style's) made again from its two sizes across the code's range, whatever
 * range it was saved across: one stored before the lock, or an earlier lock's.
 * The tier as it is where the code locks no range; each entry the same object
 * where nothing about it changes.
 */
function storedOnLockedRange(
  defaults: SiteStyleData | undefined,
  stored: SiteStyleData | undefined
): SiteStyleData | undefined {
  if (stored === undefined || !codeLocks(defaults, "fluidRange")) {
    return stored;
  }
  const to = siteFluidRange(undefined, defaults?.tokens);
  if (to === undefined) return stored;
  const tokens = stored.tokens;
  return siteStyleOf({
    ...stored,
    ...(tokens === undefined ? {} : { tokens: tokensOnRange(tokens, to) }),
    ...(stored.classes === undefined
      ? {}
      : { classes: stored.classes.map(entry => classOnRange(entry, to)) }),
  });
}

/** A token set with each size made with "Fluid…" made again across `to`. */
function tokensOnRange(
  tokens: SiteTokenSet,
  to: FluidRangeWidths
): SiteTokenSet {
  return {
    ...tokens,
    tokens: tokens.tokens.map(token => {
      if (token.fluid === undefined) return token;
      const light = fluidValue(token.fluid, to);
      return token.values.light === light
        ? token
        : { ...token, values: { ...token.values, light } };
    }),
    ...(tokens.siteText === undefined
      ? {}
      : {
          siteText: Object.fromEntries(
            Object.entries(tokens.siteText).map(([role, row]) => [
              role,
              row?.fluid === undefined
                ? row
                : { ...row, fontSize: fluidValue(row.fluid, to) },
            ])
          ),
        }),
  };
}

/**
 * Whether `size` is a value "Fluid…" made from `made` across some range: a
 * clamp between the two sizes. Any range, since the one it was made across
 * may be an earlier lock's, which nothing records.
 */
function madeFluidFrom(size: unknown, made: FluidSizes): boolean {
  if (typeof size !== "string") return false;
  const sample = fluidValue(made, DEFAULT_FLUID_RANGE);
  const head = sample.slice(0, sample.indexOf(", ") + 2);
  const tail = sample.slice(sample.lastIndexOf(", "));
  return size.startsWith(head) && size.endsWith(tail);
}

/**
 * A text style with each size it made with "Fluid…" made again across `to`;
 * a size typed since is the author's and is left. The same class where
 * nothing changes.
 */
function classOnRange(entry: NamedClass, to: FluidRangeWidths): NamedClass {
  const sizes = entry.fluidSizes;
  const atRest = entry.styles.base;
  if (sizes === undefined || atRest === undefined) return entry;
  let base = atRest;
  for (const [device, made] of Object.entries(sizes)) {
    const values = atRest[device];
    if (made === undefined || values === undefined) continue;
    if (!madeFluidFrom(values.fontSize, made)) continue;
    const fontSize = fluidValue(made, to);
    if (fontSize === values.fontSize) continue;
    if (base === atRest) base = { ...atRest };
    base[device] = { ...values, fontSize };
  }
  return base === atRest
    ? entry
    : { ...entry, styles: { ...entry.styles, base } };
}

/**
 * The config's classes as the site draws them: each text style the code made
 * with "Fluid…" (its `fluidSizes`) made again across the range the site uses.
 *
 * Derived each time the style is merged, and never stored. The code wrote its
 * clamps across its own range (its `fluidRange`, else 360 to 1280), so that is
 * the range they are made again from; a size that is not the clamp its sizes
 * make across it was typed by the developer and is left as written, the rule
 * a stored style follows when the range changes. The lock is not consulted: it
 * guards what the site edits, and nothing the site stores moves here.
 *
 * `tokens` is the merged token set, so the range the site stores, or one held
 * in the editor while its save waits, wins over the code's. The config's own
 * list comes back while the two ranges agree, and the same objects for every
 * class that does not change, so a reader can tell by identity that nothing
 * moved. The editor compares its edits with this, not with the config's own
 * list, or a code style the range moved would read as the site's edit and be
 * stored as an override on the next save.
 */
export function configuredClassesAt(
  defaults: Pick<SiteStyleData, "classes" | "tokens" | "locked"> | undefined,
  tokens: Pick<SiteTokenSet, "fluidRange"> | undefined
): readonly NamedClass[] | undefined {
  const classes = defaults?.classes;
  if (classes === undefined) return undefined;
  const from = siteFluidRange(defaults?.tokens, undefined);
  // The code's own range where it locks it, whatever a stored tier holds.
  const to = siteFluidRange(
    tokens,
    defaults?.tokens,
    codeLocks(defaults, "fluidRange")
  );
  if (from === undefined || to === undefined) return classes;
  if (from.min === to.min && from.max === to.max) return classes;
  return classesAcrossFluidRange(classes, from, to);
}

/**
 * What names a built-in block style, which the code states and a site may
 * not change: its name, slug, block type and whether it is the block's own
 * style. A stored override keeps only what the site changed, so it may
 * leave any of these out.
 */
export const BUILT_IN_NAME_FIELDS = [
  "label",
  "slug",
  "blockType",
  "isDefault",
] as const;

/**
 * The names a built-in block style was shown under before its current one,
 * by its id. A site that hid, starred or edited one stored its whole row, the
 * name of the day with it; a name listed here was the code's, never the
 * site's, so it reads (and is checked) as the code's name now. Only the name:
 * the row's id, slug and block type are stored as they were and stay so.
 */
const FORMER_BUILT_IN_LABELS: ReadonlyMap<string, readonly string[]> = new Map([
  ["look:core/button:text", ["Text"]],
]);

/** Whether `label` is a name the code gave the built-in `id` before. */
export function isFormerBuiltInLabel(
  id: string,
  label: string | undefined
): boolean {
  return (
    label !== undefined &&
    (FORMER_BUILT_IN_LABELS.get(id)?.includes(label) ?? false)
  );
}

/**
 * The stored classes with each override of a built-in block style given
 * the code's name fields where it leaves them out, so it merges as the
 * built-in it overrides (the image's own style stays its own, named as the
 * code names it) rather than replacing it with a nameless shared class.
 */
export function withBuiltInNames(
  defaults: readonly NamedClass[] | undefined,
  stored: readonly NamedClass[] | undefined
): readonly NamedClass[] | undefined {
  if (stored === undefined || defaults === undefined) return stored;
  const code = new Map(
    defaults.filter(isLook).map(entry => [entry.id, entry] as const)
  );
  return stored.map(entry => {
    const base = code.get(entry.id);
    if (base === undefined) return entry;
    const filled: Record<string, unknown> = { ...entry };
    // A name the code gave it before reads as the one it gives it now.
    if (isFormerBuiltInLabel(entry.id, entry.label)) delete filled.label;
    for (const field of BUILT_IN_NAME_FIELDS) {
      if (filled[field] === undefined && base[field] !== undefined) {
        filled[field] = base[field];
      }
    }
    return filled as unknown as NamedClass;
  });
}

/**
 * The stored class tier that, merged under the site's config classes, gives
 * this library.
 *
 * The same argument `tokenOverrideOf` makes, for the same reason: what the
 * canvas holds is the MERGED library, and saving it whole would copy every
 * config-supplied class into the database on the first creation and mask the
 * site's own code from then on. Only what differs is stored.
 *
 * A class is compared whole rather than by id alone, so an override that
 * changes a supplied class's name or styles is kept while an untouched copy of
 * it is dropped.
 */
export function classOverrideOf(
  defaults: readonly NamedClass[] | undefined,
  edited: readonly NamedClass[]
): NamedClass[] {
  const supplied = new Map((defaults ?? []).map(entry => [entry.id, entry]));
  return edited.filter(entry => {
    const base = supplied.get(entry.id);
    return base === undefined || !sameNamedClass(base, entry);
  });
}

/**
 * The fields of a class compared as they are. The block type a look is bound
 * to: the same styles on another type is another look. `isDefault`: a block's
 * own look edits its type's base, and the same entry without the mark is a
 * look blocks wear instead. The block style marks: an override that only
 * moves the default ★ or hides a built-in style is a difference worth storing.
 * A block style's icon and its place, which an override may set alone.
 */
const SAME_CLASS_FIELDS = [
  "id",
  "slug",
  "label",
  "locked",
  "orderIndex",
  "blockType",
  "isDefault",
  "starred",
  "hidden",
  "icon",
  "iconPlace",
] as const satisfies readonly (keyof NamedClass)[];

/**
 * Whether two classes are the same class, to the byte: every key an entry
 * stores, so an override that only names a supplied class, or only locks it,
 * is a difference worth storing.
 */
function sameNamedClass(a: NamedClass, b: NamedClass): boolean {
  return (
    SAME_CLASS_FIELDS.every(field => a[field] === b[field]) &&
    sameJsonValue(a.styles, b.styles) &&
    // The sizes a text style's fluid size was made from: an override that
    // only records them is what lets a configured style follow the range.
    // Compared as JSON records, so a key order a database chose is no change.
    sameJsonValue(a.fluidSizes, b.fluidSizes)
  );
}

/**
 * The stored tier that, merged under the site's config defaults, gives this set.
 *
 * The INVERSE of the token half of {@link resolveSiteStyle}, and the reason a
 * studio cannot save what it was handed. `useSiteStyle` answers with the config
 * defaults and the stored tier already merged, because that is what the canvas
 * has to compile — so an editor that saved its whole working set would copy
 * every config-supplied token into the database on the author's first edit.
 * From then on the site's own code could not change those values: the accidental
 * overrides would mask them, silently, and only for sites that supply defaults.
 *
 * So only what actually DIFFERS is stored: a token the config never supplied,
 * or one whose value the author has changed. The prefix and the dark-mode
 * strategy follow the same rule.
 *
 * What this deliberately cannot express is REMOVING a config-supplied token.
 * Absence from the stored tier means "no override", so the default merges
 * straight back on the next read. The studio does not offer removal for those
 * rows rather than offering one that quietly undoes itself.
 */
export function tokenOverrideOf(
  defaults: SiteTokenSet | undefined,
  edited: SiteTokenSet
): SiteTokenSet {
  const supplied = new Map(
    (defaults?.tokens ?? []).map(token => [tokenIdentity(token), token])
  );
  const tokens = edited.tokens.filter(token => {
    const base = supplied.get(tokenIdentity(token));
    return base === undefined || !sameSiteToken(base, token);
  });
  const rows = storedSiteText(defaults?.siteText, edited.siteText);
  return {
    tokens,
    ...(edited.prefix === undefined || edited.prefix === defaults?.prefix
      ? {}
      : { prefix: edited.prefix }),
    ...(edited.darkMode === undefined || edited.darkMode === defaults?.darkMode
      ? {}
      : { darkMode: edited.darkMode }),
    ...storedFluidRange(defaults, edited, tokens, rows.siteText),
    // The colour order, once the site has one of its own.
    ...(edited.order === undefined ||
    sameJsonValue(edited.order, defaults?.order)
      ? {}
      : { order: edited.order }),
    ...storedBuiltInColoursShown(defaults, edited),
    // The word styles, once the site's list differs from the code's.
    ...(edited.wordStyles === undefined ||
    sameJsonValue(edited.wordStyles, defaults?.wordStyles)
      ? {}
      : { wordStyles: edited.wordStyles }),
    ...rows,
  };
}

/**
 * Whether the built-in colours are shown, as the stored tier holds it: only
 * where it differs from the code's, so a site that never hides them, or
 * hides them as its code does, stores nothing. Unset reads as shown.
 */
function storedBuiltInColoursShown(
  defaults: SiteTokenSet | undefined,
  edited: SiteTokenSet
): Pick<SiteTokenSet, "builtInColoursShown"> {
  const shown = edited.builtInColoursShown ?? true;
  return shown === (defaults?.builtInColoursShown ?? true)
    ? {}
    : { builtInColoursShown: shown };
}

/**
 * The rows of the site's text the stored tier holds: each row that differs
 * from the code's, an empty row included (it leaves that text to the site's
 * own CSS). A row the edit holds as the code states it is left to the code,
 * so the code can still change it.
 */
function storedSiteText(
  defaults: SiteTextMap | undefined,
  edited: SiteTextMap | undefined
): Pick<SiteTokenSet, "siteText"> {
  if (edited === undefined) return {};
  const rows = Object.fromEntries(
    Object.entries(edited).filter(
      ([role, row]) =>
        defaults === undefined ||
        !Object.hasOwn(defaults, role) ||
        !sameJsonValue(row, defaults[role as SiteTextRole])
    )
  );
  return Object.keys(rows).length === 0 ? {} : { siteText: rows };
}

/**
 * The fluid range the stored tier holds: where it differs from the code's,
 * and wherever the tier holds a size made with Fluid…, so the stored sizes
 * say what they were made across. A merge of two authors' saves writes
 * those sizes again from the stored tier alone.
 */
function storedFluidRange(
  defaults: SiteTokenSet | undefined,
  edited: SiteTokenSet,
  stored: readonly SiteToken[],
  /** The Site text rows the tier stores, whose fluid sizes need it too. */
  rows: SiteTextMap | undefined
): Pick<SiteTokenSet, "fluidRange"> {
  const range =
    edited.fluidRange ?? defaults?.fluidRange ?? DEFAULT_FLUID_RANGE;
  const fluidRow = Object.values(rows ?? {}).some(
    row => row?.fluid !== undefined
  );
  if (fluidRow || stored.some(token => token.fluid !== undefined))
    return { fluidRange: range };
  return edited.fluidRange === undefined ||
    sameJsonValue(edited.fluidRange, defaults?.fluidRange)
    ? {}
    : { fluidRange: edited.fluidRange };
}

/**
 * What a studio should show once a REFUSED save has answered.
 *
 * Saves serialise but their answers do not have to arrive in order, and an
 * author can type two edits before the first one comes back. Rolling back
 * unconditionally then discards the newer edit — and if the newer save
 * succeeds, the panel goes on showing the older set while storage holds the
 * newer one, with nothing to reconcile them.
 *
 * So a rollback only applies while the refused edit is still what is on screen.
 * Anything typed since has its own save in flight and is the one that decides.
 *
 * It falls back to the last set a save is KNOWN to have stored, rather than to
 * whatever was on screen beforehand: after an earlier refusal, that is itself a
 * value the site never accepted, so restoring it would show the author
 * something no storage anywhere agrees with. `null` means nothing has been
 * stored by this session and the read's own answer is the truth.
 */
/** What a studio should do once a save has answered. */
export interface TokenSaveOutcome {
  /** What to show, or `undefined` to leave the panel exactly as it is. */
  readonly tokens?: SiteTokenSet | null;
  /** What to say: a message, `null` to clear one, `undefined` to leave it. */
  readonly issue?: string | null;
}

/**
 * What a save's answer MEANS, apart from wiring it into any state.
 *
 * Both branches turn on one question — is this answer still about what the
 * author is looking at — and that is why they are decided together rather than
 * beside each other. Saves serialise, their answers need not arrive in order,
 * and an answer for a superseded edit must neither roll the newer one back nor
 * speak about it. Deciding the value and the message under separate rules is
 * how a studio ends up announcing that a set it did save was not saved.
 *
 * `undefined` for either field means LEAVE IT, which is a third answer beside
 * "set this" and "clear this": an obsolete refusal has nothing to say about a
 * panel that has moved on.
 */
export function tokenSaveOutcome(
  saved: boolean,
  issues: Readonly<Record<string, string>>,
  attempted: SiteTokenSet,
  latest: SiteTokenSet | null,
  persisted: SiteTokenSet | null
): TokenSaveOutcome {
  const current = latest === attempted;
  if (saved) {
    // A refusal for an EARLIER edit can arrive after a later one has already
    // cleared the message, so a success has to clear it again — otherwise the
    // studio goes on reporting a set it did save as unsaved.
    return current ? { issue: null } : {};
  }
  if (!current) return {};
  return {
    tokens: tokensAfterRefusal(latest, attempted, persisted),
    issue: Object.values(issues)[0] ?? "That change was not saved.",
  };
}

export function tokensAfterRefusal(
  current: SiteTokenSet | null,
  refused: SiteTokenSet,
  persisted: SiteTokenSet | null
): SiteTokenSet | null {
  return current === refused ? persisted : current;
}

/**
 * A style whose keys are only the DEFINED sections.
 *
 * An `undefined` property and an absent one mean the same thing to a reader,
 * but not to everything downstream: `{ tokens: undefined }` overrides a
 * spread's earlier value and survives `Object.keys`, so "absent means the
 * site defines none" only holds if absence is real. One place builds the
 * object so every producer of a `SiteStyleData` says absence the same way.
 */
export function siteStyleOf(sections: SiteStyleData): SiteStyleData {
  return {
    ...(sections.tokens === undefined ? {} : { tokens: sections.tokens }),
    ...(sections.fonts === undefined ? {} : { fonts: sections.fonts }),
    ...(sections.classes === undefined ? {} : { classes: sections.classes }),
    ...(sections.breakpoints === undefined
      ? {}
      : { breakpoints: sections.breakpoints }),
    ...(sections.locked === undefined || sections.locked.length === 0
      ? {}
      : { locked: sections.locked }),
  };
}

/**
 * Whether a set defines any breakpoint at all, on either axis: the merge's
 * test of whether a stored set overrides the config's. Exported so a write
 * that must leave the stored tier as the merge reads it asks the same one.
 */
export function hasBreakpoints(set: BreakpointSet | undefined): boolean {
  return (
    set !== undefined && (set.viewport.length > 0 || set.container.length > 0)
  );
}

/**
 * What makes two font faces the same face: family, weight, style and the
 * characters it covers. One cut in two scripts is two files, each with its
 * own `unicode-range`, and both must load.
 */
export function faceIdentity(
  face: Pick<FontFaceDef, "family" | "weight" | "style" | "unicodeRange">
): string {
  // Weight and style default at emission (`normal` both), so an absent value
  // and the default spelled out are the same face and must collide here.
  return `${face.family} ${face.weight ?? "normal"} ${face.style ?? "normal"} ${face.unicodeRange ?? ""}`;
}

/**
 * Defaults first, then overrides, each entry keyed by its identity — so an
 * override with a known key replaces the default and a new key appends.
 */
function mergeByKey<T>(
  defaults: readonly T[] | undefined,
  overrides: readonly T[] | undefined,
  keyOf: (entry: T) => string
): readonly T[] | undefined {
  if (defaults === undefined && overrides === undefined) return undefined;
  const byKey = new Map<string, T>();
  // Iterated rather than spread, so a later duplicate WITHIN one tier also
  // wins — the same rule the engine applies to duplicate token names.
  for (const entry of defaults ?? []) byKey.set(keyOf(entry), entry);
  for (const entry of overrides ?? []) byKey.set(keyOf(entry), entry);
  return [...byKey.values()];
}

/**
 * The set's site-wide settings the code and the admin share, each read by
 * {@link siteSetting}: the code's where it locks it, else the stored tier's
 * over the code's.
 */
const SHARED_TOKEN_SETTINGS = [
  "prefix",
  "darkMode",
  "fluidRange",
] as const satisfies readonly SiteSettingKey[];

/** The set's other site-wide settings, each the stored tier's over the code's. */
const SITE_WIDE_SETTINGS = [
  "order",
  "builtInColoursShown",
  // The site's word styles: one list, the site's in place of the code's
  // once it has one, as the colour order is.
  "wordStyles",
] as const satisfies readonly (keyof SiteTokenSet)[];

/** Each site-wide setting the stored tier or the code sets, as the site uses it. */
function siteWideSettings(
  defaults: SiteStyleData | undefined,
  stored: SiteStyleData | undefined
): Pick<
  SiteTokenSet,
  (typeof SITE_WIDE_SETTINGS)[number] | (typeof SHARED_TOKEN_SETTINGS)[number]
> {
  const settings: Partial<SiteTokenSet> = {};
  for (const key of SHARED_TOKEN_SETTINGS) {
    const { value } = siteSetting(key, defaults, stored);
    if (value !== undefined) Object.assign(settings, { [key]: value });
  }
  for (const key of SITE_WIDE_SETTINGS) {
    const value = stored?.tokens?.[key] ?? defaults?.tokens?.[key];
    if (value !== undefined) Object.assign(settings, { [key]: value });
  }
  return settings;
}

/** Token sets merged by token identity; the site-wide settings from the override. */
function mergeTokens(
  codeTier: SiteStyleData | undefined,
  storedTier: SiteStyleData | undefined
): SiteTokenSet | undefined {
  const defaults = codeTier?.tokens;
  const stored = storedTier?.tokens;
  if (defaults === undefined && stored === undefined) return undefined;
  // `tokenIdentity`, not the name, and imported rather than restated. The
  // engine names three things that have to agree by construction — the custom
  // property the emitter writes, the key a tier merge overrides on, and the
  // string a document stores — and this is the second of them. Keyed on the
  // name, a renamed stored token stops matching its config counterpart and the
  // default survives beside the override: not a collision, because the engine's
  // own resolution deduplicates on identity and the stored token wins, but a
  // stale entry in the LIST that every studio and `useSiteStyle` read.
  //
  // Tokens with no id key exactly as they did, because the identity falls back
  // to the name.
  const tokens = mergeByKey<SiteToken>(
    defaults?.tokens,
    stored?.tokens,
    tokenIdentity
  );
  return {
    tokens: tokens === undefined ? [] : [...tokens],
    ...siteWideSettings(codeTier, storedTier),
    ...mergedSiteText(defaults?.siteText, stored?.siteText),
  };
}

/**
 * The site's text across the two tiers: row by row, a stored row in place of
 * the code's. Per row rather than whole, so a site setting its Body keeps the
 * headings its code states; per row rather than per value, so a heading
 * pointed at another type size never keeps the code's line height beside it.
 */
function mergedSiteText(
  defaults: SiteTextMap | undefined,
  stored: SiteTextMap | undefined
): Pick<SiteTokenSet, "siteText"> {
  if (defaults === undefined && stored === undefined) return {};
  return { siteText: { ...defaults, ...stored } };
}

/**
 * The site's breakpoints.
 *
 * Read from the merged style rather than declared here, so the storage has
 * exactly one function every consumer goes through — and the validator, the
 * canvas and the published route move together by construction.
 *
 * A style stating none (no config set, nothing stored) answers the engine's
 * built-in screen sizes through `breakpointsOrBuiltIn`, the same fallback the
 * published renderer takes, so the canvas and the live page draw a site with
 * none at the same sizes. Read-time only: nothing here writes them into the
 * stored record, so a site that later states its own replaces them whole.
 */
export function siteBreakpoints(style?: SiteStyleData): BreakpointSet {
  return breakpointsOrBuiltIn(style?.breakpoints);
}

/**
 * Why a set emptied of every screen size is not saved, or `undefined` for a
 * set holding one.
 *
 * An empty set is not storable as an intention. `resolveSiteStyle` layers the
 * stored record over the host's config and decides "was anything stored" with
 * `hasBreakpoints`, so writing `{ viewport: [], container: [] }` succeeds,
 * reads back as NOTHING STORED, and the sizes the site falls back to return:
 * the config's where the host states some, else the built-in Tablet and
 * Mobile every site has when it states none. Either way the author removes
 * every row, is told it saved, and watches them reappear.
 *
 * Refusing says what happened and where the remaining sizes come from, which
 * is the one thing the author cannot see from this screen. Representing
 * "explicitly none" would take a stored-format change, and that is not a
 * decision this check should make silently.
 *
 * Refused only where storing it would bring sizes back: the host's config
 * states some, or states none at all, so the built-in ones apply. A config
 * stating a set with no authored size (only the built-in `{ id: "base" }`
 * row, or an empty set) is what an empty save returns the site to, so that
 * save goes through. Read from the config tier rather than from the merged
 * value, because the merged one cannot tell a stored set from a defaulted
 * one, and through the SAME base filter the manager uses.
 *
 * Asked by the editor before it saves and by the route before it reads or
 * stores anything, so neither door stores a set the other refuses.
 */
export function emptiedSetRefusal(
  next: BreakpointSet,
  configSiteStyle: SiteStyleData | undefined
): string | undefined {
  const emptied = next.viewport.length === 0 && next.container.length === 0;
  if (!emptied) return undefined;
  // What the site draws with once nothing is stored: the config's set, else
  // the built-in one.
  const after = authoredBreakpoints(siteBreakpoints(configSiteStyle));
  if (after.viewport.length === 0 && after.container.length === 0) {
    return undefined;
  }
  return configSiteStyle?.breakpoints === undefined
    ? "A site with no screen sizes uses the built-in Tablet and Mobile, so removing them all here would bring those back. Keep at least one, or change these instead."
    : "Your site's configuration defines these screen sizes, so removing them all here would restore them. Remove them from the config instead.";
}

/**
 * What a canvas or a published route compiles its site stylesheet from.
 *
 * Sections the merged style does not define are OMITTED rather than
 * defaulted. An invented token set would render a canvas that looks finished
 * and matches no published page, which is worse than one that plainly shows
 * block defaults: a wrong preview is trusted, an unstyled one is questioned.
 * `blockBases` is never part of site style — a block type's default look
 * belongs to the block's definition, not to a site's stored edits.
 *
 * The same style answers the same sheet object. The canvas, the Layout's
 * header and footer around it and the entry page's small preview each keep
 * what they drew while their inputs keep their identity, and the renderer
 * keeps the compiled site sheet the same way; a new sheet object per render
 * made every one of them draw and compile again for a selection or a
 * keystroke. A style is read as a value: a new style is a new object.
 */
export function siteSheet(style?: SiteStyleData): SiteSheetInput {
  if (style === undefined) return NO_STYLE_SHEET;
  const kept = SHEETS.get(style);
  if (kept !== undefined) return kept;
  const sheet = sheetOf(style);
  SHEETS.set(style, sheet);
  return sheet;
}

/** The sheets answered, per style, weakly: a sheet goes with its style. */
const SHEETS = new WeakMap<SiteStyleData, SiteSheetInput>();

/** {@link siteSheet}'s answer, made. */
function sheetOf(style?: SiteStyleData): SiteSheetInput {
  return {
    ...(style?.tokens === undefined ? {} : { tokens: style.tokens }),
    ...(style?.fonts === undefined ? {} : { fonts: style.fonts }),
    ...(style?.classes === undefined ? {} : { classes: style.classes }),
    breakpoints: siteBreakpoints(style),
  };
}

/** The sheet for no style: breakpoints alone, the built-in screen sizes. */
const NO_STYLE_SHEET: SiteSheetInput = sheetOf();

/**
 * The site's CSS variable prefix, and which tier sets it: the one the pages
 * are written under now, the one the site's code sets and the one saved in
 * Settings, with whether the saved one is in use over the code's
 * (`changed`) and whether the code locks it. Read through
 * {@link siteSetting}, so `current` is the prefix the compiler writes under
 * whichever tier wins (the saved one over the code's, unless the code locks
 * it) and whatever the engine refuses.
 */
export function siteCssPrefix(
  defaults: SiteStyleData | undefined,
  stored: SiteStyleData | undefined
): SiteCssPrefixRead {
  const layers = siteSetting("prefix", defaults, stored);
  return {
    current: resolveTokenPrefix(layers.value).prefix,
    ...(layers.code === undefined ? {} : { code: layers.code }),
    ...(layers.stored === undefined ? {} : { stored: layers.stored }),
    ...(layers.changed ? { changed: true } : {}),
    ...(layers.locked ? { locked: true } : {}),
  };
}
