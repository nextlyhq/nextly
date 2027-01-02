/**
 * Whether what a preview link names waits for its translations table.
 *
 * @module runtime/preview/preview-translations
 */
import { getService } from "../../di/service-access";
import { appLocalization } from "../../domains/i18n/configured-locales";
import { awaitsTranslations } from "../../domains/i18n/runtime/translations-awaited";

/**
 * {@link awaitsTranslations} of the collection or Single `slug`. Asked before
 * a link's sharer is judged: in that state no link shows a draft, as no save
 * is taken, and the page draws what every visitor sees.
 */
export async function previewAwaitsTranslations(
  kind: "collection" | "single",
  slug: string
): Promise<boolean> {
  const entity =
    kind === "collection"
      ? await getService("collectionRegistryService").getCollectionBySlug(slug)
      : await getService("singleRegistryService").getSingleBySlug(slug);
  return entity
    ? awaitsTranslations(getService("adapter"), appLocalization(), entity)
    : false;
}
