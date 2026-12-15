/**
 * The stored site style as the editor reads it, and who may.
 *
 * The canvas and the inspector cannot draw a block without the site's tokens,
 * fonts, classes and breakpoints. The `site-style` Single holds them, and its
 * own read needs Design's `read-site-style`; a rule on the Single could only
 * narrow that, never widen it, because core composes the action's permission
 * with the target's rule. So an author who may edit a page but not the site's
 * design would open an editor whose canvas cannot draw anything. This route is
 * the editor's one read of the style instead, and it answers to whoever may
 * edit something the builder opens.
 *
 * ## Who it answers
 *
 * A signed-in caller who holds `read-site-style`, or who may UPDATE something
 * the builder edits: the pages, the components (in the store they live in),
 * any other collection or live Single declaring a blocks field the builder
 * opens (a removed code-first Single's leftover registry row does not count).
 * Asked through `ctx.caller.can`, the framework's own answer for a session or
 * an API key, before anything is read. The update questions are type-level
 * (`anyEntry`): an update rule limited to the entries a row filter matches
 * counts, since such an author may edit some of those documents.
 *
 * Someone who may only READ one of those documents is answered too, so the
 * page editor can draw the page for them view-only, without the design
 * changes waiting to be published: the sections they draw with, and nothing
 * the Design panel lists. The canvas's read of the site's CSS answers them
 * by the same rule (`mayDrawSiteStyle`), so the page looks as it does on the
 * site. Nobody else: not an anonymous caller, and not one who may read none
 * of those documents. Every write, publishing and the design changes route
 * keep their own answers.
 *
 * ## What it answers
 *
 * The four stored sections exactly as the Single holds them, and the design
 * changes waiting to be published (the values the live site still uses in
 * their place, by key), read past the Single's own permission. Every published page compiles the
 * same sections into the CSS a visitor is served, so they are not a secret
 * from someone allowed to edit what those pages show. The usage index and
 * where-used counts are not part of the answer. Writes are untouched: they go
 * through the Single and need `update-site-style`.
 *
 * @module site-style-route
 */
import {
  getCachedNextly,
  NextlyError,
  respondDoc,
  type PluginRouteCanOptions,
} from "@nextlyhq/plugin-sdk";

import { COMPONENTS_SLUG } from "./collections/components";
import { PAGES_SLUG } from "./collections/pages";
import {
  declaredByConfig,
  declaredSingleSlugs,
  isOrphanedSingle,
} from "./declared-singles";
import { SITE_STYLE_ROUTE_PATH } from "./library-contract";
import { builderBlocksFields } from "./nested-blocks-fields";
import {
  registryRecords,
  type PageCollectionsContext,
} from "./pages-search-route";
import type { EditorSiteStyle } from "./site-style-drafts";
import {
  readStoredSiteStyleVersioned,
  SITE_STYLE_SLUG,
  type SiteStyleReader,
} from "./site-style-storage";

/**
 * Where the component definitions live, as far as these questions go: the
 * store the plugin was told, or, absent, its own collection.
 */
type ComponentStoreName = { readonly collection?: string | undefined };

/**
 * What the route reads of the plugin route context: the caller, the plugin's
 * resolved slugs, and the two registry listings that say which documents
 * declare a blocks field. Structural, so a test can supply it without a server.
 */
export interface SiteStyleRouteContext extends PageCollectionsContext {
  readonly self: PageCollectionsContext["self"] & {
    readonly singles: Readonly<Record<string, string | undefined>>;
  };
  readonly caller: {
    can(
      action: string,
      resource: string,
      options?: PluginRouteCanOptions
    ): Promise<boolean>;
  } | null;
  /** The app's configuration, for which code-first Singles it still declares. */
  readonly config: { readonly singles?: unknown };
  readonly services: PageCollectionsContext["services"] & {
    readonly singles: {
      list(options: { offset: number; limit: number }): Promise<unknown>;
    };
  };
}

/** How many Singles one page of the registry listing asks for. */
const SINGLES_PAGE_SIZE = 100;

/** The most pages of Singles walked, so a listing that never ends cannot hold a read open. */
const SINGLES_PAGES_MAX = 50;

/** The slug a registry record names, when it names one. */
function slugOf(record: unknown): string | undefined {
  if (typeof record !== "object" || record === null) return undefined;
  const slug = (record as { slug?: unknown }).slug;
  return typeof slug === "string" && slug !== "" ? slug : undefined;
}

/**
 * A collection or live Single that declares a blocks field the builder opens:
 * its slug, its label when the registry gives one, and where each such field
 * sits on its documents.
 */
export interface BuilderDocumentType {
  readonly slug: string;
  /** The registry's label for it, when it has a usable one. */
  readonly label: string | undefined;
  /**
   * Each blocks field the builder opens on it, by its declared path:
   * `hero.body` inside a group, `sections.body` inside a repeater's rows,
   * whose value is stored once per row (read with `storedValuesAt`).
   */
  readonly paths: readonly string[];
  /**
   * The paths of `paths` outside every repeater (`hero.body`): the ones
   * core's stored read of a single field can name. A reader that asks for a
   * field by its path, rather than reading the whole document, asks only
   * these.
   */
  readonly fixedPaths: readonly string[];
}

/**
 * A registry record as a document type the builder opens, or `undefined` when
 * it declares no blocks field the builder opens or names no slug. One reading,
 * so the access gate below and the shared-style rescan agree on which
 * documents the builder edits.
 */
function builderTypeOf(record: unknown): BuilderDocumentType | undefined {
  if (typeof record !== "object" || record === null) return undefined;
  const slug = slugOf(record);
  const fields = builderBlocksFields(record);
  const paths = fields.map(field => field.path);
  if (slug === undefined || paths.length === 0) return undefined;
  const label = (record as { label?: unknown }).label;
  return {
    slug,
    label: typeof label === "string" && label.trim() !== "" ? label : undefined,
    paths,
    // Derived from the same walk: a field inside a row has no one path.
    fixedPaths: fields.filter(field => !field.inRow).map(field => field.path),
  };
}

/**
 * Whether a registry row is a Single the app has now: built in the admin, or
 * declared in code and still in configuration. A removed code-first Single's
 * row outlives it, and so do role grants on its permission, so a former editor
 * of it must not pass for an editor of something the builder opens. Where the
 * configuration's Singles cannot be read, no code-first row is taken as live.
 */
function isLiveSingle(
  row: unknown,
  declared: ReadonlySet<string> | undefined
): boolean {
  if (declared === undefined) return !declaredByConfig(row);
  return !isOrphanedSingle(row, declared);
}

/** The live Singles on one page of the listing that the builder opens. */
export function builderSinglesIn(
  rows: readonly unknown[],
  declared: ReadonlySet<string> | undefined
): BuilderDocumentType[] {
  return rows
    .filter(row => isLiveSingle(row, declared))
    .map(builderTypeOf)
    .filter((type): type is BuilderDocumentType => type !== undefined);
}

/** Every live Single that holds a blocks field the builder opens. */
export async function singlesTheBuilderOpens(
  ctx: Pick<SiteStyleRouteContext, "config" | "services">
): Promise<BuilderDocumentType[]> {
  const types: BuilderDocumentType[] = [];
  const declared = declaredSingleSlugs(ctx);
  for (let page = 0; page < SINGLES_PAGES_MAX; page += 1) {
    const listed = await ctx.services.singles.list({
      offset: page * SINGLES_PAGE_SIZE,
      limit: SINGLES_PAGE_SIZE,
    });
    const { data, total } = listed as { data?: unknown; total?: unknown };
    if (!Array.isArray(data) || data.length === 0) break;
    types.push(...builderSinglesIn(data, declared));
    const read = page * SINGLES_PAGE_SIZE + data.length;
    if (typeof total !== "number" || read >= total) break;
  }
  return types;
}

/** Every collection that declares a blocks field the builder opens. */
export async function collectionsTheBuilderOpens(
  ctx: PageCollectionsContext
): Promise<BuilderDocumentType[]> {
  return builderCollectionsIn(await registryRecords(ctx));
}

/**
 * The collections among registry records that declare a blocks field the
 * builder opens: one reading for the pooled listing above and for a read of
 * the registry on a write's transaction, so both name the same documents.
 */
export function builderCollectionsIn(
  records: readonly unknown[]
): BuilderDocumentType[] {
  return records
    .map(builderTypeOf)
    .filter((type): type is BuilderDocumentType => type !== undefined);
}

/** The app's configuration, as far as its languages go. */
export interface LocalizedConfig {
  readonly localization?: { readonly locales: readonly unknown[] };
}

/**
 * The site's configured languages, by code: a locale is a code or an entry
 * carrying one. Empty for a site with no languages configured.
 */
export function siteLocales(config: LocalizedConfig): string[] {
  return (config.localization?.locales ?? []).flatMap(locale => {
    const code =
      typeof locale === "string"
        ? locale
        : (locale as { code?: unknown } | null)?.code;
    return typeof code === "string" ? [code] : [];
  });
}

/**
 * Whether this caller may read the stored site style through the editor.
 *
 * Asked in order of how often it answers: Design's read and Design's
 * update, then the plugin's own pages and components, which need no listing;
 * only a caller refused all of those has the registry walked for the other
 * documents the builder opens.
 * Each question stops at the first yes.
 */
export async function mayReadSiteStyle(
  ctx: SiteStyleRouteContext,
  store: ComponentStoreName
): Promise<boolean> {
  const { caller } = ctx;
  // Nobody identified may not; the route is authenticated, so the dispatcher
  // refuses an anonymous caller first, but `null` must never read as allowed.
  if (caller === null) return false;
  const style = ctx.self.singles[SITE_STYLE_SLUG] ?? SITE_STYLE_SLUG;
  if (await caller.can("read", style)) return true;
  // Whoever may change the site's design may read what they change: the
  // admin's Fonts page admits on that permission and reads through here.
  if (await caller.can("update", style)) return true;
  return mayOnBuilderDocument(ctx, store, "update");
}

/**
 * Whether the caller may `action` ("update" or "read") any document the
 * builder opens: the plugin's own pages and components, which need no
 * listing, then the other collections and live Singles declaring a blocks
 * field it opens. Each question stops at the first yes.
 */
async function mayOnBuilderDocument(
  ctx: SiteStyleRouteContext,
  store: ComponentStoreName,
  action: "update" | "read"
): Promise<boolean> {
  const { caller } = ctx;
  if (caller === null) return false;
  const known = [
    ctx.self.collections[PAGES_SLUG] ?? PAGES_SLUG,
    store.collection ??
      ctx.self.collections[COMPONENTS_SLUG] ??
      COMPONENTS_SLUG,
  ];
  const asked = new Set<string>();
  const may = async (slug: string): Promise<boolean> => {
    if (asked.has(slug)) return false;
    asked.add(slug);
    // A type-level question: may this caller act on this kind of document
    // at all? Asked with `anyEntry`, so an author whose rule limits them to
    // the entries a row filter matches counts: plain `can` would answer no,
    // having no entry to apply the filter to. The filter is neither applied
    // nor bypassed here; only admission is decided, and every write the
    // author makes is still judged on its entry.
    return caller.can(action, slug, { anyEntry: true });
  };
  for (const slug of known) if (await may(slug)) return true;
  for (const { slug } of await collectionsTheBuilderOpens(ctx)) {
    if (await may(slug)) return true;
  }
  for (const { slug } of await singlesTheBuilderOpens(ctx)) {
    if (await may(slug)) return true;
  }
  return false;
}

/**
 * Whether the caller may have what the canvas draws the page with, the site
 * style's sections and the site's CSS: anyone `siteStyleReadFor` answers at
 * all, an editor or someone who may only look at a page.
 */
export async function mayDrawSiteStyle(
  ctx: SiteStyleRouteContext,
  store: ComponentStoreName
): Promise<boolean> {
  return (await siteStyleReadFor(ctx, store)) !== null;
}

/**
 * How the editor's read of the site style answers the caller: in full, to
 * someone who may read or change the site's design or change something the
 * builder opens (`mayReadSiteStyle`); without the design changes waiting to
 * be published, to someone who may only read something the builder opens,
 * so the page editor can draw the page for them view-only; else not at all.
 */
/**
 * The one admission for what the page editor draws a page with, for someone
 * who may only look at it: whether the caller may read some document the
 * builder opens. Every read that answers such a caller asks this and nothing
 * else, so the rule cannot drift between them: the site style
 * (`siteStyleReadFor`), the site's CSS (`mayDrawSiteStyle`), the published
 * component definitions and the published Layout regions.
 */
export function mayReadForBuilderDrawing(
  ctx: SiteStyleRouteContext,
  store: ComponentStoreName
): Promise<boolean> {
  return mayOnBuilderDocument(ctx, store, "read");
}

export async function siteStyleReadFor(
  ctx: SiteStyleRouteContext,
  store: ComponentStoreName
): Promise<"full" | "drawing" | null> {
  if (await mayReadSiteStyle(ctx, store)) return "full";
  return (await mayReadForBuilderDrawing(ctx, store)) ? "drawing" : null;
}

/**
 * The stored site style for the editor, once the caller is admitted.
 *
 * The permission is decided FIRST and refuses before anything is read.
 */
export async function readSiteStyleForEditor(
  ctx: SiteStyleRouteContext,
  nextly: SiteStyleReader,
  store: ComponentStoreName
): Promise<EditorSiteStyle> {
  const answer = await siteStyleReadFor(ctx, store);
  if (answer === null) {
    throw NextlyError.forbidden({
      logContext: { reason: "site-style-read-needs-reading-rights" },
    });
  }
  const { stored, rev, changes } = await readStoredSiteStyleVersioned({
    nextly,
    slug: ctx.self.singles[SITE_STYLE_SLUG] ?? SITE_STYLE_SLUG,
    // Past the Single's own permission: the caller was admitted above.
    overrideAccess: true,
  });
  // The sections as the builder draws them, design changes still waiting
  // included, with what waits beside them: "Publish design changes" lists
  // them from the same read the canvas draws, so the two never disagree.
  // The version the same read gave, so the editor's saves made from this
  // answer are refused rather than written over a save made in between.
  // Someone who may only look at a page draws with the sections and is told
  // nothing of the changes waiting: the Design panel's list is not theirs.
  return {
    ...stored,
    ...(rev === undefined ? {} : { _rev: rev }),
    ...(answer === "full" ? { designChanges: changes } : {}),
  };
}

/**
 * The route declaration. Authenticated (no `public`), and no
 * `requiredPermission`: one permission cannot say "Design's read, or the
 * right to edit something the builder opens", so the handler asks.
 */
export function siteStyleRoute(store: ComponentStoreName = {}): {
  method: "GET";
  checksAccess: true;
  path: string;
  handler: (req: Request, ctx: SiteStyleRouteContext) => Promise<Response>;
} {
  return {
    method: "GET",
    path: SITE_STYLE_ROUTE_PATH,
    checksAccess: true, // The handler judges each caller.
    handler: async (_req, ctx) =>
      respondDoc(
        await readSiteStyleForEditor(ctx, await getCachedNextly(), store)
      ),
  };
}
