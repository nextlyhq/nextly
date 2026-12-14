/**
 * A collection entry's version history, as a page.
 *
 * Accessible via /admin/collections/[slug]/[id]/versions, optionally with the
 * pair to compare in the query (`?from=&to=`).
 *
 * A wrapper rather than an implementation: the collection and single routes
 * show the same page, and keeping two copies is how they drift.
 *
 * @module pages/dashboard/entries/[slug]/[id]/versions
 */

import type { JSX } from "react";

import { useFieldsWrittenPerLanguage } from "@admin/components/features/translations/page/useTranslationDocument";
import { useVersionDocumentTitle } from "@admin/components/features/versions/useVersionDocumentTitle";
import {
  readLocaleParam,
  readFromParam,
  readViewParam,
  readVersionParam,
} from "@admin/components/features/versions/version-search-params";
import { VersionComparePage } from "@admin/components/features/versions/VersionComparePage";
import { ROUTES, buildRoute } from "@admin/constants/routes";
import { useCollectionSchema } from "@admin/hooks/queries/useCollections";
import { useDocumentTitle } from "@admin/hooks/useDocumentTitle";
import type { PageProps } from "@admin/lib/routing";
import { getCollectionFields } from "@admin/types/collection";

export default function EntryVersionsPage({
  params,
  searchParams,
}: PageProps): JSX.Element {
  const slug = typeof params?.slug === "string" ? params.slug : "";
  const id = typeof params?.id === "string" ? params.id : "";
  // Without this the page announces itself only as "Version history", while the
  // URL carries an opaque id and the dashboard header shows no breadcrumbs — so
  // a reader cannot tell which entry the snapshots belong to without leaving.
  // The language the address names, so a link shared from a French history
  // opens the French comparison under the French title regardless of what the
  // reader's editor was last set to.
  const locale = readLocaleParam(searchParams?.locale);
  const documentTitle = useVersionDocumentTitle(
    { kind: "collection", slug, entryId: id },
    locale
  );
  // The tab names the entry whose history this is, by the same name the
  // comparison's heading uses.
  useDocumentTitle(documentTitle.title);
  // The collection's schema, the read the editor makes too: the trail leads
  // with the collection by the name its list goes by (its slug stands in
  // until that arrives, so the trail never starts empty), and the schema says
  // whether the collection is translated. It carries `localized`, which the
  // admin's Collection type does not declare, so it is narrowed, not cast.
  const schema = useCollectionSchema(slug || undefined);
  const collection = schema.data;
  const listLabel = collection?.labels?.plural || slug;
  // The trail waits for both names, so neither changing width moves the
  // crumbs after it once the page is on screen.
  const trailKnown =
    documentTitle.known &&
    (collection !== undefined || schema.isError === true);
  const entityLocalized =
    collection !== undefined &&
    "localized" in collection &&
    collection.localized === true;
  const writtenPerLanguage = useFieldsWrittenPerLanguage(
    collection,
    getCollectionFields
  );

  return (
    <VersionComparePage
      scope={{ kind: "collection", slug, entryId: id }}
      documentHref={buildRoute(ROUTES.COLLECTION_ENTRY_EDIT, { slug, id })}
      documentTitle={documentTitle.title}
      trailKnown={trailKnown}
      // The entry list needs only `read-${slug}`, which reaching this page
      // already took, so it is a crumb every reader of the page may follow.
      entityLocalized={entityLocalized}
      writtenPerLanguage={writtenPerLanguage}
      listCrumb={{
        label: listLabel,
        href: buildRoute(ROUTES.COLLECTION_ENTRIES, { slug }),
      }}
      // Reaching this page needs `read-${slug}`; the editor needs
      // `update-${slug}`. The entry list needs only the former, so it is where a
      // read-only viewer can actually go back to.
      readOnlyHref={buildRoute(ROUTES.COLLECTION_ENTRIES, { slug })}
      from={readFromParam(searchParams?.from)}
      {...(readViewParam(searchParams?.view)
        ? { view: readViewParam(searchParams?.view) }
        : {})}
      to={readVersionParam(searchParams?.to)}
      locale={locale}
    />
  );
}
