/**
 * The spacing steps, corner sizes, growing heading sizes and widths a new
 * site starts with, and the one rule for which sites count as new.
 *
 * ## The values
 *
 * Eight spacing steps (2XS 4px … 3XL 64px) under "Spacing steps" and four
 * radius values (Small, Medium, Large and Round, a pill), written into the
 * site's design record as the site's own variables. They are seeded, not
 * built in: the author renames, changes, reorders and removes them like any
 * variable they made, so no core block reads them.
 *
 * Beside them, the first three heading sizes grow with the screen: H1 from
 * 32 to 48px, H2 from 28 to 36px and H3 from 24 to 28px across the site's
 * fluid range, each the site's own value of the built-in `font-size.h1` to
 * `h3`, as an author would make it with "Fluid". The built-in sizes stay
 * fixed, since every existing site that never set its own reads them; H4 to
 * H6 and Small are left on them.
 *
 * And two widths: Content width, the site's own value of the built-in
 * `content.width` at the built-in's width, and Reading width, 720px, the
 * first width a site names beside it.
 *
 * The headings and the widths are lists of their own: the Design panel's
 * "Add the starter spacing and radius" and the import's offer to remove the
 * starter values read only the spacing and radius.
 *
 * ## Which sites are new
 *
 * Asked once per boot, in the plugin's `onReady`, before the boot finishes:
 * a database holding no account and no page is a new site. Asked then
 * because a site's first account is made long before anyone opens Design,
 * and a seed script that makes it boots in its own process first; by the
 * time the record is first read, every site has an account.
 *
 * While this boot found the site new, the design record's FIRST creation
 * carries the values: the `tokens` field's default, so core writes them with
 * the row, whichever read or write creates it. One creating read after the
 * boot stores the record, so the values are kept even when nothing opens
 * Design before the process ends. A record that exists is never touched, and
 * a site with an account is never seeded, so nothing is written to an
 * existing site on upgrade. A host whose code already supplies spacing steps
 * or radius values gets no spacing or radius seed, one whose code supplies
 * type sizes gets no heading seed, and one whose code supplies a width gets
 * no width seed, so a coded kit isn't doubled.
 *
 * Not the starter header's rule (`default-layout/ensure-default`), which
 * asks whether the starter layout was ever seeded: a site upgraded from a
 * release before that seed existed counts as new there and is an existing
 * site here.
 *
 * Node-safe: no React. The admin's Design panel reads the same values for
 * its one-click "Add the starter spacing and radius".
 *
 * @module @nextlyhq/plugin-page-builder/site-style-starter
 */
import {
  DEFAULT_FLUID_RANGE,
  codeNameOf,
  defaultSiteTokens,
  fluidValue,
  tokenCustomProperty,
  tokenIdentity,
  type FluidRangeWidths,
  type SiteToken,
  type SiteTokenSet,
} from "@nextlyhq/blocks-engine";

import { siteFluidRange } from "./site-fluid-range";
import type { SiteStyleData } from "./site-style";

/** The display group the spacing steps are listed under. */
const SPACING_STEPS = "Spacing steps";

/** A radius large enough to round any block into a pill. */
const PILL_RADIUS = "9999px";

/** The steps, smallest first, each a length in px. */
const STEPS: readonly (readonly [label: string, px: number])[] = [
  ["2XS", 4],
  ["XS", 8],
  ["S", 12],
  ["M", 16],
  ["L", 24],
  ["XL", 32],
  ["2XL", 48],
  ["3XL", 64],
];

/** The corner sizes, smallest first. */
const CORNERS: readonly (readonly [label: string, value: string])[] = [
  ["Small", "4px"],
  ["Medium", "8px"],
  ["Large", "16px"],
  ["Round", PILL_RADIUS],
];

/**
 * The twelve starter values, as stored: each named from its label by the
 * engine's one code-name rule (`2XS` is `space.2xs`), so a value added by
 * hand under the same name gets the same code name.
 */
export const STARTER_DESIGN_VALUES: readonly SiteToken[] = [
  ...STEPS.map(
    ([label, px]): SiteToken => ({
      name: `space.${codeNameOf(label)}`,
      label,
      kind: "dimension",
      values: { light: `${String(px)}px` },
      group: SPACING_STEPS,
    })
  ),
  ...CORNERS.map(
    ([label, value]): SiteToken => ({
      name: `radius.${codeNameOf(label)}`,
      label,
      kind: "dimension",
      values: { light: value },
    })
  ),
];

/**
 * The heading sizes that grow with the screen, in px: on the smallest screen
 * of the fluid range, then on its largest.
 */
const GROWING_HEADINGS: readonly (readonly [
  level: string,
  small: number,
  large: number,
])[] = [
  ["h1", 32, 48],
  ["h2", 28, 36],
  ["h3", 24, 28],
];

/**
 * A new site's own H1 to H3 sizes, as stored: the built-in variable's name,
 * so each takes the built-in's place, with the two sizes kept beside the
 * value they give, as "Fluid" keeps them, grown across `range`, the fluid
 * range the site uses. Not in {@link STARTER_DESIGN_VALUES}, which an
 * existing site can add by hand: no path but a new site's first record
 * writes these.
 */
function headingSizesAcross(range: FluidRangeWidths): SiteToken[] {
  return GROWING_HEADINGS.map(
    ([level, small, large]): SiteToken => ({
      name: `font-size.${level}`,
      kind: "dimension",
      values: { light: fluidValue({ small, large }, range) },
      fluid: { small, large },
    })
  );
}

/** The heading sizes a new site starts with, over the default fluid range. */
export const STARTER_HEADING_SIZES: readonly SiteToken[] =
  headingSizesAcross(DEFAULT_FLUID_RANGE);

/** The built-in content width's code name, and what every width's starts with. */
const CONTENT_WIDTH = "content.width";
const WIDTH_PREFIX = "content.";

/**
 * The widths a new site starts with, as stored: Content width first, under
 * the built-in variable's name so it takes the built-in's place, at the width
 * the built-in has, then Reading width. Not in {@link STARTER_DESIGN_VALUES},
 * which an existing site can add by hand: no path but a new site's first
 * record writes these.
 */
export const STARTER_WIDTHS: readonly SiteToken[] = [
  ...defaultSiteTokens()
    .filter(token => token.name === CONTENT_WIDTH)
    .map(
      ({ name, kind, values }): SiteToken => ({
        name,
        kind,
        values: { ...values },
        purpose: "width",
      })
    ),
  {
    name: `${WIDTH_PREFIX}${codeNameOf("Reading width")}`,
    label: "Reading width",
    kind: "dimension",
    values: { light: "720px" },
    purpose: "width",
  },
];

/**
 * Whether the host's code already supplies a width, in which case a new site
 * gets no widths: its coded kit would be doubled. A length that says it is for
 * width is one, whatever its name; one that says nothing goes by its name.
 *
 * The editor's `isWidth` asks the same of each value, and the builder doesn't
 * export it: `site-widths-parity.test.ts` holds the two together.
 */
export function suppliesWidths(supplied: SiteTokenSet | undefined): boolean {
  return (supplied?.tokens ?? []).some(
    ({ kind, name, purpose }) =>
      kind === "dimension" &&
      (purpose === undefined
        ? name.startsWith(WIDTH_PREFIX)
        : purpose === "width")
  );
}

/**
 * Whether the host's code already supplies type sizes, in which case a new
 * site gets no heading sizes: the host's would be stored over.
 */
export function suppliesTypeSizes(supplied: SiteTokenSet | undefined): boolean {
  return (supplied?.tokens ?? []).some(token =>
    token.name.startsWith("font-size.")
  );
}

/**
 * Whether the host's code already supplies spacing steps or radius values,
 * in which case a new site gets no spacing or radius seed: its coded kit
 * would be doubled.
 */
export function suppliesStarterGroups(
  supplied: SiteTokenSet | undefined
): boolean {
  return (supplied?.tokens ?? []).some(
    token =>
      token.group === SPACING_STEPS ||
      (token.kind === "dimension" && token.name.startsWith("radius."))
  );
}

/** What the boot reads to tell a new site: does the database hold any of these. */
export interface NewSiteFacts {
  readonly accounts: boolean;
  readonly pages: boolean;
}

/** The one rule: a database with no account and no page is a new site. */
export function isNewSite(facts: NewSiteFacts): boolean {
  return !facts.accounts && !facts.pages;
}

/**
 * Where this boot's finding is kept: a property of the definition's key
 * object itself, under a key from the runtime's shared symbol registry.
 *
 * Not a map held by this module. A host's bundler can load this package more
 * than once, and the copy whose `onReady` judges the site is then not always
 * the copy core asks for the field's default. A map would be each copy's
 * own, so the default would find no finding and seed nothing. A property
 * travels with the key to every copy, and `Symbol.for` gives every copy the
 * same key.
 *
 * Not enumerable, so the key's own shape is all a spread, `Object.keys` or
 * JSON sees. Writable, since every boot judges again.
 */
const FOUND_KEY: unique symbol = Symbol.for(
  "@nextlyhq/plugin-page-builder/site-style-starter/new-site"
);

/** The definition `key` with this boot's finding kept on it. */
type JudgedKey = object & { [FOUND_KEY]?: boolean };

/** Keep `isNew` on `key`, in whichever copy of the module judged it. */
function keepFinding(key: JudgedKey, isNew: boolean): void {
  Object.defineProperty(key, FOUND_KEY, {
    value: isNew,
    enumerable: false,
    writable: true,
    configurable: true,
  });
}

/** Whether the last boot found the site new: the one reader of `FOUND_KEY`. */
function foundNew(key: JudgedKey): boolean {
  return key[FOUND_KEY] === true;
}

/** The starter values of each kind the host's code supplies none of. */
function starterValuesBeside(
  supplied: SiteTokenSet | undefined,
  range: FluidRangeWidths
): SiteToken[] {
  return [
    ...(suppliesStarterGroups(supplied) ? [] : STARTER_DESIGN_VALUES),
    ...(suppliesTypeSizes(supplied) ? [] : headingSizesAcross(range)),
    ...(suppliesWidths(supplied) ? [] : STARTER_WIDTHS),
  ];
}

/**
 * The `tokens` field's default for the definition `key`: while this boot
 * found the site new, the spacing and radius values unless the host's code
 * supplies one of their groups, the growing heading sizes unless it supplies
 * type sizes, and the widths unless it supplies a width; nothing otherwise. A
 * starter value whose CSS variable the host's code already writes is left
 * out, so the host's value is never stored over. Read by core only when it
 * creates the record.
 */
export function firstTokensOf(
  key: object,
  defaults: SiteStyleData | undefined
): () => SiteTokenSet | undefined {
  return () => {
    if (!foundNew(key)) return undefined;
    const supplied = defaults?.tokens;
    // The range the site uses, as the editor and the Single's write read
    // it: the code's where it sets a valid one, else the default. The
    // record has no range of its own yet, being created now.
    const range = siteFluidRange(undefined, supplied) ?? DEFAULT_FLUID_RANGE;
    const starter = starterValuesBeside(supplied, range);
    if (starter.length === 0) return undefined;
    // By the CSS variable each writes: `space-m` and `space.m` write one.
    const written = (token: SiteToken): string =>
      tokenCustomProperty(tokenIdentity(token), "");
    const coded = new Set((supplied?.tokens ?? []).map(written));
    const tokens = starter
      .filter(token => !coded.has(written(token)))
      .map(token => ({ ...token }));
    // A stored size made with Fluid is stored with the range it was made
    // across, as every save of the record keeps it, so a later merge that
    // makes the fluid sizes again from the record alone gives the same.
    return tokens.some(token => token.fluid !== undefined)
      ? { tokens, fluidRange: range }
      : { tokens };
  };
}

/** The design record as the boot step reads it. */
export interface StarterRecordRead {
  /** The stored variables, or null where none were ever stored. */
  readonly tokens: unknown;
  /** The version the read gave, which the write is made from. */
  readonly rev: string | undefined;
}

/** What the boot step reads and writes through. */
export interface StarterBootDeps {
  /** Whether the database holds an account, and a page. */
  readonly facts: () => Promise<NewSiteFacts>;
  /**
   * The design record, read through the booted instance by a read that
   * creates it where there is none (with the starter values, by the field
   * default).
   */
  readonly readRecord: () => Promise<StarterRecordRead>;
  /** Store `tokens` over the version `rev`, refused if it has moved on. */
  readonly writeTokens: (
    tokens: SiteTokenSet,
    rev: string | undefined
  ) => Promise<void>;
  /** The host's code tier, whose groups and code names the seed leaves be. */
  readonly defaults: SiteStyleData | undefined;
  readonly info: (message: string) => void;
  readonly warn: (message: string, meta?: Record<string, unknown>) => void;
}

/**
 * The boot step for the definition `key`: judge the site, awaited inside
 * `onReady` so nothing a seed script or a request writes after the boot
 * changes the answer. Asked again on every boot, a reload under HMR
 * included, so a site that has gained an account is never new again.
 *
 * On a new site the record is then made sure of after the boot, not
 * awaited: the Direct API waits for the boot this runs in. A failure is
 * logged, never thrown, since a throw from `onReady` fails the boot; a site
 * that could not be judged is treated as an existing one and gets no seed.
 */
export async function judgeStarterAtStart(
  key: object,
  deps: StarterBootDeps
): Promise<void> {
  let isNew = false;
  try {
    isNew = isNewSite(await deps.facts());
  } catch (error) {
    deps.warn(
      "[page-builder] could not tell whether this is a new site, so its design starts with no starter spacing, radius, heading sizes or widths",
      { error: error instanceof Error ? error.message : String(error) }
    );
  }
  keepFinding(key, isNew);
  if (!isNew) return;
  void storeStarterOnNewSite(key, deps).catch((error: unknown) => {
    deps.warn(
      "[page-builder] the new site's starter spacing, radius, heading sizes and widths could not be stored at start; the design record gets them when it is first created",
      { error: error instanceof Error ? error.message : String(error) }
    );
  });
}

/**
 * The new site's record, with the starter values. Created with them where
 * there is none. A record the database already holds was created this
 * moment, by a read during the same start of a site with no account: where
 * it holds no variables (none were ever stored, which only an account could
 * have done), they are written over its version, so a write made meanwhile
 * refuses this one rather than being lost.
 */
export async function storeStarterOnNewSite(
  key: object,
  deps: Pick<
    StarterBootDeps,
    "readRecord" | "writeTokens" | "defaults" | "info"
  >
): Promise<void> {
  const record = await deps.readRecord();
  if (record.tokens !== null && record.tokens !== undefined) return;
  const tokens = firstTokensOf(key, deps.defaults)();
  if (tokens === undefined) return;
  await deps.writeTokens(tokens, record.rev);
  deps.info(
    "[page-builder] a new site: its design starts with the starter spacing steps, corner sizes, growing heading sizes and widths"
  );
}
