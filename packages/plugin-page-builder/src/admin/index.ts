"use client";

/**
 * "./admin" entry — REGISTERS the plugin's React admin components, and exports
 * them.
 *
 * The registration is the load-bearing half. A field names its control by
 * SPECIFIER (`BLOCKS_FIELD_COMPONENT`), and the admin resolves that string
 * through the component registry — so an entry that exports a component without
 * registering it leaves every blocks field rendering an empty group with its
 * label and nothing inside. Nothing type-checks the link, because the link is a
 * string.
 *
 * One component, where there were five. The other four were the previous
 * editor: an edit view, a field wrapper and two schema/entry toggles, all
 * rendering a canvas and inspector this package implemented itself. Editing now
 * belongs to `@nextlyhq/builder` and blocks draw through
 * `@nextlyhq/blocks-react`, so the plugin contributes the FIELD and not the
 * editor behind it.
 *
 * @module @nextlyhq/plugin-page-builder/admin
 */

import {
  registerComponents,
  registerFieldTypeCompanion,
} from "@nextlyhq/plugin-sdk/admin";

import {
  BINDINGS_TO_FIX_CARD_COMPONENT,
  BINDINGS_TO_FIX_PAGE_COMPONENT,
  BUILDER_VIEW_COMPONENT,
  COMPONENT_STORE_DELETE_HOST_COMPONENT,
  COMPONENT_LIST_TOOLS_COMPONENT,
  COMPONENT_USE_AS_TABS_COMPONENT,
  COMPONENT_USED_ON_CELL_COMPONENT,
  DELETE_COMPONENT_REPLACEMENT_COMPONENT,
  ENTRY_DESIGN_SECTION_COMPONENT,
  FONTS_PAGE_COMPONENT,
  SETTINGS_PAGE_COMPONENT,
  HOMEPAGE_BADGE_CELL_COMPONENT,
  LAYOUT_LIST_TOOLS_COMPONENT,
  NEW_COMPONENT_MENU_COMPONENT,
  NEW_PAGE_DIALOG_COMPONENT,
  SINGLE_SHOWN_ON_SECTION_COMPONENT,
  OVERVIEW_PAGE_COMPONENT,
  REMOVE_LAYOUT_ACTION_COMPONENT,
  SET_BUILDER_VIEW_COMPONENT,
  SET_HOMEPAGE_ROW_ACTION_COMPONENT,
  SITE_DEFAULT_MARK_CELL_COMPONENT,
  TEMPLATE_DELETE_COMPONENT,
  TEMPLATE_DESIGN_DETAILS_COMPONENT,
  TEMPLATE_OWN_DESIGNS_COMPONENT,
  TEMPLATE_USED_ON_CELL_COMPONENT,
} from "../builder-view";
import { BLOCKS_TYPE } from "../fields/blocks-type";
import { TRANSFER_IMPORT_COMPONENT } from "../transfer/transfer-contract";

import type { BindingsToFixCard as BindingsToFixCardPart } from "./bindings-report/BindingsToFixCard";
import type { BindingsToFixPage as BindingsToFixPagePart } from "./bindings-report/BindingsToFixPage";
import type { BlocksField as BlocksFieldPart } from "./BlocksField";
import { startBuilderOpen } from "./builder-open-start";
import type { ComponentUseAsTabs as ComponentUseAsTabsPart } from "./components-list/ComponentUseAsTabs";
import type { NewComponentMenu as NewComponentMenuPart } from "./components-list/NewComponentMenu";
import type { SiteDefaultMark as SiteDefaultMarkPart } from "./components-list/SiteDefaultMark";
import type { UseAsField as UseAsFieldPart } from "./components-list/UseAsField";
import type {
  ComponentListTools as ComponentListToolsPart,
  ComponentStoreDeleteHost as ComponentStoreDeleteHostPart,
  DeleteComponentReplacement as DeleteComponentReplacementPart,
} from "./DeleteComponentAction";
import type { SetBuilderView as SetBuilderViewPart } from "./editor/header-footer/set-builder-view";
import type { PageBuilderView as PageBuilderViewPart } from "./editor/PageBuilderView";
import type { DesignChangesOffer as DesignChangesOfferPart } from "./editor/top-bar/design-changes-offer";
import { registerEntryDesignColumn } from "./entry-design-column";
import type { EntryDesignSection as EntryDesignSectionPart } from "./EntryDesignSection";
import type { FontsPage as FontsPagePart } from "./fonts/FontsPage";
import type {
  HomepageBadgeCell as HomepageBadgeCellPart,
  SetHomepageRowAction as SetHomepageRowActionPart,
} from "./home-page-list";
import type { LayoutAreasField as LayoutAreasFieldPart } from "./layout-areas-field";
import { lazyPart, preloadPart, withEditorStylesheet } from "./lazy-part";
import { registerUsedOnColumnPlace } from "./library-lists/used-on-column-place";
import type {
  ComponentUsedOnCell as ComponentUsedOnCellPart,
  TemplateUsedOnCell as TemplateUsedOnCellPart,
} from "./library-lists/UsedOnCell";
import type { LayoutListTools as LayoutListToolsPart } from "./make-default-action";
import type { NewPageCreateDialog as NewPageCreateDialogPart } from "./new-page/new-page-dialog";
import type { PageBuilderOverview as PageBuilderOverviewPart } from "./overview/PageBuilderOverview";
import { PublishOfferCompanion } from "./publish-offer-companion";
import { PUBLISHING_ACTIONS } from "./publishing-actions";
import type { RemoveLayoutToolbarSlot as RemoveLayoutToolbarSlotPart } from "./RemoveLayoutAction";
import type {
  CopyMarkCell as CopyMarkCellPart,
  LinkedMarkCell as LinkedMarkCellPart,
} from "./reuse-mark-cell";
import type { SavedSectionSizeField as SavedSectionSizeFieldPart } from "./saved-section-size-field";
import type { PageBuilderSettingsPage as PageBuilderSettingsPagePart } from "./settings/SettingsPage";
import type { ShownOnSection as ShownOnSectionPart } from "./shown-on/ShownOnSection";
import type { TemplateAddressField as TemplateAddressFieldPart } from "./TemplateAddressField";
import type { TemplateCollectionField as TemplateCollectionFieldPart } from "./TemplateCollectionField";
import type { TemplateDeleteAction as TemplateDeleteActionPart } from "./TemplateDeleteAction";
import type { TemplateDesignDetails as TemplateDesignDetailsPart } from "./TemplateDesignDetails";
import type { TemplateOwnDesigns as TemplateOwnDesignsPart } from "./TemplateOwnDesigns";
import { registerExportActions } from "./transfer-export-action";
import type { TransferImport as TransferImportPart } from "./transfer-import";

/*
 * Every part below is registered now and fetched when a screen first draws
 * it (`lazyPart`), the editor's stylesheet with the parts it styles. The
 * app's generated component map imports this entry with the admin's first
 * load, so anything imported here eagerly is downloaded on every admin
 * screen, the sign-in page included, and an app reaches the stylesheet
 * through this entry alone. What stays eager is the registration: the
 * specifiers, the list column and the row actions.
 */

const BindingsToFixCard: typeof BindingsToFixCardPart = lazyPart(() =>
  import("./bindings-report/BindingsToFixCard").then(m => m.BindingsToFixCard)
);
const BindingsToFixPage: typeof BindingsToFixPagePart = lazyPart(() =>
  import("./bindings-report/BindingsToFixPage").then(m => m.BindingsToFixPage)
);
// Asks about the components and Layout a page needs before it is published,
// so a publish waits for its code, and is refused if that never arrives.
const BlocksField: typeof BlocksFieldPart = lazyPart(
  () => withEditorStylesheet(import("./BlocksField")).then(m => m.BlocksField),
  { holdsActions: PUBLISHING_ACTIONS }
);
// Offers the design changes waiting before a page's Publish, from the form
// and from the page editor alike, so a publish waits for its code too.
const DesignChangesOffer: typeof DesignChangesOfferPart = lazyPart(
  () =>
    withEditorStylesheet(import("./editor/top-bar/design-changes-offer")).then(
      m => m.DesignChangesOffer
    ),
  { holdsActions: PUBLISHING_ACTIONS }
);
const ComponentListTools: typeof ComponentListToolsPart = lazyPart(() =>
  import("./DeleteComponentAction").then(m => m.ComponentListTools)
);
const ComponentStoreDeleteHost: typeof ComponentStoreDeleteHostPart = lazyPart(
  () => import("./DeleteComponentAction").then(m => m.ComponentStoreDeleteHost)
);
const DeleteComponentReplacement: typeof DeleteComponentReplacementPart =
  lazyPart(() =>
    import("./DeleteComponentAction").then(m => m.DeleteComponentReplacement)
  );
const LayoutListTools: typeof LayoutListToolsPart = lazyPart(() =>
  import("./make-default-action").then(m => m.LayoutListTools)
);
const EntryDesignSection: typeof EntryDesignSectionPart = lazyPart(() =>
  import("./EntryDesignSection").then(m => m.EntryDesignSection)
);
const ShownOnSection: typeof ShownOnSectionPart = lazyPart(() =>
  import("./shown-on/ShownOnSection").then(m => m.ShownOnSection)
);
// The Fonts page draws the builder's own Fonts screen, so it comes with the
// editor's stylesheet.
const FontsPage: typeof FontsPagePart = lazyPart(() =>
  withEditorStylesheet(import("./fonts/FontsPage")).then(m => m.FontsPage)
);
// The site's Settings draws the builder's own screen sizes and code parts,
// so it comes with the editor's stylesheet, as Fonts does.
const PageBuilderSettingsPage: typeof PageBuilderSettingsPagePart = lazyPart(
  () =>
    withEditorStylesheet(import("./settings/SettingsPage")).then(
      m => m.PageBuilderSettingsPage
    )
);
// With the editor's stylesheet, which sizes the Header & footer menu's
// pictures: the dialog opens over a list, where the editor's isn't loaded.
const NewPageCreateDialog: typeof NewPageCreateDialogPart = lazyPart(() =>
  withEditorStylesheet(import("./new-page/new-page-dialog")).then(
    m => m.NewPageCreateDialog
  )
);
// With the editor's stylesheet, which draws the Linked and Copies marks.
const PageBuilderOverview: typeof PageBuilderOverviewPart = lazyPart(() =>
  withEditorStylesheet(import("./overview/PageBuilderOverview")).then(
    m => m.PageBuilderOverview
  )
);
const PageBuilderView: typeof PageBuilderViewPart = lazyPart(() =>
  withEditorStylesheet(import("./editor/PageBuilderView")).then(
    m => m.PageBuilderView
  )
);
const SetBuilderView: typeof SetBuilderViewPart = lazyPart(() =>
  withEditorStylesheet(import("./editor/header-footer/set-builder-view")).then(
    m => m.SetBuilderView
  )
);
const RemoveLayoutToolbarSlot: typeof RemoveLayoutToolbarSlotPart = lazyPart(
  () => import("./RemoveLayoutAction").then(m => m.RemoveLayoutToolbarSlot)
);
// The pickers draw the builder's picture menu, so its stylesheet comes too.
const LayoutAreasField: typeof LayoutAreasFieldPart = lazyPart(() =>
  withEditorStylesheet(import("./layout-areas-field")).then(
    m => m.LayoutAreasField
  )
);
const SavedSectionSizeField: typeof SavedSectionSizeFieldPart = lazyPart(() =>
  import("./saved-section-size-field").then(m => m.SavedSectionSizeField)
);
const TemplateAddressField: typeof TemplateAddressFieldPart = lazyPart(() =>
  import("./TemplateAddressField").then(m => m.TemplateAddressField)
);
const TemplateCollectionField: typeof TemplateCollectionFieldPart = lazyPart(
  () => import("./TemplateCollectionField").then(m => m.TemplateCollectionField)
);
const TemplateDeleteAction: typeof TemplateDeleteActionPart = lazyPart(() =>
  import("./TemplateDeleteAction").then(m => m.TemplateDeleteAction)
);
const TemplateDesignDetails: typeof TemplateDesignDetailsPart = lazyPart(() =>
  import("./TemplateDesignDetails").then(m => m.TemplateDesignDetails)
);
const TemplateOwnDesigns: typeof TemplateOwnDesignsPart = lazyPart(() =>
  import("./TemplateOwnDesigns").then(m => m.TemplateOwnDesigns)
);
const TransferImport: typeof TransferImportPart = lazyPart(() =>
  withEditorStylesheet(import("./transfer-import")).then(m => m.TransferImport)
);
/**
 * The old "Reuse" column's marks, which no list draws any longer.
 *
 * @deprecated Kept so an app's component map generated before still builds;
 * regenerate it with `nextly generate:types`.
 */
const LinkedMarkCell: typeof LinkedMarkCellPart = lazyPart(() =>
  withEditorStylesheet(import("./reuse-mark-cell")).then(m => m.LinkedMarkCell)
);
/** @deprecated See {@link LinkedMarkCell}. */
const CopyMarkCell: typeof CopyMarkCellPart = lazyPart(() =>
  withEditorStylesheet(import("./reuse-mark-cell")).then(m => m.CopyMarkCell)
);
// The libraries' "Used on" column: the pages using a component, the entries
// a template draws.
const ComponentUsedOnCell: typeof ComponentUsedOnCellPart = lazyPart(() =>
  import("./library-lists/UsedOnCell").then(m => m.ComponentUsedOnCell)
);
const TemplateUsedOnCell: typeof TemplateUsedOnCellPart = lazyPart(() =>
  import("./library-lists/UsedOnCell").then(m => m.TemplateUsedOnCell)
);
// The Pages list's homepage: its badge, and "Set as homepage…".
const HomepageBadgeCell: typeof HomepageBadgeCellPart = lazyPart(() =>
  import("./home-page-list").then(m => m.HomepageBadgeCell)
);
const SetHomepageRowAction: typeof SetHomepageRowActionPart = lazyPart(() =>
  import("./home-page-list").then(m => m.SetHomepageRowAction)
);
// The Components list: its All, Headers, Footers and Other tabs, the
// "Site default" mark, and a component's "Use as" control.
const ComponentUseAsTabs: typeof ComponentUseAsTabsPart = lazyPart(() =>
  import("./components-list/ComponentUseAsTabs").then(m => m.ComponentUseAsTabs)
);
const SiteDefaultMark: typeof SiteDefaultMarkPart = lazyPart(() =>
  import("./components-list/SiteDefaultMark").then(m => m.SiteDefaultMark)
);
const UseAsField: typeof UseAsFieldPart = lazyPart(() =>
  import("./components-list/UseAsField").then(m => m.UseAsField)
);
const NewComponentMenu: typeof NewComponentMenuPart = lazyPart(() =>
  import("./components-list/NewComponentMenu").then(m => m.NewComponentMenu)
);

/**
 * The blocks field's editor-form control.
 *
 * Must match `BLOCKS_FIELD_COMPONENT` exported from the "." entry. The two are
 * separate declarations of one string because the field is declared in a
 * Node-safe module and the component only exists behind this client boundary —
 * so the entry cannot import the constant without dragging React into the
 * isomorphic bundle. A mismatch is silent: the field renders empty.
 */
const BLOCKS_FIELD_PATH = "@nextlyhq/plugin-page-builder/admin#BlocksField";

/**
 * The template form's address control. Must match
 * `TEMPLATE_ADDRESS_FIELD_COMPONENT`, for the reason `BLOCKS_FIELD_PATH`
 * gives.
 */
const TEMPLATE_ADDRESS_FIELD_PATH =
  "@nextlyhq/plugin-page-builder/admin#TemplateAddressField";

/**
 * A header & footer form's Header and Footer pickers. Must match
 * `LAYOUT_AREAS_FIELD_COMPONENT`, for the reason `BLOCKS_FIELD_PATH` gives.
 */
const LAYOUT_AREAS_FIELD_PATH =
  "@nextlyhq/plugin-page-builder/admin#LayoutAreasField";

/**
 * A saved section's size in its admin form. Must match
 * `SAVED_SECTION_SIZE_FIELD_COMPONENT`, for the reason `BLOCKS_FIELD_PATH`
 * gives.
 */
const SAVED_SECTION_SIZE_FIELD_PATH =
  "@nextlyhq/plugin-page-builder/admin#SavedSectionSizeField";

/**
 * A component's "Use as" in its admin form. Must match
 * `USE_AS_FIELD_COMPONENT`, for the reason `BLOCKS_FIELD_PATH` gives.
 */
const USE_AS_FIELD_PATH = "@nextlyhq/plugin-page-builder/admin#UseAsField";

/**
 * The template form's collection control. Must match
 * `TEMPLATE_COLLECTION_FIELD_COMPONENT`, for the reason `BLOCKS_FIELD_PATH`
 * gives.
 */
const TEMPLATE_COLLECTION_FIELD_PATH =
  "@nextlyhq/plugin-page-builder/admin#TemplateCollectionField";

const COMPONENTS = {
  [BLOCKS_FIELD_PATH]: BlocksField,
  [TRANSFER_IMPORT_COMPONENT]: TransferImport,
  // The editor itself, drawn by the admin as a view of the document at the
  // address the blocks field's card links to.
  [BUILDER_VIEW_COMPONENT]: PageBuilderView,
  // A header & footer set in the builder: its header and footer around a
  // placeholder for the page, with its settings beside them.
  [SET_BUILDER_VIEW_COMPONENT]: SetBuilderView,
  // The New page dialog's body, opened from "+ New" on a list whose
  // entries open in the builder.
  [NEW_PAGE_DIALOG_COMPONENT]: NewPageCreateDialog,
  // "Remove Layout…" in a Layout's document bar.
  [REMOVE_LAYOUT_ACTION_COMPONENT]: RemoveLayoutToolbarSlot,
  // The overview the rail item opens.
  [OVERVIEW_PAGE_COMPONENT]: PageBuilderOverview,
  // The "Bindings to fix" page and its dashboard card.
  [BINDINGS_TO_FIX_PAGE_COMPONENT]: BindingsToFixPage,
  [BINDINGS_TO_FIX_CARD_COMPONENT]: BindingsToFixCard,
  // The site's fonts, on a page of their own.
  [FONTS_PAGE_COMPONENT]: FontsPage,
  // The site's Settings, the same tabs the builder's gear opens.
  [SETTINGS_PAGE_COMPONENT]: PageBuilderSettingsPage,
  // Above the Components list: Import from file, and the row action's
  // Delete component dialog; for a host's component store, the same tools
  // drawn through the header slot.
  [COMPONENT_LIST_TOOLS_COMPONENT]: ComponentListTools,
  // Above the Header & footer list: Import from file, and the rows' "Make
  // site default".
  [LAYOUT_LIST_TOOLS_COMPONENT]: LayoutListTools,
  [COMPONENT_STORE_DELETE_HOST_COMPONENT]: ComponentStoreDeleteHost,
  // The component store's own Delete, opening Delete component instead.
  [DELETE_COMPONENT_REPLACEMENT_COMPONENT]: DeleteComponentReplacement,
  // An entry's own design: the Design section of every entry's side panel,
  // a template's own designs, and the delete that says what it means.
  [ENTRY_DESIGN_SECTION_COMPONENT]: EntryDesignSection,
  // Where the builder shows a Single's values, in every Single's side panel.
  [SINGLE_SHOWN_ON_SECTION_COMPONENT]: ShownOnSection,
  [TEMPLATE_OWN_DESIGNS_COMPONENT]: TemplateOwnDesigns,
  [TEMPLATE_DESIGN_DETAILS_COMPONENT]: TemplateDesignDetails,
  [TEMPLATE_DELETE_COMPONENT]: TemplateDeleteAction,
  // The template's address, editable under the routing permission.
  [TEMPLATE_ADDRESS_FIELD_PATH]: TemplateAddressField,
  // A header & footer's Header and Footer pickers, over its stored rows.
  [LAYOUT_AREAS_FIELD_PATH]: LayoutAreasField,
  // A saved section's size, by the save dialog's names.
  [SAVED_SECTION_SIZE_FIELD_PATH]: SavedSectionSizeField,
  // The template's collection, by its name.
  [TEMPLATE_COLLECTION_FIELD_PATH]: TemplateCollectionField,
  // Each row's "Used on" on the Components and Collection templates lists.
  [COMPONENT_USED_ON_CELL_COMPONENT]: ComponentUsedOnCell,
  [TEMPLATE_USED_ON_CELL_COMPONENT]: TemplateUsedOnCell,
  // The Components list's tabs, its "New ▾", its "Site default" mark, and a
  // component's "Use as".
  [COMPONENT_USE_AS_TABS_COMPONENT]: ComponentUseAsTabs,
  [NEW_COMPONENT_MENU_COMPONENT]: NewComponentMenu,
  [SITE_DEFAULT_MARK_CELL_COMPONENT]: SiteDefaultMark,
  [USE_AS_FIELD_PATH]: UseAsField,
  // The Pages list's homepage badge and "Set as homepage…".
  [HOMEPAGE_BADGE_CELL_COMPONENT]: HomepageBadgeCell,
  [SET_HOMEPAGE_ROW_ACTION_COMPONENT]: SetHomepageRowAction,
};

// Eager registration on module load.
registerComponents(COMPONENTS);

// The publish question in "Choose what to publish…", asked once for each
// document with a blocks field, drawn or not. Light: its section is fetched
// when first drawn.
registerFieldTypeCompanion(BLOCKS_TYPE, PublishOfferCompanion);
// The design changes waiting, offered before a publish of any document with a
// blocks field, once, whichever view of it is open.
registerFieldTypeCompanion(BLOCKS_TYPE, DesignChangesOffer);
// "Export" on the Components, Patterns and Layouts lists.
registerExportActions();
// "Delete component…" on the component store's list is registered by the
// list's own tools, under the slug the site resolved.

// The Design column on the lists of collections that have a template.
registerEntryDesignColumn();

// The libraries' Used on column, right after each row's name.
registerUsedOnColumnPlace();

// Opened straight at the builder's address: its code and its start-up read
// are asked for now, as the admin loads, rather than once it is drawn.
startBuilderOpen(typeof window === "undefined" ? undefined : window.location, {
  preload: () => preloadPart(PageBuilderView),
  startReads: async ({ locale, onCollection }) => {
    const { startEarlyBuilderOpeningReads } = await import(
      "./editor/mount/builder-startup"
    );
    startEarlyBuilderOpeningReads(locale, onCollection);
  },
});

export {
  BindingsToFixCard,
  BindingsToFixPage,
  BlocksField,
  ComponentListTools,
  ComponentStoreDeleteHost,
  ComponentUsedOnCell,
  ComponentUseAsTabs,
  CopyMarkCell,
  DeleteComponentReplacement,
  EntryDesignSection,
  FontsPage,
  HomepageBadgeCell,
  LayoutAreasField,
  LayoutListTools,
  LinkedMarkCell,
  NewComponentMenu,
  NewPageCreateDialog,
  PageBuilderOverview,
  PageBuilderSettingsPage,
  PageBuilderView,
  RemoveLayoutToolbarSlot,
  SavedSectionSizeField,
  SetBuilderView,
  SetHomepageRowAction,
  ShownOnSection,
  SiteDefaultMark,
  TemplateAddressField,
  TemplateCollectionField,
  TemplateDeleteAction,
  TemplateDesignDetails,
  TemplateOwnDesigns,
  TemplateUsedOnCell,
  TransferImport,
  UseAsField,
};
/**
 * Called by the app's generated component map to hand the editor the block
 * modules plugins declared (`editorEntry`, `editor.component`). Not for a
 * plugin to call: the map is what knows every declared path.
 */
export { registerBlockEditorModules } from "./block-editor-modules";
// The card's data, named so an app's generated component map, which holds the
// registered card, can name its props when the app emits declarations.
export type { BindingsToFixCardData } from "./bindings-report/BindingsToFixCard";
export type { BlockEditorModules } from "./block-editor-modules";
export type { BlocksFieldProps } from "./BlocksField";
// The Components list's tabs, "Site default" mark and "Use as" props, named
// so an app's generated component map, which holds them, can name them when
// the app emits declarations.
export type { ComponentUseAsTabsProps } from "./components-list/ComponentUseAsTabs";
export type { NewComponentMenuProps } from "./components-list/NewComponentMenu";
export type { SiteDefaultMarkProps } from "./components-list/SiteDefaultMark";
export type { UseAsFieldProps } from "./components-list/UseAsField";
// The libraries' "Used on" cells' props, named the same way.
export type { UsedOnCellProps } from "./library-lists/UsedOnCell";
// The Pages list's homepage cell and row action props, named so an app's
// generated component map, which holds both registered parts, can name them
// when the app emits declarations.
export type {
  HomepageBadgeCellProps,
  SetHomepageRowActionProps,
} from "./home-page-list";
