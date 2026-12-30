/**
 * What a reader is shown for a collection or a Single: its name as the Content menu gives it, from
 * the menu's one cached read, which the admin's sidebar holds on every page, so naming one costs no
 * request of its own. A collection is named by its plural label, else its label; a Single by its
 * label; one the reader's menu doesn't list (one they may not see, an internal type, or before the
 * menu is read) by its address, and nothing more is said of it.
 *
 * @module hooks/useContentNames
 */
import {
  useContentMenuCollections,
  useContentMenuSingles,
} from "@admin/hooks/queries/useContentMenu";

/** How a collection or Single is named, by its kind and address. */
export type ContentNamer = (
  kind: "collection" | "single",
  slug: string
) => string;

/** The namer for collections and Singles, over the Content menu's cached read. */
export function useContentNames(): ContentNamer {
  const collections = useContentMenuCollections().data;
  const singles = useContentMenuSingles().data;
  return (kind, slug) => {
    if (kind === "collection") {
      const found = collections?.find(each => each.name === slug);
      return found?.labels?.plural || found?.label || slug;
    }
    return singles?.find(each => each.slug === slug)?.label || slug;
  };
}
