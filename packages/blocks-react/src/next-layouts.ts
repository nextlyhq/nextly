/**
 * Which regions a routed page is drawn inside, and what its cache entry has to
 * carry because it asked.
 *
 * A page chooses its header and its footer separately: each the site's
 * default, a component it names, or none. While it still names a Layout (or
 * switches its header and footer off), a part it has not chosen itself is
 * drawn as the Layout draws it. The RULE that turns those into one answer per
 * part is the engine's `resolvePageParts`, shared with the plugin and the
 * editor; this module only reads what the rule asks about, in the order the
 * rule needs it, so a page reads no more than its own answer depends on.
 *
 * Reachable only from `next.ts`, because the reads here are tagged through
 * `nextly/runtime`: the package root stays usable with no CMS behind it.
 *
 * @module next-layouts
 */
import {
  layoutRelationId,
  PAGE_PARTS,
  pagePartChoices,
  partComponentIds,
  regionsOf,
  resolvePageParts,
  sitePartDefaults,
  type LayoutRegion,
  type PagePart,
  type PartChoice,
  type PartDefault,
  type PartResolution,
  type PublishedSet,
  type SetParts,
  type StoredPageParts,
  type StoredSiteParts,
} from "@nextlyhq/blocks-engine";
import { unstable_rethrow } from "next/navigation";
import {
  cachedFind,
  failRenderWhenUnavailable,
  nextlySingleTags,
  releaseBoundedRevalidate,
} from "nextly/runtime";
import type { ContentEntry } from "nextly/runtime";

import type { QueryBudget } from "./context";

/**
 * Where a route finds the site's Layouts, for a route drawing each page inside
 * its Layout.
 *
 * A PROVIDER, for the reason `siteStyles` takes one: the site's default lives
 * in storage and changes without a deploy, so it is read per render, and a
 * read through the Direct API contributes no cache tag of its own. `singles`
 * names what `readDefault` reads, so a write to it reaches the pages that
 * depend on the default. The page-builder plugin supplies one, so this package
 * never imports the plugin to learn where the default is kept.
 *
 * @experimental New public surface: its names and shape may change before it
 * is marked stable.
 */
export interface BlocksLayoutsProvider {
  /** The site's default Layout id, or null. Called per render. */
  readDefault: () => Promise<string | null>;
  /**
   * The site's default header and default footer, each a component or None;
   * a part with neither has not been chosen, and is read from the default
   * Layout. Called per render, beside `readDefault`, and reading only the
   * `singles` named below. Absent, no part has been chosen on its own and
   * every page draws its Layout's parts.
   */
  readPartDefaults?: () => Promise<StoredSiteParts>;
  /**
   * The Singles `readDefault` reads, so a write to them revalidates the pages
   * that depend on the default. An empty array states that it reads none.
   */
  singles: readonly string[];
  /** The Layouts collection. Defaults to {@link DEFAULT_LAYOUTS_COLLECTION}. */
  collection?: string;
  /** The page's field names, each defaulted as named below. */
  pageFields?: {
    /** The relationship to the page's Layout. Defaults to `layout`. */
    layout?: string;
    /** The switch for no header or footer. Defaults to `noHeaderFooter`. */
    noHeaderFooter?: string;
    /**
     * The component the page names for its header. Unset, the route reads no
     * header choice off the page: a collection that never had the field
     * (a post with a `header` image) keeps drawing what it drew.
     */
    header?: string;
    /** The page's None for its header. Unset, no None is read. */
    noHeader?: string;
    /** The component the page names for its footer. Unset, none is read. */
    footer?: string;
    /** The page's None for its footer. Unset, no None is read. */
    noFooter?: string;
  };
}

/** What Layouts are stored under when a route names nothing. */
export const DEFAULT_LAYOUTS_COLLECTION = "layouts";

/**
 * The longest a cached read may live, in seconds, when it answers that a page
 * has no usable default Layout.
 *
 * A tag is not enough on its own here. The plugin repairs a lost default from
 * its job runner, which usually runs outside a request, and a tag revalidation
 * issued there can be held rather than applied; a page cached as "no regions"
 * would then wait for some unrelated write. Bounding the reads that gave that
 * answer means the page asks again within this long and picks up the repaired
 * default. Short, because the state it bounds is a fault being repaired, and
 * only pages in that state pay for it: a page with a usable Layout keeps the
 * ordinary lifetime.
 */
// 60 s: the repair's tag revalidation can be held when it runs outside a
// request, so this bound, not the tag, is what guarantees the refresh.
const NO_DEFAULT_REVALIDATE_SECONDS = 60;

/**
 * The lifetime a cached read takes under both bounds: the next scheduled
 * release, as every read on the route already has, and a cap of its own. The
 * smaller wins; `false` (no release scheduled) leaves the cap alone.
 */
export function cappedLifetime(release: number | false, cap: number): number {
  return release === false ? cap : Math.min(release, cap);
}

/**
 * The provider, checked once when the route is built.
 *
 * A bare function is refused rather than read as a provider for the reason
 * `siteStyles` refuses one: a JavaScript caller passing `readDefault` alone
 * would leave its singles untagged, and every page depending on the default
 * would keep its old regions for good. A wrong shape fails at boot, which is
 * the one outcome nobody can mistake for working.
 */
export function checkedLayoutsProvider(
  value: unknown
): BlocksLayoutsProvider | undefined {
  if (value === undefined) return undefined;
  if (
    typeof value !== "object" ||
    value === null ||
    typeof (value as { readDefault?: unknown }).readDefault !== "function" ||
    !Array.isArray((value as { singles?: unknown }).singles)
  ) {
    throw new TypeError(
      "layouts must be { readDefault, singles }: a provider that does not name the singles its read depends on leaves cached pages on their old regions."
    );
  }
  return value as BlocksLayoutsProvider;
}

/**
 * The providers handed to a Single's route, each a copy made for that route
 * by {@link defaultOnlyProvider}. Kept by identity, so nothing about them is
 * public and no entry's field can claim the same treatment.
 */
const DEFAULT_ONLY = new WeakSet<BlocksLayoutsProvider>();

/**
 * `provider`, checked, as a Single's route takes it: every entry it draws
 * follows the site's default.
 *
 * A Single has no Layout picker and no switch of its own, so it never reads
 * one off the document: a Single whose fields happen to share the page
 * fields' names must not choose another set, or none, by accident. The copy
 * reads the default through the same provider, so its reads and tags are the
 * ones every page that follows the default makes.
 */
export function defaultOnlyProvider(
  value: unknown
): BlocksLayoutsProvider | undefined {
  const provider = checkedLayoutsProvider(value);
  if (provider === undefined) return undefined;
  // Each member named rather than spread: a spread copies own properties
  // only, so a provider whose read is a method of its class would lose it,
  // and the read is called on the provider itself, which its own state may
  // need. `pageFields` is left out, since a Single reads no choice.
  const readPartDefaults = provider.readPartDefaults;
  const copy: BlocksLayoutsProvider = {
    readDefault: () => provider.readDefault(),
    ...(readPartDefaults === undefined
      ? {}
      : { readPartDefaults: () => readPartDefaults.call(provider) }),
    singles: provider.singles,
    ...(provider.collection === undefined
      ? {}
      : { collection: provider.collection }),
  };
  DEFAULT_ONLY.add(copy);
  return copy;
}

/** What an entry says about its Layout, read through the configured names. */
function pageChoice(
  entry: ContentEntry,
  provider: BlocksLayoutsProvider
): { layout: string | null; noHeaderFooter: boolean } {
  if (DEFAULT_ONLY.has(provider))
    return { layout: null, noHeaderFooter: false };
  const fields = provider.pageFields ?? {};
  return {
    layout: layoutRelationId(entry[fields.layout ?? "layout"]),
    noHeaderFooter: entry[fields.noHeaderFooter ?? "noHeaderFooter"] === true,
  };
}

/** What an entry chose for each part, read through the configured names. */
function pageParts(
  entry: ContentEntry,
  provider: BlocksLayoutsProvider
): StoredPageParts {
  // A Single chooses nothing: it follows the site, part by part.
  if (DEFAULT_ONLY.has(provider)) return {};
  const fields = provider.pageFields ?? {};
  // Read only the fields the provider names: these names are common words, and
  // a collection that means something else by them (a `header` image, a
  // `noFooter` checkbox of its own) must keep drawing what it drew.
  const named = (name: string | undefined): unknown =>
    name === undefined ? undefined : entry[name];
  return {
    header: layoutRelationId(named(fields.header)),
    noHeader: named(fields.noHeader) === true,
    footer: layoutRelationId(named(fields.footer)),
    noFooter: named(fields.noFooter) === true,
  };
}

/** Whether a page or the site chose `part` itself, so no Layout is read for it. */
function chose(choice: PartChoice | PartDefault): boolean {
  return choice !== null && choice.kind !== "default";
}

/** No site default for either part: what the rule is asked before any is read. */
const NO_DEFAULTS: Readonly<Record<PagePart, PartDefault>> = {
  header: null,
  footer: null,
};

/** Whether any part still waits on a site default it could not find. */
function wantsDefault(
  parts: Readonly<Record<PagePart, PartResolution>>
): boolean {
  return PAGE_PARTS.some(
    part => parts[part].kind === "none" && parts[part].reason === "no-default"
  );
}

/** The regions an answer draws, header first. */
function regionsFrom(
  parts: Readonly<Record<PagePart, PartResolution>>
): readonly LayoutRegion[] {
  return PAGE_PARTS.flatMap(part => {
    const answer = parts[part];
    return answer.kind === "component"
      ? [{ area: part, componentId: answer.id }]
      : [];
  });
}

/**
 * Reads Layout rows by id at the route's posture, tagged per requested id.
 *
 * `maxLifetime` caps how long a cached read may live, in seconds, on top of
 * the release bound every read takes; see {@link NO_DEFAULT_REVALIDATE_SECONDS}.
 */
export type LayoutRowReader = (
  ids: readonly string[],
  options?: { maxLifetime?: number }
) => Promise<readonly Record<string, unknown>[]>;

/** What {@link regionsFor} reads through. */
export interface RegionsForArgs {
  readonly provider: BlocksLayoutsProvider;
  readonly entry: ContentEntry;
  readonly readRows: LayoutRowReader;
  /**
   * Reads components by id at the route's posture, tagged per id, as
   * `readRows` reads Layouts: a component it returns is there to draw.
   */
  readonly readComponents: LayoutRowReader;
  readonly budget: QueryBudget;
  readonly cacheScope: string | undefined;
  /**
   * What the drawing chose for each part, in place of what `entry` says:
   * the site frame's `header` and `footer`, around a page that is not an
   * entry. Given, the entry's own Layout and switches are not read either.
   * Absent, the entry's choice is read through the provider's names.
   */
  readonly parts?: StoredPageParts;
}

/**
 * The regions `entry` is drawn inside: its header and its footer, each by the
 * engine's per-part rule.
 *
 * Reads in the order the rule needs answers, and no further:
 *
 * - a page that chose None for both parts, or switched its header and footer
 *   off, reads nothing at all;
 * - a page naming a Layout reads that Layout for the parts it has not chosen
 *   itself, and a page naming a component for a part reads whether that
 *   component is there to draw; when that answers both parts its cache entry
 *   carries those tags and nothing about the default;
 * - only a page with a part that depends on the default (it follows the
 *   site, or names something not there to draw) reads the default, which is
 *   what puts the settings Single's tag, and the tags of what the default
 *   names, on it and on no other page.
 *
 * The rule is asked at every step rather than restated here, so "does this
 * page need the default" is answered by the same function that decides which
 * header and footer it gets.
 *
 * Never writes. A site whose default is missing or not published draws the
 * parts that follow it with nothing and says so; repairing the default is the
 * plugin's scheduled job, and its write to the Single revalidates these pages.
 */
export async function regionsFor(
  args: RegionsForArgs
): Promise<readonly LayoutRegion[]> {
  const { provider, entry, readRows, readComponents } = args;
  // The frame's own choice stands in for the entry's, Layout and switch
  // included: a page drawn in code names no Layout of its own.
  const legacy =
    args.parts === undefined
      ? pageChoice(entry, provider)
      : { layout: null, noHeaderFooter: false };
  const chosenParts = (): StoredPageParts =>
    args.parts ?? pageParts(entry, provider);
  const rows = new Map<string, Record<string, unknown>>();
  const asked = new Set<string>();
  const fetchRow = async (
    id: string,
    options?: { maxLifetime?: number }
  ): Promise<void> => {
    // A bounded read's answer replaces the ordinary one: a row it no longer
    // finds must not survive from an earlier, possibly stale, read.
    if (options !== undefined) rows.delete(id);
    for (const row of await readRows([id], options)) {
      // Filed under the id ASKED for, never under one read off the row: an
      // `afterRead` hook may rewrite the returned id, and a row filed under
      // another key would let one Layout stand in for a different one.
      if (layoutRelationId(row) === id) rows.set(id, row);
    }
  };
  const read = async (id: string | null | undefined): Promise<void> => {
    if (id === null || id === undefined || asked.has(id)) return;
    asked.add(id);
    await fetchRow(id);
  };
  const published = new Set<string>();
  const askedComponents = new Set<string>();
  const readPublished = async (
    ids: readonly string[],
    options?: { maxLifetime?: number }
  ): Promise<void> => {
    // A bounded read asks again, under its own cache entry, for the reason
    // the default's bounded read does.
    const fresh =
      options === undefined ? ids.filter(id => !askedComponents.has(id)) : ids;
    if (fresh.length === 0) return;
    for (const id of fresh) askedComponents.add(id);
    // As for a Layout: what a bounded read no longer finds is not published.
    if (options !== undefined) for (const id of fresh) published.delete(id);
    for (const row of await readComponents(fresh, options)) {
      const id = layoutRelationId(row);
      if (id !== null && fresh.includes(id)) published.add(id);
    }
  };
  const publishedSet = (id: string | null): PublishedSet | null => {
    const row = id === null ? undefined : rows.get(id);
    return id === null || row === undefined
      ? null
      : { id, regions: regionsOf(row) };
  };
  const resolve = (defaults: Readonly<Record<PagePart, PartDefault>>) =>
    resolvePageParts(choices(), {
      defaults,
      isPublished: id => published.has(id),
    });

  // The page's own choice, part by part. Its Layout is read only for a part
  // it has not chosen itself, and only while its switch is off.
  const own = pagePartChoices(chosenParts(), null);
  if (!legacy.noHeaderFooter && PAGE_PARTS.some(part => !chose(own[part]))) {
    await read(legacy.layout);
  }
  // Built from the Layout rows as they stand when asked, never kept: a
  // bounded re-read of the page's own Layout, as the site's default, replaces
  // the row, and a part the page leaves to it follows that answer.
  const choices = (): Record<PagePart, PartChoice> => {
    const set: SetParts | null = legacy.noHeaderFooter
      ? { switchedOff: true }
      : (() => {
          const named = publishedSet(legacy.layout);
          return named === null ? null : { set: named };
        })();
    return pagePartChoices(chosenParts(), set);
  };
  await readPublished(partComponentIds(choices(), NO_DEFAULTS));
  const alone = resolve(NO_DEFAULTS);
  if (!wantsDefault(alone)) return regionsFrom(alone);

  const withDefault = async (
    site: SiteDefaults | null,
    options?: { maxLifetime?: number }
  ): Promise<Record<PagePart, PartResolution>> => {
    const stored = site?.parts ?? {};
    const layout = site?.layout ?? null;
    // The site's own choices first, with no Layout: whether the components
    // they and the page name are there decides which parts still wait on the
    // default Layout. A Layout's parts are never asked about, so reading it
    // afterwards adds nothing to this read.
    const own = sitePartDefaults(stored, null);
    await readPublished(partComponentIds(choices(), own), options);
    const before = resolve(own);
    // The default Layout is read only for a part the site left to it whose
    // answer depends on it: one that still has no answer, or one drawn from
    // the page's own Layout when that is the default too, so a bounded re-read
    // of the default reaches that part as well. A page drawing its own
    // published header does not spend a read on the Layout's header. On the
    // ordinary pass the page's own Layout was already read, and is not read
    // twice.
    const waiting = PAGE_PARTS.some(part => {
      if (own[part] !== null) return false;
      const answer = before[part];
      return answer.kind === "none"
        ? answer.reason === "no-default"
        : layout !== null && answer.set === layout;
    });
    if (layout === null || !waiting) return before;
    if (options === undefined) await read(layout);
    else await fetchRow(layout, options);
    return resolve(sitePartDefaults(stored, publishedSet(layout)));
  };

  const answer = await withDefault(await readDefaults(args));
  if (!wantsDefault(answer)) return regionsFrom(answer);

  // "No usable default" is asked again, through reads that may live no longer
  // than NO_DEFAULT_REVALIDATE_SECONDS, and THEIR answer is the one drawn. The
  // reads above cannot carry that bound: whether they answer "no default" is
  // only known once they have run. Kept apart under their own cache keys, so
  // the bound applies to exactly the pages in this state, and the page's own
  // entry, which lives no longer than its shortest read, follows.
  const repaired = await readDefaults(args, NO_DEFAULT_REVALIDATE_SECONDS);
  const bounded = await withDefault(repaired, {
    maxLifetime: NO_DEFAULT_REVALIDATE_SECONDS,
  });
  if (wantsDefault(bounded)) reportNoDefault(repaired, bounded);
  return regionsFrom(bounded);
}

/** What the site names as its defaults: its Layout, and each part's own. */
interface SiteDefaults {
  readonly layout: string | null;
  readonly parts: StoredSiteParts;
}

/**
 * The site's defaults, its default Layout and its default header and footer,
 * through one read tagged with the provider's singles.
 *
 * Cached so that the read can carry tags at all: a Direct API read inside the
 * provider contributes none, and the tag has to reach the PAGE's cache entry
 * for the default's change to reach the page. Read only for a page that
 * depends on the default, which is what keeps those tags off every other page.
 *
 * Where Nextly is unavailable, in production, either read fails the render
 * (`failRenderWhenUnavailable`), so Next.js keeps the page's last good one: a
 * page kept without its header because the database was away for a moment
 * would be served that way to everyone. Any other failure of the provider
 * costs the regions, never the page, and how it is cached depends on which
 * read met it:
 *
 * - The ordinary read lets the error out of its cached function, so it is
 *   never stored, let alone under the ordinary lifetime. Read as no default,
 *   it sends `regionsFor` to the bounded read below.
 * - The bounded read (`maxLifetime`, NO_DEFAULT_REVALIDATE_SECONDS) catches it
 *   INSIDE its cached function and answers null. That answer is a successful
 *   cache entry living at most that long and carrying the provider's Single
 *   tags, so the page built on it is rebuilt within the bound once the
 *   provider recovers, or at once by a write to the settings. A failure
 *   caught outside every cached read would leave the page cached headerless
 *   with nothing to invalidate it.
 *
 * Reported once per read that meets it: by the bounded read, which every
 * failing ordinary read is followed by.
 */
async function readDefaults(
  args: RegionsForArgs,
  maxLifetime?: number
): Promise<SiteDefaults | null> {
  const { provider, budget, cacheScope } = args;
  // A read is a read, charged like every other one this render makes: both of
  // the provider's answers come from the same settings, so they are one.
  if (!budget.take()) return null;
  const bounded = maxLifetime !== undefined;
  const read = async (): Promise<SiteDefaults | null> => {
    try {
      const [layout, parts] = await Promise.all([
        provider.readDefault(),
        provider.readPartDefaults?.() ?? {},
      ]);
      return { layout: layoutRelationId(layout), parts: siteParts(parts) };
    } catch (error) {
      // Next.js's own control flow (a dynamic bail-out, an aborted
      // prerender, a redirect, a not-found) is no failure to read the
      // default: caught as one, a bail-out would be kept as a page with no
      // header or footer.
      unstable_rethrow(error);
      if (!bounded) throw error;
      // Thrown, so the cached function stores no answer for it.
      failRenderWhenUnavailable(error);
      reportUnreadableDefault(error);
      return null;
    }
  };
  try {
    const release = await releaseBoundedRevalidate(undefined);
    const revalidate = bounded ? cappedLifetime(release, maxLifetime) : release;
    return await cachedFind(read, {
      tags: provider.singles.flatMap(slug => nextlySingleTags(slug)),
      keyParts: [
        // A bounded read is its own entry, so the cap applies to it alone and
        // an ordinary read of the same default keeps its lifetime.
        // Named for what it holds, the Layout and each part's default
        // together, so no entry stored as the Layout id alone is read as one.
        bounded
          ? `nextly-site-defaults:${String(maxLifetime)}`
          : "nextly-site-defaults",
        // The tenant discriminator, as every other cached read on this route
        // keys it, so two deployments never serve each other's default.
        cacheScope ?? "",
        ...provider.singles,
      ],
      revalidate,
    });
  } catch (error) {
    // Next.js's own control flow goes on to Next.js, as above.
    unstable_rethrow(error);
    failRenderWhenUnavailable(error);
    // What reaches here is never stored. The ordinary read's provider failure
    // is reported by the bounded read that follows it; anything else (the
    // cache itself failing) is reported now.
    if (bounded) reportUnreadableDefault(error);
    return null;
  }
}

/** Say that the provider could not answer, and what that costs the page. */
function reportUnreadableDefault(error: unknown): void {
  console.warn(
    `[nextly] The site's default Layout could not be read, so this page is drawn with no header or footer: ${error instanceof Error ? error.message : String(error)}`
  );
}

/**
 * The provider's answer about each part's default, checked: a provider is
 * outside code, so only an id or `true` is taken from it.
 */
function siteParts(value: unknown): StoredSiteParts {
  if (typeof value !== "object" || value === null) return {};
  const raw = value as Record<string, unknown>;
  return {
    defaultHeader: layoutRelationId(raw.defaultHeader),
    noDefaultHeader: raw.noDefaultHeader === true,
    defaultFooter: layoutRelationId(raw.defaultFooter),
    noDefaultFooter: raw.noDefaultFooter === true,
  };
}

/**
 * Say why a page that depends on the default is drawn without a part.
 *
 * Logged rather than thrown: the page itself is fine, and failing it over its
 * header would turn one missing setting into every page on the site erroring.
 * A site that chose no part on its own is told about its default Layout, as
 * before; one that chose a part is told which part.
 */
function reportNoDefault(
  site: SiteDefaults | null,
  answer: Readonly<Record<PagePart, PartResolution>>
): void {
  const stored = site?.parts ?? {};
  const own = sitePartDefaults(stored, null);
  if (PAGE_PARTS.every(part => !chose(own[part]))) {
    const defaultLayout = site?.layout ?? null;
    console.warn(
      defaultLayout === null
        ? "[nextly] The site has no default Layout, so pages that use the default are drawn with no header or footer until one is set."
        : `[nextly] The site's default Layout (${defaultLayout}) is not published, so pages that use the default are drawn with no header or footer until it is.`
    );
    return;
  }
  for (const part of PAGE_PARTS) {
    const missing = answer[part];
    if (missing.kind !== "none" || missing.reason !== "no-default") continue;
    console.warn(
      `[nextly] The site's default ${part} is not set or not published, so pages that use it are drawn with no ${part} until it is.`
    );
  }
}
