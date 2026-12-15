/**
 * Saved starting points an author inserts and then owns.
 *
 * A pattern is copied on insert and keeps no link back, which is the whole
 * difference between this collection and `components`. Two nouns rather than
 * one with a sync flag, because copy-versus-linked is the most consequential
 * behavioural difference in the system and a reader has to be able to tell
 * which one they are placing before they place it.
 *
 * ## Why the metadata are ordinary fields
 *
 * Everything except the document itself is a column: title, slug, description,
 * category, keywords, granularity. They are queried — the browser filters and
 * searches on them, and the generated manifest reports them — and a value that
 * is queried is a field. The tree is the one thing that is designed rather than
 * queried, so it is the one thing in the blocks field.
 *
 * ## `kinds` is what stops a page being stored here
 *
 * The blocks field accepts every document kind its `kinds` option lists, and
 * defaults to `["page"]`. Naming `"pattern"` here is not decoration: the
 * field's validator refuses a document whose kind is outside the list, so a
 * page document written to this collection is rejected at the field rather
 * than accepted and misread later by a reader that assumed the kind.
 *
 * @module collections/patterns
 */
import {
  defineCollection,
  select,
  text,
  textarea,
  type CollectionConfig,
} from "nextly/config";

import { blocks } from "../fields/blocksHelper";
import { PATTERN_GRANULARITIES } from "../library-contract";
import { SAVED_SECTION_SIZES } from "../saved-section-sizes";
import { TRANSFER_IMPORT_COMPONENT } from "../transfer/transfer-contract";

/** The slug patterns are stored under. */
export const PATTERNS_SLUG = "patterns";

/**
 * What the form draws the size with: the sizes the save dialog offers, by
 * the same names (`admin/saved-section-size-field`).
 */
const SAVED_SECTION_SIZE_FIELD_COMPONENT =
  "@nextlyhq/plugin-page-builder/admin#SavedSectionSizeField";

/**
 * How much of a page one pattern covers.
 *
 * RE-EXPORTED from the wire contract, which is where it has to live: the insert
 * surface runs in a browser and cannot load this module, because the field
 * helpers above reach the framework. One vocabulary, read by the collection
 * that stores it and the panel that filters on it.
 */
export { PATTERN_GRANULARITIES };

/**
 * The plugin-owned `patterns` collection.
 *
 * Takes no options. A pattern has no address on the site — it is never served,
 * only inserted — so there is no preview path to declare and nothing for a host
 * to configure.
 */
export function patternsCollection(): CollectionConfig {
  return defineCollection({
    slug: PATTERNS_SLUG,
    labels: { singular: "Section", plural: "Sections" },
    // Said under the list's title: a section is copied into a page, so the
    // list has no "Used on" column, and this answers what that raises.
    description:
      "Sections are copied into pages; editing one here doesn't change pages that already use it.",
    fields: [
      text({ name: "title", required: true }),
      // Unique, so two patterns cannot answer to one name. Uniqueness is
      // per collection: patterns and components are separate tables, so a
      // component may share a slug with a pattern without either being
      // ambiguous, since nothing resolves a slug without knowing which of the
      // two it is asking about. Kept once for every language: an identifier
      // code and other documents name, not a translated address.
      text({ name: "slug", localized: false, required: true, unique: true }),
      // What the browser shows under the title, and what an agent reads to
      // choose between patterns. Required by neither, because a pattern saved
      // from a selection mid-edit is worth keeping before it is worth
      // describing.
      textarea({ name: "description" }),
      // Free text rather than a closed list: the useful groupings are a
      // property of the site being built, not of the page builder, and a
      // closed vocabulary here would be one no site's content fits.
      text({ name: "category" }),
      // Search terms the title does not carry — the words an author would type
      // looking for this, separated however they like. Held as one string
      // because it is matched, never enumerated.
      text({ name: "keywords" }),
      // Required, and given no default. The browser reads this to decide
      // whether a pattern is offered as something to INSERT or as a way to
      // START a page, so a row without one cannot be placed anywhere — and
      // nothing downstream can tell an author who has not answered yet from
      // one whose answer happens to be the default. A default would make the
      // form completable without a decision and file the mistakes silently;
      // requiring it costs one click and the answer is always known to
      // whoever saved the pattern.
      select({
        name: "granularity",
        required: true,
        // Every stored value stays a valid option, so a row holding a size
        // no longer offered saves unchanged; the form's control offers only
        // the sizes the dialog does.
        options: PATTERN_GRANULARITIES.map(value => ({
          label: SAVED_SECTION_SIZES[value].label,
          value,
        })),
        label: "Size",
        admin: { component: SAVED_SECTION_SIZE_FIELD_COMPONENT },
      }),
      blocks({
        name: "content",
        label: "Section",
        blocks: { kinds: ["pattern"] },
      }),
    ],
    // Published is what makes a pattern OFFERED. A draft pattern is one being
    // worked on, and it stays out of the insert panel until it is published,
    // so the library never offers a half-built starting point.
    status: true,
    versions: { drafts: true },
    // Opted out of AUTOMATIC navigation, because this plugin declares its own
    // menu entry for the store and two sources listing one screen is the
    // problem rather than the belt-and-braces it looks like.
    //
    // ONE automatic source reaches this collection, and `hidden` is what
    // excludes it: `isInCollectionsSection` (admin `lib/sidebar-landing`)
    // admits every collection that is not hidden and claims no sidebar group.
    //
    // The other automatic source, `DynamicPluginNav`, lists only collections
    // marked `admin.isPlugin`, which is a presentation flag this package never
    // sets — so it never reaches these at all. That flag is also what an
    // earlier note here conflated with PLACEMENT: a plugin declaring
    // `placement` does move its collections out of the Plugins panel, through
    // `isCollectionPlacedElsewhere`, but only for collections that opted into
    // being listed there in the first place. Ownership and placement are
    // separate questions, which is the distinction `collection-placement.ts`
    // exists to draw.
    //
    // Hidden costs nothing else: the collection keeps its URL, its API and its
    // permissions, and only stops being offered by navigation nobody asked
    // for — this plugin's own menu links to it explicitly.
    admin: {
      useAsTitle: "title",
      hidden: true,
      // The list's columns until the reader chooses in Columns: the name,
      // what it is for and its category. Slug is every row's id for code
      // and other documents, so it is offered in Columns, not shown.
      defaultColumns: ["title", "description", "category"],
      // "Import from file" above the list, where a file exported from
      // another site is brought in after its preview.
      components: { BeforeListTable: TRANSFER_IMPORT_COMPONENT },
    },
  });
}
