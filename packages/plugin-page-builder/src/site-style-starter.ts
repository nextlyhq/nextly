/**
 * The spacing steps and corner sizes a new site starts with, and the one rule
 * for which sites count as new.
 *
 * ## The values
 *
 * Eight spacing steps (2XS 4px … 3XL 64px) under "Spacing steps" and four
 * radius values (Small, Medium, Large and Round, a pill), written into the
 * site's design record as the site's own variables. They are seeded, not
 * built in: the author renames, changes, reorders and removes them like any
 * variable they made, so no core block reads them.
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
 * or radius values gets no seed, so a coded kit isn't doubled.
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
  codeNameOf,
  tokenCustomProperty,
  tokenIdentity,
  type SiteToken,
  type SiteTokenSet,
} from "@nextlyhq/blocks-engine";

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
 * Whether the host's code already supplies spacing steps or radius values,
 * in which case a new site gets no seed: its coded kit would be doubled.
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

/**
 * The `tokens` field's default for the definition `key`: the starter values
 * while this boot found the site new and the host's code supplies none of
 * their groups, nothing otherwise. A starter value whose CSS variable the
 * host's code already writes is left out, so the host's value is never
 * stored over. Read by core only when it creates the record.
 */
export function firstTokensOf(
  key: object,
  defaults: SiteStyleData | undefined
): () => SiteTokenSet | undefined {
  return () => {
    if (!foundNew(key) || suppliesStarterGroups(defaults?.tokens)) {
      return undefined;
    }
    // By the CSS variable each writes: `space-m` and `space.m` write one.
    const written = (token: SiteToken): string =>
      tokenCustomProperty(tokenIdentity(token), "");
    const supplied = new Set((defaults?.tokens?.tokens ?? []).map(written));
    return {
      tokens: STARTER_DESIGN_VALUES.filter(
        token => !supplied.has(written(token))
      ).map(token => ({ ...token })),
    };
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
      "[page-builder] could not tell whether this is a new site, so its design starts with no starter spacing or radius",
      { error: error instanceof Error ? error.message : String(error) }
    );
  }
  keepFinding(key, isNew);
  if (!isNew) return;
  void storeStarterOnNewSite(key, deps).catch((error: unknown) => {
    deps.warn(
      "[page-builder] the new site's starter spacing and radius could not be stored at start; the design record gets them when it is first created",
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
    "[page-builder] a new site: its design starts with the starter spacing steps and corner sizes"
  );
}
