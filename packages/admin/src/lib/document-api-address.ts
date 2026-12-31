/**
 * The address a document is read at over the API: the one spelling the
 * document panel's API line shows for an entry and for a Single.
 *
 * @module lib/document-api-address
 */
export function documentApiAddress({
  scope = "collection",
  collectionSlug,
  entryId,
}: {
  scope?: "collection" | "single";
  collectionSlug: string;
  entryId?: string | undefined;
}): string {
  return scope === "single"
    ? `/admin/api/singles/${collectionSlug}`
    : `/admin/api/collections/${collectionSlug}/entries/${entryId ?? ""}`;
}
