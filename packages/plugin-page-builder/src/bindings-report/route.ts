/**
 * `GET /bindings-to-fix`: the documents whose bindings no longer fit what
 * they read, for the people who edit pages.
 *
 * Read from the stored report (`bindings-report/store`), never computed per
 * request, so its count is cheap wherever the admin shows it. A document is
 * listed only when the caller may read it, and only the rows of the blocks
 * fields they may read (`bindings-report/readable`), named as they know it.
 * A request also starts the check of every document when the schema changed
 * since the last complete one, and is answered at once with what is stored
 * and that a check is under way.
 *
 * `?document=<key>` narrows the answer to one document, for the editor;
 * `?place=<place>` to one place (pages, components, patterns, layouts,
 * entries, singles); `?page=<n>` pages it, a hundred documents a page.
 *
 * @module bindings-report/route
 */
import type { BlockRegistryReader } from "@nextlyhq/blocks-engine";
import {
  NextlyError,
  respondList,
  type PluginRouteContext,
  type PluginRoutePermissionScope,
} from "@nextlyhq/plugin-sdk";
import { z } from "nextly/zod";

import { labelOf } from "../collection-labels";
import { PAGES_SLUG } from "../collections/pages";
import { TEMPLATES_SLUG } from "../collections/templates";
import { optionalText, parseRouteQuery } from "../route-query";

import {
  BINDINGS_TO_FIX_PAGE_SIZE,
  BINDINGS_TO_FIX_ROUTE_PATH,
  type BindingsToFixItem,
  type BindingsToFixMeta,
  type BindingsToFixRow,
} from "./contract";
import { readableRows, type ReadableDocument } from "./readable";
import type { BindingReportRow } from "./rows";
import type { BindingReportStore, StoredDocumentReport } from "./store";

/** What the route needs of the installed plugin. */
export interface BindingsToFixDeps {
  readonly store: () => BindingReportStore | null;
  /** What the caller may read of each reported document. */
  readonly readable: (
    ctx: PluginRouteContext,
    entries: readonly StoredDocumentReport[]
  ) => Promise<ReadonlyMap<string, ReadableDocument>>;
  /**
   * Start the check of every document if the schema changed, through the
   * caller's request; never waits for it.
   */
  readonly refresh: (ctx: PluginRouteContext) => void;
  /** Which of these Singles the caller may read, read as them. */
  readonly readableSingles: (
    ctx: PluginRouteContext,
    slugs: ReadonlySet<string>
  ) => Promise<ReadonlySet<string>>;
  /** The collection components are stored in, a configured store included. */
  readonly componentStore: () => string;
  /** The site's default language, the one the Page Builder edits. */
  readonly defaultLocale: () => string | undefined;
  /** The site's block registry, whose labels name each row's block and prop. */
  readonly blocks: BlockRegistryReader;
}

/** What a row's way into the editor depends on, read once per answer. */
interface Editing {
  readonly singles: SingleLabels;
  readonly componentStore: string;
  readonly defaultLocale: string | undefined;
  readonly blocks: BlockRegistryReader;
  /** The collection templates are stored in, under the host's name for it. */
  readonly templates: string;
}

/** A capital first letter, for a name read off a key. */
function named(key: string): string {
  return key.charAt(0).toUpperCase() + key.slice(1);
}

/**
 * Whether what the binding shows differs by entry or list item, as an unbind
 * judges it (`unbind-kept`): a list item's, or a template's own entry's,
 * unless its field is gone and all of them show the same.
 */
function valueVaries(row: BindingReportRow, inTemplate: boolean): boolean {
  if (row.codes.includes("binding-field-missing")) return false;
  const { source } = row.binding;
  return source === "item" || (inTemplate && source === "entry");
}

/**
 * A row with the names the editor gives its block and prop, read from the
 * site's registry when the answer is made, so a renamed label shows at once
 * and none is stored. A block no longer registered is named by its type.
 */
function withLabels(
  bare: BindingReportRow,
  editing: Editing,
  inTemplate: boolean
): BindingsToFixRow {
  // A Single it reads is named as the admin names it, its slug where none.
  const sourceLabel =
    bare.binding.source === "single" && bare.binding.sourceKey !== undefined
      ? editing.singles.get(bare.binding.sourceKey)
      : undefined;
  const row: BindingReportRow & Partial<BindingsToFixRow> = {
    ...bare,
    ...(sourceLabel === undefined ? {} : { sourceLabel }),
    // A Layout region's binding is in the component the region places, not
    // in the page: it opens in that component's builder.
    ...(bare.layout !== undefined && bare.component !== undefined
      ? { opens: { slug: editing.componentStore, id: bare.component } }
      : {}),
    // The builder edits the default language only.
    ...(bare.locale !== undefined && bare.locale !== editing.defaultLocale
      ? { inAnotherLanguage: true as const }
      : {}),
    ...(valueVaries(bare, inTemplate) ? { valueVaries: true as const } : {}),
  };
  if (row.blockType === "") {
    // The document's own metadata: `seo.title` is the page's Title.
    return { ...row, blockLabel: "", propLabel: named(row.prop.slice(4)) };
  }
  const definition = editing.blocks.get(row.blockType) as
    | {
        readonly editor?: { readonly label?: unknown };
        readonly props?: Readonly<Record<string, { readonly label?: unknown }>>;
      }
    | undefined;
  const blockLabel = definition?.editor?.label;
  const propLabel = definition?.props?.[row.prop]?.label;
  return {
    ...row,
    blockLabel: typeof blockLabel === "string" ? blockLabel : row.blockType,
    propLabel: typeof propLabel === "string" ? propLabel : named(row.prop),
  };
}

/** The admin's name for each Single, by slug. */
export type SingleLabels = ReadonlyMap<string, string>;

/** Every Single the stored rows name: reported Singles and the Singles bound. */
function singlesNamed(stored: readonly StoredDocumentReport[]): Set<string> {
  const slugs = new Set<string>();
  for (const entry of stored) {
    if (entry.kind === "single") slugs.add(entry.slug);
    for (const row of entry.rows) {
      if (
        row.binding.source === "single" &&
        row.binding.sourceKey !== undefined
      )
        slugs.add(row.binding.sourceKey);
    }
  }
  return slugs;
}

/**
 * The labels of the Singles named, in one registry read. A name is only
 * wording: a read that fails, or a Single the registry no longer lists, leaves
 * that Single named by its slug rather than failing the report.
 */
export async function singleLabelsOf(
  ctx: Pick<PluginRouteContext, "services">,
  slugs: ReadonlySet<string>
): Promise<SingleLabels> {
  const labels = new Map<string, string>();
  if (slugs.size === 0) return labels;
  let rows: unknown;
  try {
    const listed: unknown = await ctx.services.singles.list({
      slugAllowlist: [...slugs],
      limit: slugs.size,
    });
    rows = (listed as { data?: unknown }).data;
  } catch {
    return labels;
  }
  if (!Array.isArray(rows)) return labels;
  for (const record of rows as unknown[]) {
    if (typeof record !== "object" || record === null) continue;
    const slug = (record as { slug?: unknown }).slug;
    if (typeof slug !== "string" || !slugs.has(slug)) continue;
    labels.set(slug, labelOf(record as Record<string, unknown>, slug));
  }
  return labels;
}

/** The places a document can be in, as `?place=` names them. */
const PLACES = [
  "pages",
  "components",
  "patterns",
  "layouts",
  "entries",
  "singles",
] as const;

/**
 * The query, parsed at the boundary: a malformed one is refused as the
 * caller's mistake rather than read as something else.
 *
 * - `document`: one document's key, as the report stores it;
 * - `place`: one of the places;
 * - `page`: which hundred documents, from 1.
 */
const reportQuery = z.object({
  document: optionalText(512),
  place: z.enum(PLACES).optional(),
  page: z.coerce.number().int().min(1).max(10_000).default(1),
});

/** The query's filters. */
function filtersOf(req: Request): z.output<typeof reportQuery> {
  return parseRouteQuery(
    req.url,
    ["document", "place", "page"],
    reportQuery,
    "missing fields"
  );
}

/**
 * A stored document as the caller may see it: only the rows of the blocks
 * fields they may read; nothing when that leaves none.
 */
function itemFor(
  entry: StoredDocumentReport,
  readable: ReadableDocument | undefined,
  editing: Editing
): BindingsToFixItem | undefined {
  const rows = readableRows(entry, readable);
  if (readable === undefined || rows.length === 0) return undefined;
  // A Single is named by its label, as the admin's sidebar names it.
  const singleLabel =
    entry.kind === "single" ? editing.singles.get(entry.slug) : undefined;
  return {
    documentKey: entry.documentKey,
    kind: entry.kind,
    slug: entry.slug,
    ...(entry.documentId === undefined ? {} : { documentId: entry.documentId }),
    place: entry.place,
    title: singleLabel ?? readable.title,
    collectionLabel: singleLabel ?? readable.collectionLabel,
    rows: rows.map(row =>
      withLabels(
        row,
        editing,
        entry.kind === "collection" && entry.slug === editing.templates
      )
    ),
    checkedAt: entry.checkedAt.toISOString(),
  };
}

/** Answer one read of the report, as the caller may see it. */
async function readBindingsToFix(
  req: Request,
  ctx: PluginRouteContext,
  deps: BindingsToFixDeps
): Promise<Response> {
  const store = deps.store();
  if (store === null) {
    throw NextlyError.internal({
      logContext: { reason: "bindings-report-not-installed" },
    });
  }
  deps.refresh(ctx);
  const filters = filtersOf(req);
  const [stored, check] = await Promise.all([
    filters.document === undefined
      ? store.list()
      : store
          .get(filters.document)
          .then(entry => (entry === undefined ? [] : [entry])),
    store.fullCheck(),
  ]);
  // A Single is named by its label only for a reader who may read it; any
  // other keeps the slug its binding holds.
  const [readable, mayRead] = await Promise.all([
    deps.readable(ctx, stored),
    deps.readableSingles(ctx, singlesNamed(stored)),
  ]);
  const singles = await singleLabelsOf(ctx, mayRead);
  const editing: Editing = {
    singles,
    componentStore: deps.componentStore(),
    defaultLocale: deps.defaultLocale(),
    blocks: deps.blocks,
    templates: ctx.self.collections[TEMPLATES_SLUG] ?? TEMPLATES_SLUG,
  };
  const visible = stored.flatMap(entry => {
    const item = itemFor(entry, readable.get(entry.documentKey), editing);
    return item === undefined ? [] : [item];
  });
  // The counts are of every place, so each tab's count stays whatever tab is
  // open; the place filter and the page come after.
  const byPlace: Record<string, number> = {};
  for (const item of visible) {
    byPlace[item.place] = (byPlace[item.place] ?? 0) + item.rows.length;
  }
  const inPlace = visible.filter(
    item => filters.place === undefined || item.place === filters.place
  );
  const totalPages = Math.max(
    1,
    Math.ceil(inPlace.length / BINDINGS_TO_FIX_PAGE_SIZE)
  );
  const start = (filters.page - 1) * BINDINGS_TO_FIX_PAGE_SIZE;
  const meta: Parameters<typeof respondList>[1] & BindingsToFixMeta = {
    total: inPlace.length,
    page: filters.page,
    limit: BINDINGS_TO_FIX_PAGE_SIZE,
    totalPages,
    hasNext: filters.page < totalPages,
    hasPrev: filters.page > 1,
    byPlace,
    bindings: visible.reduce((sum, item) => sum + item.rows.length, 0),
    checkedAt: check.completedAt?.toISOString() ?? null,
    checking: check.checking !== null,
  };
  return respondList(
    inPlace.slice(start, start + BINDINGS_TO_FIX_PAGE_SIZE),
    meta
  );
}

/**
 * The route. For the people who edit pages: the report names pages, and what
 * they bind, which is theirs to fix. `noStore` because the answer is one
 * person's.
 */
export function bindingsToFixRoute(deps: BindingsToFixDeps): {
  method: "GET";
  path: string;
  noStore: true;
  requiredPermission: (scope: PluginRoutePermissionScope) => string;
  handler: (req: Request, ctx: PluginRouteContext) => Promise<Response>;
} {
  return {
    method: "GET",
    path: BINDINGS_TO_FIX_ROUTE_PATH,
    noStore: true,
    requiredPermission: ({ collection }) => collection(PAGES_SLUG, "update"),
    handler: (req, ctx) => readBindingsToFix(req, ctx, deps),
  };
}
