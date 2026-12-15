/**
 * The Page Builder's document view, as the plugin declares it and the field's
 * card links to it: one module, so the declared address and the linked one
 * cannot drift apart.
 *
 * @module builder-view
 */

/** The view's address segment, after the document's own address. */
export const BUILDER_VIEW_PATH = "builder";

/**
 * The words the admin offers the view by where a document opens elsewhere: a
 * list row's menu and the form's document bar, beside History.
 */
export const OPEN_IN_BUILDER = "Open in builder";

/** The component the admin draws at that address. */
export const BUILDER_VIEW_COMPONENT =
  "@nextlyhq/plugin-page-builder/admin#PageBuilderView";

/**
 * A header & footer set's address segment in the builder, after the set's
 * own address. Not `builder`: that segment is the blocks field's view, which
 * the boot holds unique across every document, and a set has no blocks field.
 */
export const SET_BUILDER_VIEW_PATH = "in-builder";

/** A set's own screen in the builder, with no way back named. */
export function setBuilderPath(collection: string, id: string): string {
  return `/admin/collections/${encodeURIComponent(collection)}/${encodeURIComponent(id)}/${SET_BUILDER_VIEW_PATH}`;
}

/**
 * What the admin draws there: the set's header and footer around a
 * placeholder for the page, with the set's settings beside them.
 */
export const SET_BUILDER_VIEW_COMPONENT =
  "@nextlyhq/plugin-page-builder/admin#SetBuilderView";

/**
 * The New page dialog's body, which the admin opens from "+ New" on a list
 * whose entries open in the builder. Declared here, beside the view, for the
 * reason the action below gives.
 */
export const NEW_PAGE_DIALOG_COMPONENT =
  "@nextlyhq/plugin-page-builder/admin#NewPageCreateDialog";

/**
 * The "Remove Layout…" action drawn in a Layout's document bar, through the
 * entry-form toolbar slot. Declared here,
 * a module with no React in it, so the plugin's node-safe entry can name it
 * without bringing the admin component along.
 */
export const REMOVE_LAYOUT_ACTION_COMPONENT =
  "@nextlyhq/plugin-page-builder/admin#RemoveLayoutToolbarSlot";

/** The "Bindings to fix" page, an admin page of this plugin's own. */
export const BINDINGS_TO_FIX_PAGE_COMPONENT =
  "@nextlyhq/plugin-page-builder/admin#BindingsToFixPage";

/** The Page Builder overview, the page its rail item opens. */
export const OVERVIEW_PAGE_COMPONENT =
  "@nextlyhq/plugin-page-builder/admin#PageBuilderOverview";

/** The Fonts page, the admin's way into the site's fonts. */
export const FONTS_PAGE_COMPONENT =
  "@nextlyhq/plugin-page-builder/admin#FontsPage";

/** The Settings page: the site's homepage, header, footer, sizes and code. */
export const SETTINGS_PAGE_COMPONENT =
  "@nextlyhq/plugin-page-builder/admin#PageBuilderSettingsPage";

/** The "Bindings to fix" dashboard card. */
export const BINDINGS_TO_FIX_CARD_COMPONENT =
  "@nextlyhq/plugin-page-builder/admin#BindingsToFixCard";

/**
 * The Design section of every entry's side panel, declared at the
 * `collection.edit` place: which design the entry is shown with, and its own
 * design. Here, beside the others, for the same reason.
 */
export const ENTRY_DESIGN_SECTION_COMPONENT =
  "@nextlyhq/plugin-page-builder/admin#EntryDesignSection";

/**
 * "Shown on (from the builder)", a section of every Single's side panel,
 * declared at the `single.edit` place: where the builder shows the Single's
 * values. Here, beside the others, for the same reason.
 */
export const SINGLE_SHOWN_ON_SECTION_COMPONENT =
  "@nextlyhq/plugin-page-builder/admin#ShownOnSection";

/** The "Own designs" section of a template's document panel. */
export const TEMPLATE_OWN_DESIGNS_COMPONENT =
  "@nextlyhq/plugin-page-builder/admin#TemplateOwnDesigns";

/**
 * The "Own design" section of an own design's document panel: the entry it
 * serves and the template it was copied from, read-only.
 */
export const TEMPLATE_DESIGN_DETAILS_COMPONENT =
  "@nextlyhq/plugin-page-builder/admin#TemplateDesignDetails";

/** The delete on a template's document screen, which says what it means. */
export const TEMPLATE_DELETE_COMPONENT =
  "@nextlyhq/plugin-page-builder/admin#TemplateDeleteAction";

/**
 * The tools above the Components list: Import from file, and the dialog its
 * row action "Delete component…" opens. Declared here for the same reason.
 */
export const COMPONENT_LIST_TOOLS_COMPONENT =
  "@nextlyhq/plugin-page-builder/admin#ComponentListTools";

/**
 * The tools above the Header & footer list: Import from file, and the
 * "Make site default" row actions with the question they may ask. Declared
 * here for the same reason.
 */
export const LAYOUT_LIST_TOOLS_COMPONENT =
  "@nextlyhq/plugin-page-builder/admin#LayoutListTools";

/**
 * The delete tools for a host's own component store, drawn through the
 * plugin's header slot: on every admin page, so on the store's list whatever
 * the host draws above it, where they register the row action and draw its
 * dialog.
 */
export const COMPONENT_STORE_DELETE_HOST_COMPONENT =
  "@nextlyhq/plugin-page-builder/admin#ComponentStoreDeleteHost";

/**
 * What the component store's own Delete opens in the document screen's menu:
 * the Delete component dialog, in the built-in Delete's place.
 */
export const DELETE_COMPONENT_REPLACEMENT_COMPONENT =
  "@nextlyhq/plugin-page-builder/admin#DeleteComponentReplacement";

/**
 * The "Used on" cell of each row of the Components list: how many pages use
 * the component. Declared here for the same reason.
 */
export const COMPONENT_USED_ON_CELL_COMPONENT =
  "@nextlyhq/plugin-page-builder/admin#ComponentUsedOnCell";

/**
 * The "Used on" cell of each row of the Collection templates list: how many
 * entries the template draws, the same way.
 */
export const TEMPLATE_USED_ON_CELL_COMPONENT =
  "@nextlyhq/plugin-page-builder/admin#TemplateUsedOnCell";

/**
 * "New ▾" beside the Components list's title, in place of its New button:
 * New component, New header and New footer. Declared here for the same
 * reason.
 */
export const NEW_COMPONENT_MENU_COMPONENT =
  "@nextlyhq/plugin-page-builder/admin#NewComponentMenu";

/**
 * The tabs above the Components list, All, Headers, Footers and Other, each
 * with its count. Declared here for the same reason.
 */
export const COMPONENT_USE_AS_TABS_COMPONENT =
  "@nextlyhq/plugin-page-builder/admin#ComponentUseAsTabs";

/**
 * "Site default" beside the name of the site's default header and footer on
 * the Components list. Declared here for the same reason.
 */
export const SITE_DEFAULT_MARK_CELL_COMPONENT =
  "@nextlyhq/plugin-page-builder/admin#SiteDefaultMark";

/** The "Homepage" badge on the homepage's row of the Pages list. */
export const HOMEPAGE_BADGE_CELL_COMPONENT =
  "@nextlyhq/plugin-page-builder/admin#HomepageBadgeCell";

/** What "Set as homepage…" opens on a row of the Pages list. */
export const SET_HOMEPAGE_ROW_ACTION_COMPONENT =
  "@nextlyhq/plugin-page-builder/admin#SetHomepageRowAction";
