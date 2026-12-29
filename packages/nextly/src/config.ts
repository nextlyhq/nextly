/**
 * Config Entry Point
 *
 * This entry point exports only config-related utilities that don't
 * depend on Next.js or other heavy dependencies. It's designed to be
 * imported from nextly.config.ts files where we want to avoid pulling
 * in the full nextly package.
 *
 * @module nextly/config
 * @since 1.0.0
 */

// Collection configuration (defineCollection, CollectionConfig, etc.)
export {
  defineCollection,
  type CollectionConfig,
  type CollectionLabels,
  type CollectionAdminOptions,
  type CollectionPagination,
  type CollectionAccessControl,
  type CollectionHooks,
  type CustomEndpoint,
  type HttpMethod,
  type HookHandler,
} from "./collections/config/define-collection";
export type { CollectionFilesConfig } from "./collections/config/collection-files";
export type {
  PreviewViewport,
  PreviewViewportsDeclaration,
} from "./domains/collections/services/preview-viewports";
// What a collection's read rule may answer: a filter typed by its fields.
export type {
  CollectionFilterRule,
  CollectionFilterRuleInput,
  CollectionRuleAnswer,
  CollectionRuleFilter,
  UntypedRuleFilter,
} from "./shared/types/rule-filter";

// The context a FIELD-level hook is handed. `FieldHooks` is already public
// through the field types below, so the handler it is declared with is too.
export type { FieldHookContext, FieldHookHandler } from "./hooks/types";

// Single configuration (defineSingle, SingleConfig, etc.)
export {
  defineSingle,
  type SingleConfig,
  type SingleLabel,
  type SingleAdminOptions,
  type SingleAccessControl,
  type SingleHooks,
  type SinglePreviewConfig,
} from "./singles/config/define-single";

// Editorial workflows: a workflow defined in code, attached
// to collections and Singles with their `workflow` option. Only modules that
// reach no Node built-in are exported here, so a collection file can import
// them beside `defineCollection`; the definition hash is computed at boot.
export {
  allowsSelfApproval,
  defineWorkflow,
  entersReview,
  isReviewStage,
  MAX_WORKFLOW_NAME_LENGTH,
  primaryStep,
} from "./domains/workflows/define-workflow";
export {
  reviewWorkflow,
  type ReviewWorkflowOptions,
} from "./domains/workflows/preset";
export {
  WORKFLOW_STEP_KINDS,
  type ResolvedWorkflowStep,
  type Workflow,
  type WorkflowInput,
  type WorkflowStage,
  type WorkflowStageName,
  type WorkflowStep,
  type WorkflowStepKind,
  type WorkflowStepName,
} from "./domains/workflows/types";

// Hook types for collection hooks
export type { HookContext } from "./hooks/types";

// Nextly config (defineConfig for nextly.config.ts)
export {
  defineConfig,
  sanitizeConfig,
  type NextlyConfig,
  type SanitizedNextlyConfig,
  type TypeScriptConfig,
  type DatabaseConfig,
  type ExperimentalConfig,
  type RateLimitingConfig,
  type SanitizedRateLimitingConfig,
} from "./collections/config/define-config";

// Multilingual (i18n) config types
export type {
  LocalizationConfig,
  LocaleInput,
  ResolvedLocale,
  SanitizedLocalizationConfig,
} from "./domains/i18n/config/types";

// Field-localization classifiers — shared by storage generation and the admin UI so both
// agree on which fields are translatable vs. shared (the smart per-type defaults live here).
export {
  isFieldLocalized,
  defaultLocalizedForType,
  neverTranslatable,
  resolveLocalizedFieldNames,
} from "./domains/i18n/classify-fields";

// Storage plugin types (for advanced usage)
export type {
  StoragePlugin,
  StoragePluginConfig,
  CollectionStorageConfig,
  CollectionStorageMap,
} from "./storage/types";

// Rate limiting (for custom stores)
export {
  type RateLimitStore,
  type RateLimitRecord,
} from "./middleware/rate-limit";

// Branding helpers (for server-side CSS injection)
export { getBrandingCss } from "./utils/color-utils";

// Component configuration (defineFieldGroup, FieldGroupConfig, etc.)
export {
  defineFieldGroup,
  type FieldGroupConfig,
  type FieldGroupLabel,
  type FieldGroupAdminOptions,
} from "./field-groups/config";

// Field builders and related runtime guards used in collection definitions.
export {
  text,
  textarea,
  richText,
  email,
  password,
  code,
  icon,
  number,
  checkbox,
  date,
  select,
  radio,
  upload,
  relationship,
  array,
  repeater,
  group,
  json,
  fieldGroup,
  chips,
  option,
} from "./collections/fields/helpers";

// The factory a contributed field type is declared through. A value, not a
// type: the block above this one re-exports the field types with `export type`,
// which carries no runtime binding, so a caller would resolve the symbol at
// compile time and find nothing at run time.
export {
  pluginField,
  pluginFieldBrand,
} from "./collections/fields/types/plugin-field";

export {
  isTextField,
  isTextareaField,
  isRichTextField,
  isEmailField,
  isPasswordField,
  isCodeField,
  isIconField,
  isNumberField,
  isCheckboxField,
  isDateField,
  isSelectField,
  isRadioField,
  isUploadField,
  isRelationshipField,
  isRepeaterField,
  isGroupField,
  isJSONField,
  isFieldGroupField,
  isChipsField,
  isDataField,
  hasNestedFields,
  isRelationalField,
} from "./collections/fields/guards";

export type * from "./collections/fields/types";

// The shape a stored icon id must have, as a value: the admin's form checks
// an icon field with the same predicate the server's validators use.
export { isIconIdShape } from "./collections/fields/types/icon";

// Plugin identity and classification. Both modules are import-free, so the
// admin can share the exact implementations the server uses without pulling
// the plugin runtime into a browser bundle. Sharing them is the point: a slug
// derived two ways produces dead links, and a category vocabulary held in two
// places starts accepting values plugins cannot declare.
export {
  PLUGIN_CATEGORIES,
  isPluginCategory,
  type PluginCategory,
} from "./plugins/plugin-categories";
export {
  pluginAdminSlug,
  pluginPageAddress,
  pluginSettingsPageAddress,
} from "./plugins/plugin-slug";
export { UNFRAMED_PAGES_PREFIX } from "./plugins/unframed-pages";
// The Settings addresses core's own pages use, which a plugin's settings
// group may not take: start-up refuses one, and the admin routes none.
export {
  CORE_PAGES_IN_SHARED_GROUPS,
  CORE_SETTINGS_SEGMENTS,
} from "./plugins/settings-segments";
// The eight tints a plugin's tile can take, from the module the declaration's
// format and the plugin's admin config read: import-free, so the admin draws
// exactly the palette a declaration may name. @experimental.
export {
  PLUGIN_TILE_TINTS,
  isPluginTileTint,
  type PluginTileTint,
} from "./plugins/declaration/tints";
// The plugin pages' startup reads the admin layout writes into the prebuilt
// page, and the one rule and bound of the startup request they keep to: the
// layout, the admin's startup request and the route answering it read the
// same answers.
export {
  ADMIN_STARTUP_SCREENS_ELEMENT_ID,
  adminStartupScreensJson,
} from "./plugins/startup-reads";
export { MAX_STARTUP_PATHS } from "./route-handler/startup-path";
// The ids a place contribution's startup reads may name, and their filling:
// the boot check and the admin page that starts the reads fill a path alike.
export {
  fillPlaceStartupPath,
  PLACE_STARTUP_IDS,
} from "./plugins/place-startup-reads";
// The admin places, for the same reason: the catalogue the server checks a
// plugin's contributions against is the one the admin renders them from.
export {
  CORE_ADMIN_PLACES,
  type AdminPlaceId,
  type AdminPlaces,
  type CoreAdminPlaceId,
} from "./plugins/admin-places";
// And the entry-list filters a plugin declares, as the workspace meta sends
// them: the admin offers each one in the list's toolbar.
export type { PluginListFilterDeclaration } from "./plugins/admin-contributions";
// And each place's contributions, as the workspace meta sends them to one
// reader, with the rule language and the one function that answers it, so the
// admin judges a contribution's rule as the server does.
export type {
  AdminContributionsMeta,
  DeliveredAdminContribution,
  DeliveredAdminEntry,
} from "./plugins/admin-contributions-offer";
export {
  rowMatches,
  type RowPredicate,
  type RowPredicateValue,
} from "./plugins/row-predicate";
// And the same for a plugin's HTTP routes, for the same reason and with a
// sharper consequence. `pluginAdminSlug` derived twice produces a dead link;
// this derived twice produces a request to a path nothing serves, which the
// caller sees as an empty answer rather than as an error. The admin needs it
// because a plugin's own UI calling its own route has to address it, and the
// dispatcher is the only thing that knows where that is.
export { pluginRouteFullPath } from "./plugins/routes/route-path";
// Whether two sibling names clash, and whether a field's column is unique, by
// the rules a save refuses by (@experimental). The Builder refuses a move or
// names a copy by them: a copy of either rule would let the outline offer a
// move the save then refuses.
export {
  builderColumnIsUnique,
  siblingNameClash,
  type SiblingClashKind,
  // The column a field's name becomes (@experimental): the Builder matches a rename it made to the
  // columns the save's preview pairs by it, rather than by a copy of the spelling.
  toSnakeCase as fieldColumnName,
  // Whether a field becomes a column of its table, and whether a relationship keeps its links in a
  // junction table instead (@experimental): the Builder holds a name to a column's length only
  // where the field makes one, as the save's field-name rule does, rather than by a copy of the
  // rule that could come to disagree with it.
  fieldProducesColumn,
  usesJunctionTable,
} from "./domains/schema/field-rules";
// The mount travels with the path builder, so a client that resolves a route
// names the same union the server declared it with.
export type { PluginRouteMount } from "./plugins/routes/route-types";

// The VERBS those routes may declare, published beside the path helper and for
// the same reason: the admin's client for calling a plugin route has to know
// which methods exist, and a second list of them is a narrower view that stops
// covering the wider one the moment a method is added — the plugin declares a
// route the admin cannot call, and nothing fails. A pure string union, so this
// costs the browser nothing.
export type { RouteMethod } from "./plugins/routes/route-types";
// The most rows one request to a declared action's route may name, published
// so the admin holds a bulk action back on a larger selection instead of
// sending a request the route refuses. One number, read by both sides: a copy
// in the admin would stop matching the day the route's limit changes. A plain
// constant from a module with no runtime imports, so it costs the browser
// nothing.
export { MAX_ACTION_ROWS } from "./plugins/routes/route-types";

// And what may travel as one of those routes' bodies. Published here for the
// same reason: the admin's client serialises with `JSON.stringify`, so a value
// outside this set is not sent as written — a `Date` becomes a string, a `Map`
// or `FormData` becomes `{}`, a function is dropped, a bigint throws. Stating
// the set makes the compiler refuse those where the author can still see what
// they meant.
export type { JsonValue } from "./plugins/admin-contributions";

// And what a plugin route may have to say about a write that already
// committed. Published here for the same reason the two above are: a plugin
// route reporting a post-commit hook failure and the plugin UI reading that
// report are two halves of one package, and only one of them may load the
// framework. Without a shared name the browser half either restates the shape
// -- a second definition that drifts the first time a field is added -- or
// types the field as `unknown` and stops being able to say anything about it.
// A pure interface of strings, so this costs the browser nothing.
export type { HookWarning } from "./hooks/side-effect-warnings";

// The admin panel reads its widget types from this subpath rather than the
// root, and that is the load-bearing part. The admin's tsconfig maps the bare
// `nextly` specifier to `../nextly/src`, so importing from `"nextly"` shadows
// the package exports and pulls core's whole source tree in behind internal
// `@nextly/*` aliases that project does not declare. `nextly/config` is not
// covered by that mapping, so it resolves through the export map to the built
// declaration bundle the way any consumer's would.
//
// Types only: `export type` carries no runtime binding, so nothing here adds a
// byte to the config entry point's bundle.
export type {
  ComponentPath,
  HeaderButtonId,
  // The document-action overrides a plugin publishes, which the admin draws.
  OverridableDocumentAction,
  PluginDocumentActionOverride,
  // An entry's hold on a built-in action, as a plugin's route answers it.
  PluginActionHold,
  PluginActionHoldsAnswer,
} from "./plugins/admin-contributions";
// And the list those actions are, a value: the admin holds every one of them
// while it cannot yet tell whether a plugin overrides it. The module imports
// types only, so this adds the list and nothing behind it. With it, the query
// parameter an action holds read names its ids in, one spelling for the
// admin that asks and the plugin that answers.
export {
  ACTION_HOLDS_IDS_PARAM,
  OVERRIDABLE_DOCUMENT_ACTIONS,
} from "./plugins/admin-contributions";
//
// Taken from the leaf modules rather than from `domains/widgets/index.ts`: that
// barrel also carries `executeWidgetQuery`, and through it the Direct API, which
// is exactly the weight this entry point exists to keep out of a
// `nextly.config.ts`.
//
// A widget is declared with `defineWidget`, never written as the shape the
// registry publishes, so that shape has no name here: the admin reads it as
// `nextly/widget-result`'s `PublishedWidget`, the wire type for it.
export type { WidgetSetting } from "./domains/widgets/definition";
// The workspace payload's `widgetSources`, read off the wire as it is
// serialized, for the same reason. A type only, so it carries nothing of the
// module that builds it into a `nextly.config.ts`.
export {
  contentFieldFits,
  type PublishedContentSource,
  staleValueTakesDefault,
  startsAtDefault,
  unfitContentField,
} from "./domains/widgets/published-content-source";
// The lifecycle pair a published widget carries. A
// leaf with no imports of its own, so it costs a `nextly.config.ts` nothing,
// and without it the two fields have types no config author can write down.
export {
  WIDGET_LIFECYCLES,
  WIDGET_CONDITIONS,
  type WidgetLifecycle,
  type WidgetCondition,
} from "./domains/widgets/lifecycle";
/**
 * The setup steps the setup card's `load` answers, for the card that draws
 * them: the admin names each kind of step, and restating the shapes there would
 * be a second answer to the host's.
 *
 * @experimental The card is new, and these shapes may change before it settles.
 */
export {
  SETUP_SKIPPABLE_KINDS,
  SETUP_STEP_KINDS,
  drawnSetup,
  isSkippableKind,
  setupAllSet,
  stepCounted,
  stepFinished,
  talliedSetup,
  type EmailSetupStep,
  type SampleRoute,
  type SampleRun,
  type SampleSetupStep,
  type SetupAnswer,
  type SetupCardData,
  type SetupSingle,
  type SetupStep,
  type SetupStepKind,
  type SetupStepStatus,
  type SkippableSetupStepKind,
  type StorageSetupStep,
  type StyleSetupStep,
} from "./domains/widgets/setup-steps";
export type {
  SourcelessWidgetQuery,
  TimeseriesRange,
  WidgetQuery,
} from "./domains/widgets/query";
/*
 * The admin applies a reader's stored settings to the query it composes, so the
 * rule that decides which setting drives which knob is exported rather than
 * restated there — one implementation of a question two layers ask.
 */
export {
  applyWidgetSettings,
  effectiveWidgetSettings,
  // How many fields a Fields setting may choose: the settings sheet stops at it.
  MAX_CHOSEN_FIELDS,
  // How many settings a widget may mark quick: the card's header draws the first it can.
  MAX_QUICK_SETTINGS,
  naturalGroupBy,
  resolveWidgetSettings,
  // The rule a stored value is read back by, asked before it is kept: the
  // settings sheet holds a setting's own editor to it on Done.
  settingValueProblem,
  type AppliedQuery,
} from "./domains/widgets/settings";
// Whether a link a plugin wrote stays inside the admin: asked at startup and
// again by the admin before it draws the link, so both read this one rule.
export { isAdminRelativePath } from "./domains/widgets/admin-path";
// The admin's robots directives, for its layout's metadata and the admin's own
// fallback tag.
export {
  ADMIN_BRANDING_ELEMENT_ID,
  ADMIN_ROBOTS,
  adminBrandingJson,
  adminMetadata,
  adminMetadataFor,
  type AdminPageBranding,
} from "./domains/admin-metadata";
// The settings the sheet draws beyond field configs (a collection, and a
// filter, sort or grouping over it), and the union every rule reads, so the
// admin's controls and reset are typed by core's vocabulary, not a copy of it.
export type {
  AnyWidgetSetting,
  ContentSetting,
  KnobContext,
  KnobField,
  KnobSource,
} from "./domains/widgets/settings";
// Which field NAMES an entry. The admin draws a column with it, the activity
// feed labels a row with it, and the dashboard's generated list widgets pick a
// row label with it -- so it is one answer here rather than one per consumer.
// `readableTitleText` is the VALUE half of the same question and travels with
// it: which field names an entry and whether that field's value can name one
// are decided together, and answering the second per consumer is how three
// spellings of it came to disagree about whitespace, numbers and bigints.
export {
  COMMON_TITLE_FIELDS,
  entryTitleField,
  readableTitleText,
} from "./domains/collections/entry-title";
// The value a copy is given where its source's would collide ("X (Copy)",
// "X (Copy 2)", ...): the one spelling a duplicate and a plugin naming a copy
// share, so a second copy never collides with the first.
export {
  copyValue,
  firstFreeCopyValue,
} from "./domains/collections/copy-value";
// Which of a Single's `title` and `slug` are its author's own fields rather
// than the ones Nextly keeps beside every Single, read from its definition as
// the admin's editor and the save path read it, so a plugin naming a Single's
// page tells the two apart by the same rule rather than a second one.
export { ownIdentityFieldNames } from "./collections/config/declared-config";
// A VALUE, and the only one in this block. The admin batches a dashboard's
// widgets into requests `POST /api/dashboard/query` will accept, so it needs the
// number that endpoint refuses above -- and a second copy of it on the client
// would send a batch the server rejects the day the two diverged. Its module has
// no imports, so taking it here costs a `nextly.config.ts` nothing.
export { MAX_QUERIES_PER_REQUEST } from "./domains/widgets/batch-limit";
// Also a VALUE, and for the same reason. The layout endpoint refuses a
// submission carrying more placements than this, so the editor has to know the
// number to stop a reader building an arrangement that can never be saved --
// and a second copy of it on the client is a second answer that drifts.
// From the import-free `layout-limits.ts`, not `layout.ts`: that module
// imports `node:crypto`, and this entry is published as safe for a browser.
export { MAX_PLACEMENTS } from "./domains/widgets/layout-limits";
// The most a reader's own title for a card may hold, which the layout write
// refuses past: the settings panel bounds its Title field by the same number,
// so a title it lets a reader type is one the write accepts.
export { MAX_CARD_TITLE_LENGTH } from "./domains/widgets/layout-limits";
// The endpoint's own size check, so the editor can trim a save to what the
// endpoint accepts by bytes as well as by count. From `layout-payload.ts`,
// which reaches only `layout-limits.ts`, for the reason above.
export {
  MAX_LAYOUT_BYTES,
  layoutSizeProblem,
} from "./domains/widgets/layout-payload";
// A text's length in characters, as the layout write counts a note against its
// bound, so the settings sheet counts it the same way. Import-free.
export { textLength } from "./shared/text-length";
// The one size vocabulary a dashboard declares, stores and draws: `{ w, h }`
// on a grid of twelve columns, a declaration's bounds, and the functions that
// fill a missing end and hold a size inside its bounds. The admin sizes,
// clamps and offers sizes through these rather than restating them, so the
// grid cannot judge a size one way and the server another. `grid-size.ts`
// imports nothing, so this entry stays safe for a browser.
export {
  GRID_COLUMNS,
  MAX_GRID_ROWS,
  MIN_GRID_ROWS,
  clampSize,
  isGridSize,
  narrowedSizeBounds,
  sizeBounds,
  sizeDeclarationProblems,
  sizeWithinBounds,
  type GridSize,
  type WidgetSizeBounds,
  type WidgetSizeDeclaration,
} from "./domains/widgets/grid-size";
// The size a contributed widget that states none is drawn at, the same answer
// the server's summary reads. Imports only a type.
export { UNSTATED_WIDGET_SIZE } from "./domains/widgets/unstated-size";
// The row count a widget query runs at, its one rule, and the most rows a card
// draws. The admin decides a card's rows from them before any data arrives, so
// it asks the validator's own question. From `query-limits.ts`, which has no
// imports.
export {
  DEFAULT_WIDGET_LIMIT,
  MAX_WIDGET_LIMIT,
  MAX_WIDGET_ROWS,
  LIST_DENSITIES,
  type ListDensity,
  effectiveWidgetLimit,
  listEntries,
} from "./domains/widgets/query-limits";
// The VALUE as well as the type. A widget result names each column's kind, and
// the admin has to decide which kinds it can present -- deriving that from this
// tuple is what stops the browser silently erasing a kind core has started to
// emit. `sources.ts` reaches only `NextlyError` and an import-free helper, so
// publishing it on this client-safe surface pulls no server code after it.
export { WIDGET_SOURCE_FIELD_TYPES } from "./domains/widgets/sources";
// The interval vocabulary, on this client-safe surface for the same reason the
// field types are: the admin has to label a timeline's axis and decide it can
// draw the width it was handed, and re-listing the intervals in the browser is
// a second copy that agrees on the day it is written.
//
// Taken from `timeseries-interval`, which carries no database import. The
// expression builder beside it reaches Drizzle, and exporting the vocabulary
// from THERE put `drizzle-orm` in the admin's browser bundle -- refused by
// `client-bundle-boundary.test.ts`, which is why the two are separate modules.
export {
  isTimeseriesInterval,
  TIMESERIES_INTERVALS,
} from "./domains/collections/query/timeseries-interval";
export type { TimeseriesInterval } from "./domains/collections/query/timeseries-interval";
export type {
  WidgetFieldChoice,
  WidgetOp,
  WidgetSourceField,
  WidgetSourceFieldType,
  WidgetSourceKind,
} from "./domains/widgets/sources";

// A code-first `preview.url` built from a `{field}` path. Exported because a
// package that ships a collection in code — the page builder's `pages`, say —
// can only express its preview as a function, while the path is what its host
// naturally configures. Sharing the one substitution rule keeps a template and
// a function from drifting into two different addresses for the same entry.
export { previewUrlFromTemplate } from "./domains/collections/services/preview-url-resolver";

// The web font formats, for the same reason MAX_QUERIES_PER_REQUEST is here: a
// second copy on the client is a copy that drifts. The admin dropzone decides
// in the BROWSER what a person may drag, before any request exists, so a format
// this server accepts and that map omits is one nobody can upload — and one the
// map admits and the server refuses is a rejection an author only sees after
// the upload. Its module has no imports, so taking it here costs a
// `nextly.config.ts` nothing.
export {
  WEB_FONT_FORMATS,
  WEB_FONT_MIME_TYPES,
  webFontMimeFromFilename,
} from "./services/upload-validation/web-fonts";
// The formats an upload may carry, with the suffixes they wear on disk. The
// admin's dropzone decides in the BROWSER what may be dragged, and a list of
// its own drifts from this one — which is how a picker comes to advertise a
// format the server refuses and refuse one the server accepts.
export {
  DEFAULT_ACCEPTED_FORMATS,
  DEFAULT_ALLOWED_MIME_TYPES,
} from "./services/upload-validation/mime";
export type { AcceptedFormat } from "./services/upload-validation/mime";
// The most media items one delete may name: the admin refuses a larger
// selection before asking, from the number the endpoint enforces.
export { MEDIA_DELETE_LIMIT } from "./domains/media/media-delete-limit";
// The most collections one delete may name: the admin's collections list stops
// a selection there, from the number the endpoint enforces.
export { COLLECTION_DELETE_LIMIT } from "./domains/collections/collection-delete-limit";
export type { WebFontFormat } from "./services/upload-validation/web-fonts";

// The API-key authorization policy. Exported here so the admin's route guards
// and controls derive from the same declaration the endpoints enforce, rather
// than restating the action-or-update umbrella a second time.
export {
  API_KEY_RESOURCE,
  API_KEY_ACTION_POLICY,
  apiKeyPermissionsFor,
  apiKeyPermissionSlugsFor,
  type ApiKeyOperation,
} from "./domains/auth/api-key-policy";

// The Schema Builder's field-name rule, for the same reason the upload formats
// are here: the admin checks a name in the BROWSER as it is typed, and a copy of
// the rule kept there agrees with the save until one of them changes. The save
// refuses a name through this function, so the panel accepts exactly what the
// save takes. Its module reaches no database code.
export {
  fieldNameProblem,
  type FieldNamePlace,
  type FieldNameProblem,
  type FieldNameProblemKind,
  type FieldNameSurface,
} from "./domains/dynamic-collections/field-name-rule";
