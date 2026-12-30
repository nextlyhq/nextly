/**
 * The stored documents the shared-style routes read as the system: every
 * form of each document the builder opens, a page at a time, for the
 * removal's rescan, the usage backfill and a check of a page's stored text.
 *
 * Kept apart from the routes (`shared-styles-routes`), which also export
 * everything here, where its callers find it.
 *
 * @module shared-styles-stored-documents
 */
import type { DocumentLimits } from "@nextlyhq/blocks-engine";
import type { WhereFilter } from "nextly";

import { classUsageOf } from "./class-usage";
import {
  storedFormsReader,
  type ClassUsageDirectApi,
  type StoredDocumentForm,
} from "./class-usage-runtime";
import {
  formsOfRows,
  RESCAN_PAGE_SIZE,
  storedUsesOf,
  type StoredDocuments,
  type StoredUse,
} from "./shared-style-rescan";
import {
  collectionsTheBuilderOpens,
  siteLocales,
  singlesTheBuilderOpens,
  type LocalizedConfig,
  type SiteStyleRouteContext,
} from "./site-style-route";
import type { UncoveredPage } from "./uncovered-pages";

/**
 * The slice of the Direct API the rescan reads stored documents through: a
 * list read for the rows, and for a page of rows' published forms in a
 * language, and the by-id and by-slug reads every other form is read by.
 */
export interface RescanDirectApi
  extends Pick<ClassUsageDirectApi, "findByID" | "findSingle"> {
  find(args: {
    collection: string;
    where?: WhereFilter;
    select: Record<string, boolean>;
    sort: string;
    limit: number;
    page: number;
    depth: number;
    overrideAccess: boolean;
    locale?: string;
    fallbackLocale?: false;
  }): Promise<{ items: unknown[]; meta: { hasNext: boolean } }>;
}

/** The top-level fields a row is read with: the id, and each path's first key. */
export function rescanSelect(
  paths: readonly string[]
): Record<string, boolean> {
  return Object.fromEntries([
    ["id", true],
    ...paths.map(path => [path.split(".")[0] ?? path, true]),
  ]);
}

/**
 * Every form a document may be stored in on a site with these languages:
 * each language and the working draft in each, or with none configured, the
 * one document and its draft. The draft is read whether or not a collection
 * keeps drafts, since the draft read answers nothing where none is surfaced.
 */
export function storedFormsOn(
  locales: readonly string[]
): StoredDocumentForm[] {
  return (locales.length > 0 ? locales : [""]).flatMap(locale => [
    { locale, variant: "published" as const },
    { locale, variant: "draft" as const },
  ]);
}

/** The form a list read answers: the default language, without the draft. */
const LISTED_FORM: StoredDocumentForm = { locale: "", variant: "published" };

/**
 * Whether `form` is the one a list read already answered, which a row's
 * other forms leave out rather than read again.
 */
export function isListedForm(form: StoredDocumentForm): boolean {
  return (
    form.locale === LISTED_FORM.locale && form.variant === LISTED_FORM.variant
  );
}

/**
 * Every stored form of one page, whole, read as the system: each of the
 * site's languages, published and as its working draft. What a check of a
 * page's stored text reads (`uncovered-pages`).
 */
export function storedPageForms(
  ctx: { readonly config: SiteStyleRouteContext["config"] & LocalizedConfig },
  nextly: RescanDirectApi
): (page: UncoveredPage) => Promise<readonly unknown[]> {
  const formsOf = storedFormsReader(nextly);
  return page =>
    formsOf(
      { scope: page.scope, entity: page.entity, entityKey: page.entityKey },
      storedFormsOn(siteLocales(ctx.config))
    );
}

/**
 * The ids of a collection's documents after `after`, a page at a time,
 * read as the system: the id alone, so no document is read whole here.
 */
export function storedIdsAfter(
  nextly: RescanDirectApi
): (
  collection: string,
  after: string | undefined
) => Promise<{ ids: readonly string[]; hasNext: boolean }> {
  return async (collection, after) => {
    const page = await nextly.find({
      collection,
      ...(after === undefined
        ? {}
        : { where: { id: { greater_than: after } } }),
      select: { id: true },
      sort: "id",
      limit: RESCAN_PAGE_SIZE,
      page: 1,
      depth: 0,
      overrideAccess: true,
    });
    return {
      ids: page.items.map(item => String((item as { id: unknown }).id)),
      hasNext: page.meta.hasNext,
    };
  };
}

/**
 * The stored documents the builder opens, read as the system: the removal's
 * rescan must see a document the caller may not, since that document's
 * styling is lost all the same. Every form of each is read, in each of the
 * site's languages and as its working draft.
 */
export function storedDocumentsOf(
  ctx: Pick<SiteStyleRouteContext, "self" | "services"> & {
    readonly config: SiteStyleRouteContext["config"] & LocalizedConfig;
  },
  nextly: RescanDirectApi
): StoredDocuments {
  const formsOf = storedFormsReader(nextly);
  // Read per walk, as every reader of the site's languages reads them.
  const forms = () => storedFormsOn(siteLocales(ctx.config));
  return {
    collections: () => collectionsTheBuilderOpens(ctx),
    singles: () => singlesTheBuilderOpens(ctx),
    rowsAfter: async (type, after) => {
      const page = await nextly.find({
        collection: type.slug,
        // Always the first page of what is left past the cursor.
        ...(after === undefined
          ? {}
          : { where: { id: { greater_than: after } } }),
        select: rescanSelect(type.paths),
        sort: "id",
        limit: RESCAN_PAGE_SIZE,
        page: 1,
        depth: 0,
        overrideAccess: true,
      });
      return { items: page.items, hasNext: page.meta.hasNext };
    },
    // The listed form is the row already in hand, so it is not read again.
    rowsForms: (type, ids) =>
      formsOfRows(
        ids,
        forms().filter(form => !isListedForm(form)),
        {
          // The published form of every row at once. As the system and naming no status, the list
          // read applies no lifecycle filter, so it answers each row the by-id read would: in the
          // form's language with its fallback off.
          published: async form =>
            (
              await nextly.find({
                collection: type.slug,
                where: { id: { in: [...ids] } },
                select: rescanSelect(type.paths),
                sort: "id",
                limit: ids.length,
                page: 1,
                depth: 0,
                overrideAccess: true,
                ...(form.locale === ""
                  ? {}
                  : { locale: form.locale, fallbackLocale: false as const }),
              })
            ).items,
          // A working draft is overlaid by the by-id read alone.
          draft: async (id, form) =>
            (
              await formsOf(
                { scope: "collection", entity: type.slug, entityKey: id },
                [form]
              )
            )[0],
        }
      ),
    singleForms: type =>
      formsOf({ scope: "single", entity: type.slug, entityKey: "" }, forms()),
  };
}

/**
 * Every stored document still referencing any of the shared styles, walked
 * as the class index records, so the two agree. The one walk both the remove
 * route and the site style's own write (`site-style-removal-lock`) ask.
 *
 * `limits` are the site's document limits (`pageBuilder({ limits })`), the
 * bounds the index, the validator and the renderer read a document under:
 * walked under the defaults instead, a site that raised them would miss a
 * use held past the default node count or depth, and remove a style a page
 * still renders. Required, so no caller falls back to the defaults unseen.
 */
export function storedSharedStyleUses(
  documents: StoredDocuments,
  limits: DocumentLimits
): (ids: readonly string[]) => Promise<StoredUse[]> {
  return ids =>
    storedUsesOf(ids, documents, stored => classUsageOf(stored, limits).ids);
}
