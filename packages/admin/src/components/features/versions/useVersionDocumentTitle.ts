/**
 * The readable name of the document a comparison belongs to.
 *
 * A comparison page carries an opaque id in its URL and the dashboard header
 * shows no breadcrumbs, so without this the page announces itself only as
 * "Version history" and a reader cannot tell which entry or Single the
 * snapshots belong to without navigating away.
 *
 * One hook rather than a derivation in each wrapper. The collection and Single
 * routes ask the same question of different schemas, and answering it twice is
 * how the two pages come to name a document differently.
 *
 * @module components/features/versions/useVersionDocumentTitle
 */

import { readableTitleText } from "nextly/config";

import {
  entryTitleValue,
  UNTITLED,
} from "@admin/components/features/entries/entry-title";
import { useCollection } from "@admin/hooks/queries/useCollections";
import { useEntry } from "@admin/hooks/queries/useEntry";
import { useSingleSchema } from "@admin/hooks/queries/useSingles";
/**
 * What naming a document actually depends on.
 *
 * Narrower than `VersionScope` on purpose: a Single's title comes from its
 * schema, which is reached by slug alone, and the Single route cannot name its
 * scope until it has read the document's id. Asking for the whole scope would
 * make this hook uncallable exactly where it is needed, or force a placeholder
 * id through it.
 */
export type TitleScope =
  | { kind: "collection"; slug: string; entryId: string }
  | { kind: "single"; slug: string };

/**
 * A value is a usable title only if it is a scalar with something in it.
 *
 * Asked of core rather than spelled again here. For every value this hook can
 * actually receive the two answers are identical -- `ApiSingle.label` is typed
 * `string`, and this is the only place the rule is used -- so the convergence
 * buys no behaviour today. It buys the guarantee that the same question keeps
 * one answer: a fourth private copy is how the other three came to disagree
 * about whitespace, numbers and bigints in the first place.
 */
const readableText = readableTitleText;

/**
 * The document's name, and whether it is final. `title` always says
 * something: the fallback stands in while the reads are out. `known` says
 * whether it will still change, so a surface where a changing name would
 * move what stands after it (the comparison's trail) can wait for it, while
 * one that moves nothing (the tab's title) shows the stand-in at once.
 */
export interface VersionDocumentTitle {
  title: string;
  known: boolean;
}

/**
 * Both queries are asked unconditionally and gated by `enabled`, because a hook
 * cannot be called on one branch and skipped on the other. The disabled one
 * fetches nothing.
 */
export function useVersionDocumentTitle(
  scope: TitleScope,
  locale?: string
): VersionDocumentTitle {
  const isCollection = scope.kind === "collection";

  const collection = useCollection(isCollection ? scope.slug : undefined);
  const entry = useEntry<Record<string, unknown>>({
    collectionSlug: scope.slug,
    entryId: isCollection ? scope.entryId : "",
    enabled: isCollection,
    // The working draft, where the collection has one. The editor overlays it,
    // so without this a comparison opened from an editor showing an unpublished
    // title change is headed by the OLD published title — two surfaces naming
    // one document by different states of it.
    draft: collection.data?.draftsEnabled === true,
    // The language the comparison is about. A localized entry holds a title
    // per language, so reading without one names a French comparison by its
    // English title — the editor's own read passes its active locale, and the
    // two must agree about which state of the document they describe.
    locale,
  });
  const single = useSingleSchema(isCollection ? undefined : scope.slug);

  if (!isCollection) {
    // A Single's label is its name, and the slug is what a reader sees in the
    // URL when it has none.
    return {
      title: readableText(single.data?.label) ?? scope.slug,
      known: single.data !== undefined || single.isError === true,
    };
  }

  // What an entry is called is one question with one answer, shared with the
  // editor's heading: a document named one thing by its editor and another by
  // the page comparing its versions is worse than either name on its own.
  const fromField = entryTitleValue(
    entry.data,
    collection.data?.admin?.useAsTitle
  );

  // A loaded entry with no title is "Untitled", as its editor calls it. Until
  // it loads, or where its read failed, the id stands in rather than the slug
  // alone: a slug names the collection, and every entry in it would then share
  // one title. It is also what the URL already shows.
  return {
    title:
      fromField ??
      (entry.data !== undefined && entry.data !== null
        ? UNTITLED
        : `${scope.slug} · ${scope.entryId}`),
    // The title field is named by the collection and filled by the entry, so
    // the name is final only once both reads have answered, or failed.
    known:
      (collection.data !== undefined || collection.isError === true) &&
      (entry.data !== undefined || entry.isError === true),
  };
}
