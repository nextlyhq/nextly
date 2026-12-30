/**
 * What the sidebar places a page by while the server's answers are on their
 * way: which plugins have an entry of their own, and the site's collections.
 *
 * A page read before both are in would be in no section, whose panel is
 * closed: the panel would close and open again, and move the page with it.
 *
 * @module components/layout/sidebar/lib/placing-inputs
 */

/** Which of the answers are still on their way. */
interface PlacingPending {
  /** The site's own: its plugins and where each is placed. */
  site: boolean;
  /** The list of its collections. */
  collections: boolean;
  /** What the reader may open. */
  access: boolean;
}

/** What a page is placed by, given what has answered. */
export function placingInputs<P, C>({
  pending,
  plugins,
  visiblePlugins,
  collections,
}: {
  pending: PlacingPending;
  /** Every plugin with an entry of its own, and those shown to the reader. */
  plugins: P[];
  visiblePlugins: P[];
  collections: C[] | undefined;
}): {
  standalonePlugins: P[];
  collections: C[] | undefined;
  /** Whether a page of a plugin's is in the plugin's own section by now. */
  known: boolean;
} {
  return {
    // A plugin's entry holds its screens until the reader's access has
    // answered, as it does for a reader it shows to.
    standalonePlugins:
      pending.access || pending.collections ? plugins : visiblePlugins,
    // A collection has no place before the site's plugins are known: one a
    // plugin owns would be in none until then.
    collections: pending.site ? undefined : collections,
    known: !pending.site && !pending.collections,
  };
}
