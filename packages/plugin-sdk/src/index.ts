/**
 * @nextlyhq/plugin-sdk — the public, author-facing plugin surface (D43).
 *
 * This package IS the stability boundary (D40). Each export below carries a
 * `@public` or `@experimental` tag per the **stability ladder** (D55): a surface
 * graduates to `@public` only once a first-party plugin has exercised it in
 * production. The authoritative ledger — plus the semver guarantee and the
 * deprecation policy — lives in `STABILITY.md` next to this file.
 *
 * `@public` here means: breaking it is a Nextly major (D40), governed by the
 * deprecation policy. `@experimental` means: no compatibility guarantee yet.
 *
 * @packageDocumentation
 */

import type {
  PluginContext,
  AITaskDeclaration,
  AITaskShape,
  PluginAuditDeclaration,
  PluginOperationDefinition,
  StandardSchema,
} from "nextly";

/** @public The plugin entry point — wraps a definition for `defineConfig({ plugins })`. */
export { definePlugin } from "nextly";

/**
 * @experimental The page-metadata contract, for the one plugin that works out
 * every page's head. Intended to become stable once `@nextlyhq/plugin-seo`
 * has exercised it.
 *
 * A plugin provides it by declaring the `"page-metadata"` capability and
 * contributing its resolver as the `pageMetadata` service:
 *
 * ```ts
 * definePlugin({
 *   provides: ["page-metadata"],
 *   contributes: { services: { pageMetadata: () => resolver } },
 * });
 * ```
 *
 * The route helpers then ask it for every page they serve, with no wiring in
 * the route, and turn its `PageMetadataAnswer` into the page's head. Its
 * `tags` name what the answer depends on, so a change to them refreshes every
 * page. Boot refuses a second provider, and a provider without the service.
 * `PageStructuredDataHints` (with `PageListItem` and `PageQuestion`) is what
 * a route says about its page for its structured data, handed in as
 * `input.structuredDataHints`; experimental with the rest of the contract,
 * and intended to become stable with it. `PageRobots` (with
 * `PageImagePreview`) is the answer's `robots`: whether the page is listed,
 * and Google's controls over how it is shown; experimental with the
 * contract too. `PageArticle` is the answer's `social.article`: an
 * article's dates, authors and tags for its card; experimental with the
 * contract too. `PageRelatedRequest` is one entry of what the resolver's
 * `related` asks core to read for a page, and `PageRelatedEntries` what it is
 * handed back as `input.related`; experimental with the contract too.
 * Type-only, so importing it pulls no runtime into the plugin.
 */
export type {
  PageArticle,
  PageMetadataAnswer,
  PageMetadataImage,
  PageImagePreview,
  PageMetadataInput,
  PageMetadataResolver,
  PageMetadataSource,
  PageMetadataValues,
  PageListItem,
  PageQuestion,
  PageRelatedEntries,
  PageRelatedRequest,
  PageRobots,
  PageStructuredDataHints,
} from "nextly/runtime";

/**
 * @experimental `defineWidget` — declares a dashboard widget once: its
 * settings, its data, its size and how it draws. A widget drawn by its own
 * component is handed `WidgetProps<typeof widget>`; the types are here and in
 * `./widgets`. Its `size` is a `WidgetSizeDeclaration` of `GridSize`s, `{ w, h }`
 * on a grid twelve columns wide, the one way a card's size is stated. The
 * types its other fields are written in (`view`, `access` and its
 * `WidgetAccessGate`, `preview`, `summary`) come from here too, and so do
 * `WidgetInterval` and `WidgetRange`, a series read's interval and range, so
 * an author annotating one imports it from where `defineWidget` came from.
 * `WidgetLoadSize` is the `size` a `load` is handed: the card's `{ w, h }` and
 * its tier, the shape `WidgetRenderSize` hands its component.
 * `WidgetSummaryCount` is what a `summary.count` answers: a number, or
 * `{ count, atLeast }` for a floor the header shows as "N+".
 */
export { defineWidget } from "nextly";
/**
 * @experimental `setting` and `option` — a widget's settings, written with the
 * collections' field builders: `setting.select({ label, options: [option("US
 * dollar", "usd")], defaultValue: "usd" })` takes the config `select()` takes
 * in a collection, less the `name` the setting's key gives, with a `label`
 * required. Beside them, the dashboard's pickers: `setting.collection`,
 * `setting.fieldOf`, `setting.dateRange` and the list card's `filter`,
 * `sort`, `groupBy` and `fields`. `option` is the collections' own.
 */
export { option, setting } from "nextly";
/**
 * @experimental `currentSiteOrigin()`: the site's own origin while a request is
 * handled, for judging what the request writes, such as which URLs are the
 * site's own: the configured address, else the request's address where it
 * is known, else, with no request, Vercel's production address; `null` when
 * none is. A forged `Host`, or a forwarded one the site doesn't trust, is
 * never the site's own. Intended to be stable once the address rule is.
 */
export { currentSiteOrigin } from "nextly";
/**
 * @experimental `slugLettersOf(collection)`: which letters a collection's new
 * addresses keep, `"any"` (every script's) or `"latin"` where its
 * `db.slugLetters` says so, so a plugin making an address from a title makes
 * it by the collection's own rule, as core does. Server-side: it reads the
 * collections the site started with. Intended to be stable once addresses in
 * every script are.
 */
export { slugLettersOf } from "nextly";
/**
 * @experimental `SettingEditorProps`: what a setting's own editor is handed,
 * the component its `editor: { component }` names, drawn in the card's
 * settings sheet in place of the setting's own field.
 */
export type {
  CoreView,
  GridSize,
  SettingEditorProps,
  WidgetAccess,
  WidgetAccessGate,
  WidgetData,
  WidgetInterval,
  WidgetLoadSize,
  WidgetPreviewCase,
  WidgetProps,
  WidgetRange,
  WidgetRenderSize,
  WidgetSizeDeclaration,
  WidgetSummary,
  WidgetSummaryCount,
  WidgetView,
} from "nextly";
/**
 * The types a plugin's widget code is written in, intended to stay as they
 * are: `AnyWidget`, any widget `defineWidget` made, for a function that
 * returns one or a list that holds several; `WidgetReadServices`, the reads a
 * widget's `load`, `shows` and `summary.count` are handed, already bound to
 * the person asking, for a helper those functions share. Types only, core's
 * own, so a plugin names them from here rather than from `nextly`.
 */
export type { AnyWidget, WidgetReadServices } from "nextly";

/**
 * @experimental The number and change formatters a dashboard card's figures are
 * written with, and the colour a chart slot is drawn in, for a widget's own view
 * and for server code alike:
 *
 * - `formatWidgetNumber`: a count, total or chart value, as drawn ("1.2k" at a
 *   small tier, "2,000+" for a floor) and as heard ("2,000 or more").
 * - `formatWidgetChange`: a change against an earlier period, with its arrow
 *   and sign, never its colour alone.
 * - `widgetChartColour`: the token a chart slot is drawn in
 *   (`var(--nx-chart-N)`), the five colours core's charts use in light and dark.
 *
 * Here, at the server-safe root, rather than beside the kit's components in
 * `./admin`: every module of the admin is a client module, which a Server
 * Component cannot call. Each is `@nextlyhq/ui`'s own, from its server-safe
 * entries, so a figure reads the same wherever it is written. The locale is
 * the `locale` option's, `en-US` when none is given.
 */
export {
  chartColour as widgetChartColour,
  formatChange as formatWidgetChange,
  formatCount as formatWidgetNumber,
  type ChartSlot as WidgetChartSlot,
} from "@nextlyhq/ui/format";

/**
 * @experimental `rowsThatFit(size, { density })` — how many list rows a card of
 * `size` draws at a density (`"default"` or `"compact"`): its body's height
 * over one row's, in whole rows, at most ten. A widget's `load` reads it from
 * the `size` it is handed, to ask for no more rows than its card shows. Core's
 * own, the formula its list cards are drawn by, and at this server-safe root
 * beside the formatters for the reason they are: a `load` runs on the server.
 */
export { rowsThatFit } from "nextly";
/**
 * @experimental `listEntries(limit)` — how many rows a list card loads and shows
 * for its "Number of entries" setting (`limit`): the setting, five where it is
 * missing, at most `MAX_WIDGET_ROWS` (twenty), the most that setting may offer.
 * A card is as tall as its content, so a list's length is its reader's choice,
 * not its size: a widget's `load` asks `listEntries(settings.limit)` rows, with
 * `total: true` so the card's footer can say "View all (N)" when there are more.
 */
export { listEntries, MAX_WIDGET_ROWS } from "nextly";

/**
 * @experimental `defineAttentionItem` — declares one line of the Needs
 * attention card, which a plugin lists under `contributes.dashboard.attention`:
 * a label, optionally a one-line reason, a count taken as the person asking,
 * and where it leads. Who sees it
 * is a permission, or the collections it counts. `AttentionItem` and
 * `AttentionCount` are the types it is written in.
 */
export { defineAttentionItem } from "nextly";
export type { AttentionCount, AttentionItem } from "nextly";
/**
 * `MAX_ATTENTION_ITEMS_PER_PLUGIN` — the most Needs attention items one plugin
 * may declare; startup refuses a plugin that declares more. Published so a
 * plugin with a line per something it reads builds no more than this, rather
 * than restating the number. Intended to be stable: core's own bound, which
 * changes only with a release that says so.
 */
export { MAX_ATTENTION_ITEMS_PER_PLUGIN } from "nextly";

/**
 * @experimental `collectionDraftSplit` — whether a collection stores a working
 *   draft beside its published row.
 *
 * A plugin storing anything per published/draft has to know, and cannot work it
 * out: the split resolves from five conditions together, and `status: true` —
 * the flag that looks like the answer — is true for collections that keep no
 * draft at all. A plugin that guesses writes records against a document which
 * does not exist, and nothing downstream can tell them from real ones.
 *
 * Takes the collection AS AUTHORED, so `versions: true` and `{ drafts: true }`
 * both work. The reason travels with the verdict, so a caller can say WHY a
 * collection it expected to draft does not.
 *
 * Re-exported here because this is the only surface a plugin may depend on.
 * Reaching into `nextly` for it would work and would be a plugin depending on
 * core's layout rather than on a contract.
 */
export { collectionDraftSplit } from "nextly";
/**
 * @experimental `AuthoredDraftSplitCollection` is the collection shape the
 *   question accepts, and `DraftSplitEligibility` / `DraftSplitDisabledReason`
 *   are the verdict it answers with. Tagged on their own declaration: a release
 *   tag applies to the declaration it precedes, so the block above classifies
 *   the function alone and these three would otherwise be published untagged.
 */
export type {
  AuthoredDraftSplitCollection,
  DraftSplitEligibility,
  DraftSplitDisabledReason,
} from "nextly";

/**
 * @experimental `resolvedCollectionDraftSplit` — the same question, asked of a
 *   collection the SCHEMA BUILDER created.
 *
 * A Builder collection is not authored config. It lives in the dynamic registry,
 * which stores `versions` already resolved, so `collectionDraftSplit` above is
 * the one shape it can never take — the checker rejects it, and untyped code
 * gets `false` for a collection whose drafts are ON, because nothing named
 * `drafts.enabled` is there to read. A plugin reaching a Builder collection
 * through `ctx.services.collections.getCollection` holds a record for this one.
 *
 * Which to call is decided by where the collection CAME FROM, not by inspecting
 * it: the two inputs overlap in neither direction, and a runtime check that
 * tried to tell them apart would misread the boolean shorthand and fail
 * silently in the direction that disables drafts.
 *
 * That record is not DECLARED as one, which is why `resolvedCollectionView`
 * below exists: `getCollection` returns `Collection`, whose fields live under
 * `schemaDefinition` and which promises no root-level `status` or `versions`,
 * so its result is not assignable here however faithfully the object carries
 * them. Project it rather than asserting it.
 */
export { resolvedCollectionDraftSplit } from "nextly";
/**
 * @experimental `ResolvedDraftSplitCollection` is the registry-shaped input
 *   `resolvedCollectionDraftSplit` accepts. Tagged on its own declaration: a
 *   release tag applies to the declaration it precedes.
 */
export type { ResolvedDraftSplitCollection } from "nextly";
/**
 * @experimental `resolvedCollectionView` — a registry record, projected onto
 *   the shape above.
 *
 * Published rather than left to each plugin. The projection is the only way to
 * get from the documented producer to the documented consumer without an
 * assertion, so every plugin needing the question would otherwise write it, and
 * a projection restated per caller drifts from the type it feeds while all of
 * them still compile. It reads every property as unknown and checks it, which
 * is the honest handling of a value whose declared type under-states it.
 */
export { resolvedCollectionView } from "nextly";

/**
 * Plugin identity and classification.
 * @experimental `PLUGIN_CATEGORIES` and `isPluginCategory` enumerate and narrow
 *   the vocabulary `category` accepts; `pluginAdminSlug` derives the identifier
 *   the admin addresses a plugin by (`"@acme/p"` → `"acme-p"`), which is the
 *   same derivation the admin routes on. No first-party plugin consumes them
 *   yet (D55).
 */
export { PLUGIN_CATEGORIES, isPluginCategory, pluginAdminSlug } from "nextly";

/**
 * The AI settings summary's schema: the one shape Nextly reads the summary
 * of the plugin that provides AI with, for that plugin to declare as its
 * settings operation's output, so the two never drift apart.
 *
 * @experimental Intended to be stable once the AI contract is; until then
 *   its fields may change.
 */
export { AI_SETTINGS_SUMMARY_SCHEMA } from "nextly";

/**
 * A plugin package's declaration: what the plugin needs, said in the `nextly`
 * key of its package.json so it can be read before any of its code runs.
 * `PluginPackageDeclaration` is its type and
 * `pluginPackageDeclarationJsonSchema()` its JSON Schema.
 * `checkPluginPackageDeclaration(manifest, plugin)` compares it with the
 * plugin's own definition and returns each difference in plain words, so a
 * plugin's suite reads its package.json, parses it, and asserts
 * `checkPluginPackageDeclaration(manifest, myPlugin())` is empty: it cannot
 * then be published with a declaration that disagrees with its code. The
 * Plugin start's `src/declaration.test.ts` is a complete example. (No import
 * lines here: the root entry's import guard reads them in comments too.)
 *
 * @experimental Intended to be stable once Nextly's own plugins are added
 *   through the declaration in a release; until then the format may change,
 *   and a change is a new format number.
 */
export {
  PLUGIN_DATABASE_KINDS,
  PLUGIN_PACKAGE_DECLARATION_FORMAT,
  checkPluginPackageDeclaration,
  pluginPackageDeclarationJsonSchema,
  readPluginPackageDeclaration,
  type CheckPluginPackageDeclarationOptions,
  type PluginContentTarget,
  type PluginDatabaseKind,
  type PluginPackageDeclaration,
  type PluginPackageDeclarationReading,
  type PluginPackageInstallOption,
  type PluginPackageRegistration,
} from "nextly";

/**
 * Where a plugin's setup lives, and how the running plugin reports how far
 * along it is: `admin.setup` names its setup page and one of its own `GET`
 * routes, and that route answers `pluginSetupProgress(steps)`, `{ done,
 * total }`. The Plugins screen reads the route with its own permission and
 * points to the setup page while setup is unfinished.
 *
 * @experimental New with plugin installs; intended to be stable once the
 *   Plugins screen draws it in a release.
 */
export {
  pluginSetupProgress,
  type PluginAdminSetup,
  type PluginSetupProgress,
  type PluginSetupStep,
} from "./setup-progress";

/**
 * Which `locale` values are instructions rather than languages.
 * @experimental `isLocaleSelector` — a route that forwards `?locale=` into
 *   `ctx.services` has to tell a visitor's language from the wildcards the
 *   core reads as selectors, and the boundary that refuses those selectors
 *   decides with this same function — so a plugin asks it rather than keeping
 *   a list that agrees with the core's only until one of them gains an entry.
 *   Here because this is the surface a plugin author may import from; the
 *   same symbol on bare `nextly` is not part of the plugin contract. Exercised
 *   by `plugin-form-builder`'s submission redirect; graduates per D55 once
 *   that ships in a release.
 */
export { isLocaleSelector } from "nextly";

/**
 * Where an entry is served, and what names it, as the core answers both.
 * @experimental `previewUrlFromTemplate` fills a path template such as
 *   `/blog/{slug}` from an entry, the way the admin's preview and page search
 *   do, so a plugin holding or linking an entry's address names the one the
 *   host serves rather than a second spelling of it. `readableTitleText`
 *   answers whether a title field's value can name an entry, and as what
 *   text, the way the admin and the activity feed read it. Intended to be
 *   stable; `plugin-page-builder`'s address claims exercise both, and they
 *   graduate per D55 once that ships in a release.
 */
export { previewUrlFromTemplate, readableTitleText } from "nextly/config";

/**
 * The value a copy of a document is given where its source's would collide.
 * @experimental `firstFreeCopyValue("Spring sale", isTaken)` answers the
 *   first of "Spring sale (Copy)", "Spring sale (Copy 2)", … that `isTaken`
 *   says is free, the same value the core's duplicate gives a required unique
 *   text, so a plugin naming a copy apart from its siblings spells "a copy"
 *   as the core does. `copyValue("Spring sale")` is the first of them, the
 *   title a duplicate gives its copy. Intended to be stable;
 *   `plugin-page-builder`'s template copies exercise both, and they graduate
 *   per D55 once that ships in a release.
 */
export { copyValue, firstFreeCopyValue } from "nextly/config";

/**
 * Whether a Single's own name is its author's.
 * @experimental `ownIdentityFieldNames` answers which of `title` and `slug`
 *   a Single's author declared as fields of their own, read from its
 *   definition as `ctx.config.singles` holds it. The others are Nextly's,
 *   kept beside every Single and filled from its label, so a plugin naming
 *   the Single's page (the SEO plugin's `{Title}`, its llms.txt titles) does
 *   not name it "Blog Page" where the page has a name of its own. A Single
 *   made in the Schema Builder has no definition there, and its identity is
 *   always Nextly's. The same rule the admin's editor and the save path
 *   read. Intended to be stable; `plugin-seo` exercises it, and it graduates
 *   per D55 once that ships in a release.
 */
export { ownIdentityFieldNames } from "nextly/config";

/**
 * @experimental A field's key as the admin's screens word it, where the
 * field carries no label of its own: `humanizeFieldName("membersOnly")` is
 * "Members Only". Core's one humaniser, from a module that imports nothing,
 * so a plugin's server code names a field as the admin does. The same
 * function `./admin` offers a plugin's admin code. `plugin-page-builder`
 * names a template's blocks fields with it.
 */
export { humanizeFieldName } from "nextly/field-label";

/**
 * Which entries have changes waiting to be published.
 * @experimental `PENDING_CHANGE_KEY` — the reserved filter key that keeps,
 *   in a `where` handed to `ctx.services.collections`, only the entries whose
 *   working draft differs from their published row. A plugin that must not
 *   publish someone's unfinished edits as a side effect of its own write asks
 *   the core with this key rather than spelling it, so it names the key the
 *   query layer reads. Held experimental with the other workflow keys until
 *   the dashboard's Needs attention card is complete; `plugin-page-builder`
 *   exercises it when a template delete unlinks its copies.
 */
export { PENDING_CHANGE_KEY } from "nextly/reserved-filter-keys";

/**
 * Core plugin contract types.
 * @public `PluginDefinition`, `PluginContributions`, `PluginContext`,
 *   `PluginPermission`, `PermissionSlug`, `ServiceOpts`, `AuthUser`.
 * @experimental `PluginHookRegistry` — the `ctx.hooks` registration surface is
 *   not yet exercised by a first-party plugin (see STABILITY.md). Phase-2
 *   contribution types — `PluginRole` (D67), `PluginEmailProvider` /
 *   `PluginEmailTemplate` (D65), `PluginSchedule` and the earlier
 *   `ScheduledTask` (deprecated: mapped to a `PluginSchedule` and run, with
 *   a warning, or not run, with a warning saying why) — are also
 *   `@experimental`, as are `PluginFieldCodegen` / `PluginFieldCodegenImport`:
 *   the codegen callbacks are new and unexercised by a first-party plugin.
 *   `PermissionHolding` (a permission's `grantOnCreationToHoldersOf`) is
 *   `@experimental` too.
 */
export type {
  PluginDefinition,
  PluginContributions,
  PluginDeclaration,
  PluginCategory,
  PluginContext,
  PluginHookRegistry,
  PluginPermission,
  PermissionHolding,
  PluginRole,
  PluginEmailProvider,
  PluginEmailTemplate,
  PluginFieldType,
  PluginFieldValidateArgs,
  PluginFieldWrite,
  PluginFieldWriteCaller,
  PluginStoredValue,
  PluginStoredValueTarget,
  PluginFieldInstance,
  PluginFieldIssue,
  PluginFieldValidationResult,
  PluginFieldCodegen,
  PluginFieldCodegenImport,
  PluginSchedule,
  ScheduledTask,
  PluginWebhookEventType,
  PluginTranslations,
  PermissionSlug,
  ServiceOpts,
  AuthUser,
} from "nextly";

/**
 * @experimental The settings a plugin field type declares in
 * `contributes.fieldTypes[].settings`: drawn in the Schema Builder's settings
 * panel for every field of the type and stored in its `pluginOptions`.
 * Experimental with the settings panel they are drawn in.
 */
export type {
  PluginFieldTypeSetting,
  PluginFieldTypeSettingBase,
} from "nextly/field-catalog";

/**
 * The runtime surfaces a plugin receives when it declares them, and the
 * declarations that ask for them.
 * @experimental `PluginSettingsApi` (`ctx.settings`), `PluginCacheApi`
 *   (`ctx.cache`), `PluginAuditApi`
 *   (`ctx.audit`), `PluginAuthApi` and `CompleteLoginOptions` (`ctx.auth`),
 *   `PluginCapabilities` (`capabilities`), `PluginAuditDeclaration`
 *   (`contributes.audit`) and `PluginHookPointDeclaration`
 *   (`contributes.hookPoints`). Held experimental until a first-party plugin
 *   exercises them (see STABILITY.md).
 */
export type {
  PluginSettingsApi,
  PluginCacheApi,
  PluginAuditApi,
  PluginAuthApi,
  CompleteLoginOptions,
  PluginCapabilities,
  PluginAuditDeclaration,
  PluginHookPointDeclaration,
} from "nextly";

/**
 * The parts of a plugin that come only where the app lists it.
 * @experimental `PluginAllowedParts` (`whenAllowed`), one part
 *   (`PluginAllowedPart`: its own capability, contributions and `init`) and
 *   what it may contribute (`PluginAllowedPartContributions`).
 */
export type {
  PluginAllowedPart,
  PluginAllowedPartContributions,
  PluginAllowedParts,
} from "nextly";

/**
 * The passes AI apps hold, for a plugin that opens a door for them.
 * @experimental `AiAppPasses` (`ctx.auth.aiAppPasses`, present only for a
 *   plugin declaring `capabilities.auth.aiAppPasses` that the app lists in
 *   `auth.aiAppPassPlugins`: register its door's
 *   audience, begin a pass on the signed-in person's consent, exchange its
 *   one-use code by the app it is bound to, check an access token for that
 *   audience, renew for that client, revoke by token, end a connection),
 *   what its calls
 *   answer (`AiAppPassResult`, `AiAppPassRefusal`, `AiAppPassHold` for a
 *   refusal that ends nothing, `AiAppConsent`, `AiAppPassTokens`), the pass a checked token belongs to
 *   (`CheckedAiAppPass`) and what its person allowed (`AiAppCeiling`: a level
 *   and, when they named any, the collections). Core keeps every token and
 *   stores only hashes; the plugin holds none. Beside it, `ctx.auth.aiAccess`
 *   answers how the site's AI access stands (`PluginAiAccess`, its level an
 *   `AIAccessLevel`). Held experimental until the AI apps' door is complete
 *   (see STABILITY.md).
 */
export type {
  AIAccessLevel,
  AiAppCeiling,
  AiAppConsent,
  AiAppPasses,
  AiAppPassHold,
  AiAppPassRefusal,
  AiAppPassResult,
  AiAppPassTokens,
  CheckedAiAppPass,
  PluginAiAccess,
} from "nextly";

/**
 * @experimental One kind a plugin writes, as `contributes.audit.kinds` lists
 * it: `{ kind, metadataKeys?, type, label }`, where `type` is the Type the
 * kind's rows are filed under in the activity log and `label` says what the
 * kind is in plain words; or, the older way, `{ kind, metadataKeys? }`, filed
 * under "Data and system" by its raw name. A `type` and a `label` come
 * together or not at all, and once one kind gives them every kind of the
 * plugin must, or the app refuses to start. Read off `PluginAuditDeclaration`
 * itself, so it cannot drift from what core accepts. Additive and
 * experimental with the rest of `contributes.audit`.
 */
export type PluginAuditKindDeclaration =
  PluginAuditDeclaration["kinds"][number];

/**
 * @experimental The Types a plugin's kind may be filed under: `content`,
 * `settings`, `people` (people and access), `security` (sign-ins and
 * security), `agents` (agents and AI access) and `data` (data and system).
 */
export type PluginAuditKindType = NonNullable<
  PluginAuditKindDeclaration["type"]
>;

/**
 * @experimental One filter a plugin adds to the Activity log's agent filter,
 * as `contributes.audit.filters` lists it: `{ name, label, column, choices? }`.
 * It matches one of the columns that record who stood behind a row by
 * equality, and the log's read takes it as `<plugin>.<name>`. Read off
 * `PluginAuditDeclaration` itself, so it cannot drift from what core accepts.
 * Additive and experimental with the rest of `contributes.audit`.
 */
export type PluginAuditFilterDeclaration = NonNullable<
  PluginAuditDeclaration["filters"]
>[number];

/**
 * @experimental The columns a plugin's Activity log filter may match:
 * `agentName`, `credentialId`, `door` and `agentSessionId`.
 */
export type PluginAuditFilterColumn = PluginAuditFilterDeclaration["column"];

/**
 * Private files in a plugin's own collections.
 * @experimental `CollectionFilesConfig`, the `files` option a plugin's
 *   collection may declare as an app's may (`visibility: "private"`,
 *   `accept`, `maxSize`, ...); `PluginFilesApi` (`ctx.files`), present when
 *   the plugin declares such a collection, with `StoreFileInput`,
 *   `StoredFileInfo`, `StoredFileContent` and `PrivateFileStorageInfo`
 *   (what `ctx.files.storageOf` answers). Held experimental until the
 *   private files feature is complete (see STABILITY.md).
 */
export type {
  CollectionFilesConfig,
  PluginFilesApi,
  StoreFileInput,
  StoredFileInfo,
  StoredFileContent,
  PrivateFileStorageInfo,
} from "nextly";

/**
 * Kinds of signed-in person a plugin defines: a shop's customers, a site's
 * members, anyone who signs in without being staff.
 * @experimental `PrincipalKindDefinition` and `PrincipalKindContribution`
 *   (`contributes.principals`) with their attribute and record types;
 *   `PluginRoutePrincipal` (a route's `principal`); `Principal`, the person
 *   core hands to `ctx.principal`;
 *   `PrincipalRef`, a person named by kind and id; `PluginPrincipalsApi`
 *   (`ctx.principals`) and `NextlyPrincipals` (`nextly.principals`), with
 *   their `byId`; `reportDeleted` and its `PrincipalReportOptions`, and
 *   `actorPrincipal` and `targetPrincipal` on `ctx.audit.write`; `RunAsPrincipal`, the `principal` option a collection or
 *   Single operation and a `ctx.services` call run as. Meant to
 *   become stable once the feature is complete (see STABILITY.md).
 */
export type {
  NextlyPrincipals,
  PluginPrincipalsApi,
  PluginRoutePrincipal,
  Principal,
  PrincipalAnswer,
  PrincipalAttributeDescriptors,
  PrincipalAttributes,
  PrincipalAttributesOf,
  PrincipalAttributeType,
  PrincipalAttributeTypeOf,
  PrincipalAttributeValue,
  PrincipalKindContribution,
  PrincipalKindDefinition,
  PrincipalRecord,
  PrincipalRef,
  PrincipalReportOptions,
  RunAsPrincipal,
} from "nextly";

/**
 * Limits a plugin counts on keys it chooses, before the work they guard runs.
 * @experimental `LimitRule` (`contributes.limits`), `PluginLimiter`
 *   (`ctx.limits`) and its entry, reservation, outcome and check types. The
 *   rule kinds and their meaning, `enforce` and the three `count` modes, the
 *   per-entry verdicts, the atomic reservation, the three results with
 *   `unavailable` distinct, `release`, `reset`, `check`, `clientKey`'s forms
 *   and `store.shared` are meant to become stable (see STABILITY.md).
 */
export type {
  AdmittedReservation,
  EntryVerdict,
  LimitCheck,
  LimitEntry,
  LimitOutcome,
  LimitReservation,
  LimitRule,
  LimitTarget,
  PluginLimiter,
} from "nextly";

/**
 * Core's security helpers, lent to a plugin for the people it signs in itself.
 * @experimental `PluginSecurityApi` (`ctx.security`); `PasswordHelper`
 *   (`ctx.security.passwords`) with `PasswordRules`, `PasswordCheck` and
 *   `PasswordTooLongError`; `BreachedPasswordsConfig`, the site's
 *   `security.breachedPasswords`; `OpaqueSecrets` (`ctx.security.opaque`); and
 *   `OneTimeSecrets` (`ctx.security.secrets`) with `SecretData` and
 *   `TxOption`. Held experimental until a first-party plugin signs people in
 *   with them (see STABILITY.md). `KeyedDigests` (`ctx.security.digests`),
 *   keyed one-way digests under the plugin's own key that survive a secret
 *   rotation, is experimental until a first-party plugin has shipped with it.
 *   `PluginReceivedWebhooks`
 *   (`ctx.security.webhooks`), verifying a received webhook against a
 *   `standardWebhooks` or a plugin's own `InboundWebhookScheme` and claiming
 *   it once (`claimDelivery`, with `ClaimDeliveryOptions`, `DeliveryClaim`,
 *   `DeliveryClaimResult` and `VerifiedWebhook`), is experimental too, until
 *   a first-party plugin receives webhooks with it.
 */
export { PasswordTooLongError, standardWebhooks } from "nextly";
export type {
  PluginSecurityApi,
  PasswordHelper,
  PasswordRules,
  PasswordCheck,
  BreachedPasswordsConfig,
  OpaqueSecrets,
  KeyedDigests,
  OneTimeSecrets,
  SecretData,
  TxOption,
  PluginReceivedWebhooks,
  ClaimDeliveryOptions,
  DeliveryClaim,
  DeliveryClaimResult,
  VerifiedWebhook,
  InboundWebhookScheme,
  InboundWebhookDelivery,
  InboundWebhookReading,
  VerifyWebhookOptions,
  WebhookVerification,
  WebhookRefusal,
} from "nextly";

/**
 * Sealing a plugin's own secret values under the site's secret.
 * @experimental `PluginSealedValues` (`ctx.security.sealed`), with
 *   `OpenedSealedValue`, what `open` answers (the value as a `Secret`), and
 *   `SealedValueUnreadableReason`. Experimental until a first-party plugin
 *   has shipped with it.
 */
export type {
  OpenedSealedValue,
  PluginSealedValues,
  SealedValueUnreadableReason,
} from "nextly";

/**
 * The database handles a plugin receives: `ctx.db` is a `PluginDatabase`
 * with a `raw` member that is a `PluginRawDatabase`.
 * @experimental `PluginDatabase` — typed, owner-checked access to the tables
 *   the plugin declared (`contributes.schema`) and its dependencies' tables;
 *   `PluginTransaction` — the handle `ctx.db.transaction` passes its work;
 *   `PluginTransactionBounds` — what `ctx.db.withTransactionBounds` bounds
 *   each transaction by, in place of the site's `db.transactionBounds`
 *   (0 turns one off; intended to be stable, experimental until the
 *   site-wide bounds have served a release);
 *   `PluginInsert` — what `ctx.db.insert` takes for a table;
 *   `PluginRawDatabase` — `ctx.db.raw`, the Drizzle fluent builder and a
 *   transaction, with no ownership check, or the live instance for a plugin
 *   that declares `capabilities.db.rawSql` and that the app lists in
 *   `db.rawSqlPlugins` (see STABILITY.md).
 */
export type {
  PluginDatabase,
  PluginInsert,
  PluginRawDatabase,
  PluginTransaction,
  PluginTransactionBounds,
} from "nextly";

/**
 * Field authoring — the factories and `FieldConfig` type a plugin uses to build
 * the fields it contributes (`contributes.collections` / `contributes.extend`).
 * @public Exercised by `plugin-seo` (its `seo` field group) and
 *   `plugin-form-builder` (its internal `form-uploads` and
 *   `form-submission-sends` collections, typed `CollectionConfig`, with
 *   `date`, `json` and `number` fields: a send's when, its recipients and
 *   cancel causes, and its attempts). Intended to be stable, as the other
 *   factories here are. Field factories graduate here as first-party plugins
 *   exercise them; more can be added the same way.
 */
export {
  text,
  textarea,
  checkbox,
  upload,
  group,
  date,
  json,
  number,
} from "nextly";
export type { FieldConfig, CollectionConfig } from "nextly";

/**
 * Which fields a level addresses, with presentational groups flattened.
 *
 * An unnamed group lays fields out and stores its children at the level it sits
 * in; a named one stores them under itself. A plugin walking a collection's
 * fields has to make that distinction to find where a value is actually kept,
 * and reimplementing it is a second answer to one question.
 *
 * @experimental
 */
export { addressableFields } from "nextly";

/**
 * Which field-group slugs a field definition names, and whether a field's type
 * token is one that holds field groups.
 *
 * Storage has named a field's field groups under several keys over time
 * (`component` / `components`, the migrated `fieldGroup` / `fieldGroups`, and
 * the retired `componentSlug`), and a field type that holds them under more
 * than one token. A plugin judging a field group's fields asks these rather
 * than reading the keys itself, so a definition stored under any spelling is
 * read as core reads it.
 *
 * @experimental
 */
export { extractFieldGroupReferences, isFieldGroupFieldType } from "nextly";

/**
 * The dates every entry of a collection or Single holds by itself, by the names
 * responses publish them under: `createdAt` and `updatedAt`, and
 * `firstPublishedAt` where the type has the Draft/Published lifecycle
 * (`statusLifecycle`). They are not among a type's declared fields, so a plugin
 * that lets a person pick any field of an entry to read a value out of offers
 * these beside them, named by core's own declaration rather than a list of
 * its own.
 *
 * @experimental
 */
export { entryDateFieldNames } from "nextly";

/**
 * What a caller passes to control the walk, and what it emits.
 *
 * `descendInto` chooses which unnamed containers are transparent, and the
 * choice has to be made during the walk: the result holds the flattened
 * children themselves, so a field reached through one container is the same
 * object as the same field reached through another.
 *
 * @experimental
 */
export type {
  AddressableFieldsOptions,
  AddressableField,
  UnvalidatedAddressableField,
} from "nextly";

/**
 * "Every content type the site defines, except these": the target a
 * `contributes.extend` clause takes to reach types it cannot name, and the one
 * function that says which types a scope covers. The site's own collections
 * and Singles, Schema Builder ones made later included, and a plugin's
 * collection marked `siteContent`; never a plugin's other types, Nextly's
 * system types or field groups. Anything else that needs to
 * know what a scope covers asks `typesReachedBy` rather than deciding again.
 *
 * @experimental
 */
export { isContentTypeScope, typesReachedBy } from "nextly";
export type {
  ContentTypeCandidate,
  ContentTypeKind,
  ContentTypeScope,
} from "nextly";

/**
 * Which content types a plugin's `extend` added a field to, as the latest
 * start resolved them: `typesExtendedBy(plugin, field)`. A plugin that
 * extends every content type reads here which types got its field, the
 * Schema Builder's included, without the ones a scope left alone. Pairs with
 * a contribution's `extendedWith`, which offers it only on those types.
 *
 * @experimental
 */
export { typesExtendedBy } from "nextly";
export type { ExtendedType } from "nextly";

/**
 * A plugin's switch for the fields its `extend` added: a service named
 * `EXTENSION_SWITCH_SERVICE` whose `switchedOff(field)` says on which types
 * the field is off now. There the admin's editors draw the field nowhere and offer
 * none of the plugin's `extendedWith` contributions; the column and every
 * stored value stay, and switching it on brings them back.
 *
 * @experimental
 */
export { EXTENSION_SWITCH_SERVICE } from "nextly";
export type { ExtensionSwitch } from "nextly";

/**
 * Where an entry is served, as the site declares it. `publicAddressOf` answers
 * one entry's public address, from the address its type declares in code
 * (`publicAddress`) or, for a type made in the Schema Builder, from the
 * `publicAddress.template` seam a plugin answers; a type with neither has no
 * address, never a guessed one. `publicAddressesOf` answers many entries of
 * one type at once, reading what they share once, for a reader such as a
 * sitemap. `typesWithoutAddress` lists the site's types that have none yet.
 *
 * Intended to become stable: experimental until the SEO plugin ships on it,
 * then changed only with a major version.
 *
 * @experimental
 */
export {
  publicAddressOf,
  publicAddressesOf,
  typesWithoutAddress,
} from "nextly";
export type { PublicAddress, PublicAddressType } from "nextly";

/**
 * Why a `publicAddress` cannot be the address of a type of `kind` with
 * `fields`, as one sentence naming the fix, or null where it can (or where
 * it is undefined): the rule a start judges every declaration by. A plugin
 * that derives its collection's address from its host's options asks first,
 * and leaves out an address the start would refuse rather than fail the
 * start.
 *
 * Intended to become stable: experimental until the Page Builder ships on
 * it, then changed only with a major version.
 *
 * @experimental
 */
export { publicAddressProblem } from "nextly";
export type { PublicAddressKind } from "nextly";

/**
 * Run work with the entry each home root serves (`ctx.publicAddresses.siteRoot`)
 * read once per collection and language, as last committed, however many
 * entries' addresses it asks: for a reader of many entries outside a
 * transaction, such as a sitemap. A read on a transaction is never answered
 * from it.
 *
 * Intended to become stable: experimental until the SEO plugin's sitemap
 * ships on it, then changed only with a major version.
 *
 * @experimental
 */
export { withSiteRootsRead } from "nextly";

/**
 * The paths every robots.txt of a Nextly site keeps crawlers out of: the
 * admin and the API, on a path boundary. A plugin that serves robots.txt
 * reads them here, as `nextlyRobots` does in core, so a correction reaches
 * every such file. Intended to become stable once the SEO plugin's robots.txt
 * has shipped on it.
 *
 * @experimental
 */
export { FRAMEWORK_CRAWL_EXCLUSIONS } from "nextly";

/**
 * Where a page kept in one language is opened: `languageAddressOf(path,
 * locale)` forms the address a path kept in `locale` is served at, under the
 * language's prefix or on its own domain, as the site declares
 * (`languageAddresses`), for a page's links to its other languages and its
 * sitemap entries. Intended to become stable with `publicAddressOf`.
 *
 * @experimental
 */
export { languageAddressOf } from "nextly";
export type { LanguageAddress, LanguageAddressRule } from "nextly";

/**
 * The other way round: `addressOfRequest(url)` answers the language and the
 * kept path a request asks for, by the same rule, so a Proxy handler can look
 * an address up in a record kept by language and path. Intended to become
 * stable with `languageAddressOf`.
 *
 * @experimental
 */
export { addressOfRequest } from "nextly";
export type { KeptAddress } from "nextly";

/**
 * Keeping every public address to one page. A plugin that keeps a record of
 * who holds each address takes part through `ctx.publicAddresses.participate`
 * with a `PublicAddressParticipant`: core asks every participant, inside each
 * save, whether another page holds an address the saved document now holds,
 * refuses the save where one does, and otherwise tells every participant what
 * the document holds. Core keeps no record of its own. A plugin whose
 * collection holds the site's pages chooses which of them is served at the
 * site's home root with `ctx.publicAddresses.siteRoot` (`SiteRootProvider`).
 *
 * Intended to become stable: experimental until the SEO plugin and Page
 * Builder both ship on it, then changed only with a major version.
 *
 * @experimental
 */
export type {
  AddressHolder,
  HeldAddress,
  HeldAddressUpdate,
  HeldDocument,
  ParticipantTransaction,
  PluginPublicAddresses,
  PublicAddressParticipant,
  RecheckedDocument,
  RefusedAddressUpdate,
  SiteRootProvider,
} from "nextly";

/**
 * Declaring a field of a type the plugin itself contributes. The built-in
 * factories cover only the built-in types, so a contributed type has no factory
 * to build its field with; `pluginField` brands one so the authoring surfaces
 * accept it without widening the canonical union every internal reader holds.
 * @public Exercised by `plugin-page-builder` (its `blocks()` factory).
 */
export { pluginField } from "nextly";
export type {
  AuthorableFieldConfig,
  PluginDataFieldConfig,
  PluginFieldInput,
} from "nextly";

/**
 * The shapes a contributed field type's own config extends: the presentation
 * options every field carries, and the request context its callbacks are
 * handed. A plugin declaring a field type has to name both to type its own
 * config interface, so leaving them off this surface forced it to import them
 * from the core entry instead.
 * @public Exercised by `plugin-page-builder` (its `BlocksFieldConfig`).
 */
export type { FieldAdminOptions, RequestContext } from "nextly";

/**
 * Validating values against field declarations. A plugin storing structured
 * content of its own — block props, form submissions — applies the same rules a
 * write does instead of reimplementing `required`, the per-type checks and
 * every plugin field type's own `validate`.
 * @experimental No first-party plugin depends on it yet — core's block props
 *   are its only caller — so it has not met the graduation bar in
 *   STABILITY.md. It graduates once the page builder owns block props.
 */
export { validateFieldValues } from "nextly";
export type {
  ValidateFieldValuesOptions,
  FieldValueDeclaration,
  FieldValueDeclarationInput,
  ValidationIssue,
} from "nextly";

/**
 * The canonical error type, so a hook or route a plugin contributes can reject
 * input the way core does.
 *
 * A hook that throws a plain `Error` is indistinguishable from one that
 * crashed, so its message is treated as a server fault and replaced before it
 * reaches the caller. `NextlyError.validation()` and its siblings carry the
 * status, code and field issues that say the rejection was deliberate.
 *
 * A Direct API caller receives that error as thrown. Over REST the dispatcher
 * currently reconstructs a subset of statuses and maps the rest to 500, so do
 * not build client behaviour on a status reaching REST until that is closed.
 * @public
 */
export { NextlyError } from "nextly";

/**
 * Managed data access (D56) — the `ctx.services.collections` surface: rich
 * queries (filters/sort/pagination/relations via QueryOptions), `count`, and
 * `createMany`, and the batch update `updateMany` takes `BulkUpdateEntry[]`.
 * Aggregations beyond `count` use the `ctx.db.raw` escape hatch
 * (D33), which stays `@experimental`.
 *
 * @public Graduated in P9 — `plugin-form-builder` depends on it
 *   (D56). This is the highest-scrutiny surface (D55); treat changes carefully.
 */
export type {
  PluginCollectionService,
  QueryOptions,
  PaginatedResult,
  BatchOperationResult,
  BulkUpdateEntry,
} from "nextly";

/**
 * What the rest of `ctx.services` and `ctx.config` expose, by name, so a
 * plugin can type a helper that takes one of them.
 * @experimental `PluginConfig` (`ctx.config`), `PluginSummary` (an entry of
 *   `ctx.config.plugins`), `PluginEmailSettings` (`ctx.config.email`),
 *   `PluginUserService`, `PluginMediaService`, `PluginEmailService` (the
 *   methods `ctx.services.users`, `media` and `email` expose) and
 *   `PluginCollectionTransaction` (what
 *   `ctx.services.collections.withTransaction` hands its work). `FrozenCopy`
 *   is the readonly-all-the-way-down type `PluginConfig` is built from, and
 *   `FrozenValue` the type of each of its properties, both exported so a
 *   plugin's declaration files can name them. See STABILITY.md.
 */
export type {
  PluginConfig,
  PluginSummary,
  FrozenCopy,
  FrozenValue,
  PluginEmailSettings,
  PluginUserService,
  PluginMediaService,
  PluginEmailService,
  ForgetSendsInput,
  QueuedEmailChangeHandler,
  QueuedEmailChange,
  QueuedEmailCancelCause,
  QueuedEmailRecipient,
  QueuedRecipientOutcome,
  QueuedEmailStanding,
  QueuedEmailStatus,
  PluginCollectionTransaction,
} from "nextly";

/**
 * @experimental A dry run of `ctx.services.collections.updateEntry`
 * (`ServiceOpts.dryRun`): the update made in full and rolled back.
 * `PluginUpdateDryRun` is what the option takes, `PluginUpdateResult` what
 * the update resolves to, and `DRY_RUN_CONTEXT` the hook context key a dry
 * run's hooks are handed, `true`, so a hook whose effect a rollback cannot
 * undo leaves it to the update that commits. See STABILITY.md.
 */
export type { PluginUpdateDryRun, PluginUpdateResult } from "nextly";
export { DRY_RUN_CONTEXT } from "nextly";

/**
 * A document's history for a plugin: `ctx.services.versions` (`PluginVersionsService`: reading
 * versions and content events, naming, restoring, discarding a working draft and recording a
 * recovery point) and its version pins, `ctx.services.versions.pins` (`PluginVersionPins`,
 * `PluginVersionPinHolder`, `PluginVersionPin`, `PluginPinOptions`, `PluginPinTransaction`,
 * `VersionPinHolderDefinition`, what `registerHolder` takes, and `VersionRef`, the document a pin
 * is on). Stable: `plugin-page-builder` depends on both, on every database. See STABILITY.md.
 * With them, every type their methods take or return, so a plugin names each from here: the
 * reads' options and rows (`VersionListOptions`, `VersionMeta`, `VersionRow`, `VersionStatus`,
 * `PendingEditOrder`, `PendingEditCursor`), a recovery point's result (`AutosaveWriteResult`,
 * `AutosaveSupersession`), a restore's (`RestoreVersionResult`), and the content events
 * `listEvents` reads (`ContentEventSubject`, `SubjectEventsQuery`, `ContentEventRecord`).
 *
 * @public
 */
export type {
  PluginVersionsService,
  PluginVersionPins,
  PluginVersionPinHolder,
  PluginVersionPin,
  PluginPinOptions,
  PluginPinTransaction,
  VersionPinHolderDefinition,
  VersionRef,
  VersionListOptions,
  VersionMeta,
  VersionRow,
  VersionStatus,
  PendingEditOrder,
  PendingEditCursor,
  AutosaveWriteResult,
  AutosaveSupersession,
  RestoreVersionResult,
  ContentEventSubject,
  SubjectEventsQuery,
  ContentEventRecord,
} from "nextly";

/**
 * @experimental The site a plugin runs in, to read and never to set:
 * `ctx.site` (`PluginSiteView`), whose `read()` answers the site's environment
 * and whether it is held (`PluginSiteReading`), the environment being one of
 * `local`, `staging` and `production` (`SiteEnvironment`), and whose
 * `productionAddresses` are the origins the deploy names in
 * `NEXTLY_PRODUCTION_ADDRESSES`, read with no database. A plugin holds its
 * own outgoing side effects outside `production` and while the site is held. Read
 * off the context's own type, so these cannot drift from what core hands a
 * plugin. Experimental until held mode and adopting a copy are finished: the
 * reading may gain fields.
 */
export type PluginSiteView = PluginContext["site"];
/** @experimental What `ctx.site.read()` answers. */
export type PluginSiteReading = Awaited<ReturnType<PluginSiteView["read"]>>;
/** @experimental One of the three environments a site can be in. */
export type SiteEnvironment = PluginSiteReading["environment"];
/**
 * @experimental A plugin's bulk and scheduled sends (`ctx.site.bulkSends`): a
 * newsletter or a campaign is declared before it is sent
 * (`PluginBulkSendDeclaration`), and is answered to send it now, or that it
 * is held (`PluginBulkSendDecision`): outside production and while the site
 * is held, it waits in Settings › Environments until a person releases it
 * (the kind's `release`, declared with `handle`, sends it through core's
 * email, which follows the site's email rule) or discards it. Intended to
 * become stable with the environments; experimental until then.
 */
export type PluginBulkSends = PluginSiteView["bulkSends"];
/** @experimental A bulk or scheduled send, as `ctx.site.bulkSends.declare` takes it. */
export type PluginBulkSendDeclaration = Parameters<
  PluginBulkSends["declare"]
>[0];
/** @experimental What `ctx.site.bulkSends.declare` answers: send it now, or it is held. */
export type PluginBulkSendDecision = Awaited<
  ReturnType<PluginBulkSends["declare"]>
>;
/** @experimental What releasing and discarding one held send of a kind does, and what it is called. */
export type PluginBulkSendHandlers = Parameters<PluginBulkSends["handle"]>[1];
/** @experimental A held send, as a kind's `release` and `discard` are handed it. */
export type PluginHeldSend = Parameters<PluginBulkSendHandlers["release"]>[0];
/**
 * @experimental A kind of outgoing side effect a plugin holds itself while the
 * site is held (`ctx.site.declareHeld`): what it is called and how many wait,
 * so the held banner and Settings › Environments count it. What the plugin
 * holds stays in its own package. Experimental with the environments.
 */
export type PluginHeldKind = Parameters<PluginSiteView["declareHeld"]>[1];

/**
 * @experimental Review state for the person or API key a plugin acts for:
 * `ctx.services.workflows` (`PluginWorkflowsService`), reading a document's review state
 * (`PluginWorkflowReview`), what waits for the caller (`PluginWorkflowWaitingQuery`,
 * `PluginWorkflowWaitingPart`) and the definition of the workflow attached to a collection or
 * Single (`PluginWorkflowDefinition`), and submitting for review (`PluginWorkflowSubmitInput`,
 * `PluginWorkflowSeenPart`, `PluginWorkflowSubmitResult`), each document or entity named as
 * `PluginWorkflowDocumentRef` or `PluginWorkflowEntityRef` names it. Each is read off the service's own signature, so the names
 * here cannot drift from what the service takes and returns. Experimental until review through
 * plugins is finished: its shape may still change.
 */
export type PluginWorkflowsService = PluginContext["services"]["workflows"];
/** @experimental A collection or a Single, as `definitionOf` names it. */
export type PluginWorkflowEntityRef = Parameters<
  PluginWorkflowsService["definitionOf"]
>[0];
/** @experimental A document, as `reviewState` names it. */
export type PluginWorkflowDocumentRef = Parameters<
  PluginWorkflowsService["reviewState"]
>[0]["document"];
/** @experimental A workflow's stages and steps, as `definitionOf` tells them. */
export type PluginWorkflowDefinition = NonNullable<
  Awaited<ReturnType<PluginWorkflowsService["definitionOf"]>>["workflow"]
>;
/** @experimental A document's review state, part by part, as `reviewState` tells it. */
export type PluginWorkflowReview = Awaited<
  ReturnType<PluginWorkflowsService["reviewState"]>
>;
/** @experimental A page of what waits for the caller, as `waiting` takes it. */
export type PluginWorkflowWaitingQuery = NonNullable<
  Parameters<PluginWorkflowsService["waiting"]>[0]
>;
/** @experimental A part waiting for the caller, as `waiting` lists it. */
export type PluginWorkflowWaitingPart = Awaited<
  ReturnType<PluginWorkflowsService["waiting"]>
>["items"][number];
/** @experimental A submit for review, as `submit` takes it. */
export type PluginWorkflowSubmitInput = Parameters<
  PluginWorkflowsService["submit"]
>[0];
/** @experimental A part as the caller saw it, as a submit names it. */
export type PluginWorkflowSeenPart = PluginWorkflowSubmitInput["seen"][number];
/** @experimental What a submit moved and left, as `submit` tells it. */
export type PluginWorkflowSubmitResult = Awaited<
  ReturnType<PluginWorkflowsService["submit"]>
>;

/**
 * @experimental Read-only registry access to the app's Singles.
 *
 * Forwarded here because this package is the supported import surface for a
 * plugin author: a type exported only from `nextly` cannot be named by a plugin
 * following the documented surface, so the helper it was added for would have
 * had to widen to `unknown`.
 */
export type {
  PluginSinglesService,
  PluginSinglesResult,
  PluginSingleRecord,
  SerializedFieldConfig,
} from "nextly";

/**
 * Plugin HTTP routes (P4, D25/D26/D27) — `contributes.routes` author surface.
 * @public Exercised by redirects (lookup) and seo (sitemap).
 */
// `AuthenticatedScope` is here because `ctx.authenticatedScope` is on the
// context below: a route helper typed against it otherwise widens to `unknown`,
// and a grant that widens to `unknown` stops being checkable. Kept OUT of the
// braces because `plugin-surface.test.ts` parses the export list textually and
// reads a comment inside it as an export name.
// `PluginRoutePermissionResolver` / `PluginRoutePermissionScope`: a route
// gating on one of the plugin's OWN collections gives a function rather than a
// slug, because the host can rename those. See `PluginRoute`.
//
// ABOVE the braces, never inside them: `plugin-surface.test.ts` splits this
// block on commas without stripping comments, so an inline note is recorded as
// an export name and the real one is not.
/**
 * @experimental The already-booted Nextly instance, for plugin server work with
 *   no route context to reach through.
 *
 *   `ctx.services` covers a plugin handling its own route. It does not cover
 *   work that runs outside one: a field reader resolved at mint time, a
 *   scheduled task, anything given no `ctx`. Those callers have no config in
 *   scope either, so the initialiser is not an option, and this reads what has
 *   already booted and waits for the migration gate rather than refusing while
 *   it is open.
 *
 *   Re-exported here so a plugin depends on the surface its compatibility is
 *   governed on rather than on core's root entry. `@experimental` means no
 *   promise yet, per the ladder above; the point is that the promise is made
 *   about THIS path once it graduates, while an import of core's root would
 *   still be reaching past the boundary that makes one possible.
 */
export { getCachedNextly } from "nextly";

/**
 * @experimental Whether the request in hand is in Next's draft mode, as
 *   Nextly's own content routes ask it: false outside a request (a page drawn
 *   by a test or a script, or the CLI), and Next's own signals during a
 *   prerender handed back to it rather than read as no.
 *
 *   For a plugin's server component that draws differently in the preview
 *   pane. `next/headers` is imported inside the call, so a module using this
 *   can be loaded by plain Node, which can't load `next/headers` itself.
 *   Re-exported, so a plugin asks the same question core asks, through the
 *   surface its compatibility is governed on; `@experimental` per the ladder
 *   above.
 */
export { isDraftModeRequest } from "nextly/runtime";

/**
 * @experimental Whether a failure means Nextly is unavailable (its start
 *   failed, the database is busy or could not be reached, a service is
 *   unavailable), and the render policy that follows: in production, a page
 *   render fails rather than being served without what Nextly gives it, so
 *   Next.js keeps the page's last good render and a build fails instead of
 *   shipping such pages; in development, and for any other failure, the
 *   caller's fallback runs. Core's route helpers follow it for a page's head;
 *   a plugin rendering part of a page from Nextly calls
 *   `failRenderWhenUnavailable(error)` in its catch, before its fallback, so
 *   the same failure is answered the same way.
 *
 *   From core's root rather than `nextly/runtime`, so it pulls no runtime
 *   barrel into a plugin. Intended to become stable with the page-metadata
 *   contract, which `@nextlyhq/plugin-seo` exercises.
 */
export { failRenderWhenUnavailable, isNextlyUnavailable } from "nextly";

/**
 * @experimental The cache tag `ctx.cache.tag(part)` gives, for code that
 * renders a plugin's data outside its context (a route an app owns), so the
 * read it caches carries the tag `ctx.cache.expire(part)` clears. Intended to
 * be stable once a first-party plugin expires its pages through `ctx.cache`.
 */
export { pluginCacheTag } from "nextly";

/**
 * @experimental The cache tags a read of a collection, or of one of its
 * entries, carries, which a write to it expires: for a plugin whose cached
 * answer is built from those reads, such as page metadata naming the media
 * it shows. Intended to be stable with the page-metadata contract.
 */
export { nextlyTags } from "nextly";

/**
 * @experimental The entries a page links to, by the page's field, collection
 * and id, as a visitor reads them: what core hands a page-metadata provider
 * as `input.related` for the page it asked about. For the provider's own
 * preview of a page, read as someone who may see more, so the preview states
 * nobody the page does not. A field or an entry no visitor may read is absent.
 * Intended to be stable with the page-metadata contract.
 */
export { readRelatedEntries } from "nextly";

/**
 * @experimental One entry's own cache tag, `nextly:{collection}:id:{id}`,
 * without its collection's: what a write to that entry expires. For a plugin
 * naming the tag of one record a cached read is built from, such as a form a
 * page draws, so the record's write refreshes only what read it. Intended to
 * be stable with the form provider contract.
 */
export { entryIdTag } from "nextly";

/**
 * @experimental How the content routes read a later page of a paginated list
 * (`news/page/2`): `listPageOf` splits a path into the address it is a page
 * of and the page's segment, and `listPageNumber` reads the one spelling of
 * a page number. For a plugin naming a later page's own address. Intended to
 * be stable with the page-metadata contract.
 */
export { listPageNumber, listPageOf } from "nextly";

/**
 * @experimental The canonical response envelopes, and the trusted-client-IP
 *   facade. Graduates per D55 once `plugin-form-builder`'s public form routes
 *   ship in a release.
 *
 * A plugin that owns a top-level route answers a browser directly, so it needs
 *   the body shape every first-party endpoint answers in and the address the
 *   deployment's proxy-trust settings resolve. Hand-building either is how a
 *   route that preserved its URL changed its contract underneath the clients
 *   already calling it, and how an author ends up trusting `x-forwarded-for`.
 *
 *   Re-exported HERE rather than left on the `nextly` root, because this is the
 *   surface a plugin author is promised. Reaching into the root entry for them
 *   couples a published plugin to core's internal layout.
 */
export {
  respondAction,
  respondDoc,
  respondList,
  respondMutation,
  trustedClientIp,
} from "nextly";

/**
 * The plugin route types. `PluginRouteCanOptions` is intended to be stable: it
 * is how a route asks `ctx.caller.can` the type-level question (`anyEntry`),
 * answered by the same access decision as plain `can`.
 */
export type {
  PaginationMeta,
  PluginRoute,
  PluginRouteCaller,
  PluginRouteCanOptions,
  PluginRouteIdentity,
  PluginRouteContext,
  PluginRouteHandler,
  PluginRouteMount,
  PluginRouteRateLimit,
  PluginRouteLimitKey,
  Middleware,
  RouteMethod,
  AuthenticatedScope,
  GrantedPermission,
  PluginRoutePermissionResolver,
  PluginRoutePermissionScope,
} from "nextly";

/**
 * What a plugin adds to the site's Proxy (`contributes.proxy`): a handler that
 * may answer a request before its page is served, set headers on what is
 * served, or pass headers on to the page's render. Intended to become stable
 * once the SEO plugin's redirects run on it.
 *
 * @experimental
 */
export type { PluginProxyHandler, ProxyAnswer } from "nextly";

// A VALUE, so it cannot ride in the type-only block above. `narrowScope` is the
// only correct way for a route to restrict its own scope before a call: the
// scope's arrays are frozen, and the two spellings a permission is written in
// are derived from one row list, so an edit that reached only one of them would
// leave the field gate holding a grant the route had given up.
export { narrowScope } from "nextly";

// The route matcher's own grammar. A plugin that takes a path from an operator
// has to refuse a pattern while the config is being written, and deciding that
// locally means a second grammar: one stricter than the matcher refuses paths
// that would have routed, and one looser mounts a pattern while reporting a
// single address.
export { routePathIsLiteral } from "nextly";

// Which collections and singles the caller may read, decided by the same rule a
// row read applies. A plugin describing an install to an agent needs the coarse
// set, and deriving it from permission slugs is the second implementation that
// disclosed a refused collection's contents on one surface while hiding a
// code-authorized one on another.
export { readableContent } from "nextly";
export type {
  ReadableContent,
  ReadableContentCaller,
  ReadableContentEntity,
} from "nextly";

/**
 * @experimental A document's stored field values read with no read hook, and
 *   a write of a field made only if the stored value is still the one read.
 *   Graduates once `@nextlyhq/plugin-page-builder`'s component delete has
 *   rewritten site content through it in a release.
 *
 * A plugin that rewrites content it did not author has two problems the
 *   ordinary Direct API cannot solve: a site's `afterRead` hook can hide or
 *   reshape the value it reads, and a check made before the write's
 *   transaction leaves a gap in which an author's save is overwritten.
 *   `readStoredFields` reads the stored form (live row, working draft, one
 *   language) of fields of a plugin field type stored as JSON, judged by the
 *   person's read access. `updateIfUnchanged` makes the ordinary update as
 *   that person, refused with a `CONFLICT` error when the field no longer
 *   hashes, under the write's own row lock, to what was read. Either may be
 *   made as the system (`{ overrideAccess: true }`), judged as the Direct
 *   API's own `overrideAccess: true` call is, by no access rule or field
 *   read rule; the system may read any field stored as JSON, and its read
 *   also gives the live row's lifecycle (`PluginStoredLifecycle`). A
 *   conditional write may also be made as a caller whose expectation the
 *   system read (`PluginSystemCheckedWrite`): the update is the caller's,
 *   under every rule their own update meets, and the expectation the
 *   system's, so a job that reads as the system and writes as the person who
 *   started it asks that person for no read access its write does not need.
 *   `storedValueHash` is the one hash both sides compare.
 */
export { readStoredFields, storedValueHash, updateIfUnchanged } from "nextly";
export type {
  PluginConditionalUpdate,
  PluginConditionalWriteIdentity,
  PluginStoredDocument,
  PluginStoredFields,
  PluginStoredFieldsRequest,
  PluginStoredIdentity,
  PluginStoredLifecycle,
  PluginSystemCheckedWrite,
  PluginSystemIdentity,
  PluginWriteExpectation,
} from "nextly";

/**
 * @experimental A field rewrite, made with `ctx.services.collections.rewriteField`:
 *   one field of an entry (`{ collection, id }`) or a Single (`{ single }`)
 *   changed on its live copy and on every pending draft that holds it, in one
 *   transaction, without publishing, applied only from the version the plugin
 *   read (`STALE_VERSION` otherwise, with nothing changed). The new value is
 *   given (`{ value }`) or computed from each copy's own
 *   (`{ from(current, copy) }`); the reason is kept in the document's history,
 *   which names the plugin. Runs no save hooks.
 */
export type {
  DocumentFieldRewriteRequest,
  FieldRewriteCopy,
  FieldRewriteRequest,
  FieldRewriteResult,
  FieldRewriteValue,
  SingleFieldRewriteRequest,
} from "nextly";

/**
 * @experimental Whether a person may delete one entry, asked of the delete's
 *   own gate without deleting it. Graduates with the stored reads above.
 *
 * `ctx.caller.can(action, resource, { anyEntry: true })` answers yes for a
 *   rule that lets a person delete only some entries, so a plugin that does
 *   work before a delete cannot rely on it. `mayDeleteEntry` runs the very
 *   gate the collection delete runs before its hooks: the person's grant, and
 *   a rule's row filter matched against this entry, in every language it
 *   holds. No hook runs, nothing is written, and an entry that does not exist
 *   answers `false`, as one the person may not delete. `mayWriteEntry` asks
 *   the same of a write: the update gate, the lifecycle gate only where the
 *   status the write names moves the document into or out of published (as
 *   core's update decides it), and each named field's update rule, for an
 *   entry or a Single. A group or a list answers no where the body sends a
 *   field inside it the person may not set, otherwise than they are shown it.
 */
export { mayDeleteEntry, mayWriteEntry } from "nextly";
export type { PluginDeleteCheck, PluginWriteCheck } from "nextly";

/**
 * @experimental Whether one field of a collection holds a field group, itself
 *   or at any depth inside it, whose own fields declare a create or update
 *   rule. The save applies those to each instance by itself, keeping a part
 *   the person may not set as it is stored, and `mayWriteEntry` does not judge
 *   them. For a caller that must have a value stored whole. Goes away once a
 *   write check judges them.
 */
export { fieldPartsHaveEditRules } from "nextly";
export type { FieldPartsCheck } from "nextly";

/**
 * @experimental What a route's caller is shown of the suggestions AI made for
 *   one entry (`AISuggestionAsked`: the field, the value proposed, the
 *   fields it was made from and the person it was made for): the field's value
 *   now and whether an accept is live at once (`AISuggestionShown`), or null for one they aren't to be told of. They are shown one where
 *   they may change its field, and are shown the whole of that field and of
 *   every field it was made from, by today's rules; and where one of those has
 *   changed since, or its run was given an input, only as the person it was
 *   made for. Null is the one answer
 *   for every reason, an entry that isn't there included, so a route passes it
 *   on as "not found" and never counts it. `aiSuggestionToAccept` answers one of them for its person to
 *   accept (`AISuggestionToAccept`): the same of it, and a `save` that puts
 *   the value proposed in the field as their own draft, or as their own live
 *   save where the entry keeps none (`goesLive`), with what the plugin
 *   writes of its own in the same transaction. Tell the person before a save that goes live. An API key is
 *   refused; whether anybody else acts for the person is the route's to ask
 *   first.
 */
export { aiSuggestionsShownTo, aiSuggestionToAccept } from "nextly";
export type {
  AISuggestionAsked,
  AISuggestionShown,
  AISuggestionToAccept,
} from "nextly";

/**
 * @experimental Of some fields of one entry, those a route's caller is shown
 *   there and may change, any waiting draft in place: whom to tell of what AI
 *   put in them. None for an entry that isn't there or that they may not read.
 */
export { aiFieldsShownTo } from "nextly";

/**
 * @experimental Which waiting AI suggestions have nothing left to wait beside
 *   (`AISuggestionPlace`: a collection, an entry id and a field): the field is
 *   no longer the collection's, or the entry was deleted for good. An entry in
 *   the trash is still there. For the clean-up of a plugin that keeps
 *   suggestions; it asks nobody's permission.
 */
export { aiSuggestionsLeftBehind } from "nextly";
export type { AISuggestionPlace } from "nextly";

/**
 * Admin UI contributions (P5, D19–D23) — `contributes.admin` author surface.
 * The component-registration runtime lives on `@nextlyhq/plugin-sdk/admin`.
 *
 * @public `PluginAdminContributions`, `PluginAdminPage`, `PluginCollectionView`,
 *   `PluginMenuItem`, `ComponentPath` — exercised by `plugin-form-builder`.
 *
 * A plugin's widgets are declared with `defineWidget` under
 * `contributes.dashboard`, and startup refuses a plugin that still carries
 * `contributes.admin.widgets`.
 */
export type {
  ComponentPath,
  JsonObject,
  JsonValue,
  PluginAdminContributions,
  PluginAdminPage,
  PluginNavSection,
  PluginCollectionView,
  PluginMenuItem,
} from "nextly";

/**
 * @experimental One read a plugin page makes as it opens, declared on the page
 * as `contributes.admin.pages[].startupReads`: a route of the plugin's own,
 * named as `usePluginRoute` names it. A fresh tab that opens on the page asks
 * for it inside the admin's startup request, in its first round, and the
 * page's own read takes that answer. See `STABILITY.md`.
 */
export type { PluginPageStartupRead } from "nextly";

/**
 * @experimental What a standalone plugin declares about its own panel
 * (`contributes.admin.panel`, and `group`, `count` and `badge` on a menu
 * item), drawn by the admin with no plugin code running in the browser:
 *
 * - `PluginAdminPanel` holds the panel's `groups`, each a `PluginPanelGroup`
 *   `{ id, label }`, drawn as headings in the order declared. A menu item's
 *   `group` names one; items naming none are listed first, under no heading.
 * - A menu item takes a quiet `count` or an attention `badge`, never both,
 *   each a `PluginItemCount`: `{ collection, where? }` counts one of the
 *   plugin's own collections for the reader, `{ attention }` reads one of its
 *   own dashboard attention items' count. A count is drawn at 0 too; a badge
 *   only above 0.
 * - `PluginMenuItemFields` is a menu item's fields apart from its number.
 *
 * A development start reports a group, count or badge naming nothing the
 * plugin declares or owns, and a menu item linking to a page of the plugin's
 * own that it does not register, which is left out.
 */
export type {
  PluginAdminPanel,
  PluginItemCount,
  PluginMenuItemFields,
  PluginPanelGroup,
} from "nextly";

/**
 * @experimental Groups and pages a plugin hosts in the admin's Settings
 * (`contributes.admin.settingsGroups` and `settingsPages`):
 *
 * - `PluginSettingsGroup` `{ id, label, after? }` is a heading in the
 *   Settings menu and the segment of its pages' addresses. Groups are joined
 *   by `id`: pages naming a group core's menu already has are listed after
 *   core's own, and a group two plugins declare is headed by the first.
 * - `PluginSettingsPage` `{ group, path, label, component, icon?, order?,
 *   requiredPermission? }` is a page at `/admin/settings/<group>/<path>`,
 *   listed in the menu, drawn in the trail and the Settings panel as core's
 *   settings pages are. Its menu item and its route share one permission.
 *
 * Startup refuses a malformed group or page, a page in a group its own
 * plugin does not declare, and two pages at one address. See `STABILITY.md`.
 */
export type { PluginSettingsGroup, PluginSettingsPage } from "nextly";

/**
 * @experimental Where a plugin's own item goes (`contributes.admin.header`):
 * the top bar's right end (the default), the rail's foot above the Inbox, or
 * the person's menu.
 *
 * - `PluginItemPlace` is the three places: `"bar"`, `"rail-foot"`, `"menu"`.
 * - `PluginHeaderSlotContributions` takes a component, `slot`, kept mounted at
 *   the bar or the rail's foot for as long as the bar is.
 * - `PluginHeaderUserMenuContributions` takes `place: "menu"` and a declared
 *   `item`, a `PluginUserMenuItem`: a label, an icon, and either a link
 *   (`PluginUserMenuLink`) or an action (`PluginUserMenuAction`). It takes no
 *   component, since a closed menu's contents are not mounted.
 */
export type {
  PluginHeaderContributions,
  PluginHeaderSlotContributions,
  PluginHeaderUserMenuContributions,
  PluginItemPlace,
  PluginUserMenuAction,
  PluginUserMenuItem,
  PluginUserMenuLink,
} from "nextly";

/**
 * @experimental A collection's document screen, changed by a plugin for that
 * collection only (`contributes.admin.views[slug]`):
 *
 * - `documentActions` hides a built-in action (`"hidden"`) or replaces it
 *   with the plugin's own component (`{ component, label? }`), for the
 *   `OverridableDocumentAction`s `"delete"` and `"unpublish"`. A replaced
 *   action keeps its row, the permission it needs and every reason it cannot
 *   run, and opens the component instead of the built-in write.
 * - `panelSections` adds `PluginPanelSection`s, `{ title, component }`, to the
 *   document panel after Details, under a heading the admin draws.
 *
 * Collections only; a Single's screen is unchanged. Boot refuses an action
 * that cannot be overridden, an override or section with nothing to draw, and
 * two plugins overriding one action on one collection. The props the
 * components receive are on `@nextlyhq/plugin-sdk/admin`.
 *
 * ```ts
 * contributes: {
 *   admin: {
 *     views: {
 *       layouts: {
 *         documentActions: {
 *           unpublish: "hidden",
 *           delete: {
 *             component: "@acme/plugin-layouts/admin#RemoveLayoutDialog",
 *             label: "Remove layout…",
 *           },
 *         },
 *         panelSections: [
 *           { title: "Used by", component: "@acme/plugin-layouts/admin#LayoutUsage" },
 *         ],
 *       },
 *     },
 *   },
 * },
 * ```
 */
export type {
  OverridableDocumentAction,
  PluginDocumentActionOverride,
  PluginDocumentActionOverrides,
  PluginPanelSection,
} from "nextly";

/**
 * Admin places: the named places on admin pages a plugin adds to, and the
 * places a plugin declares on its own pages (`contributes.admin.places`).
 * A plugin types its own places by augmenting `AdminPlaces` from this module.
 * @experimental No first-party plugin declares or adds to a place yet (see
 *   STABILITY.md).
 */
export {
  CORE_ADMIN_PLACES,
  type AdminPlaceId,
  type AdminPlaces,
  type CoreAdminPlaceId,
  type PluginAdminPlaceDeclaration,
} from "nextly";

/**
 * Entry-list filters a plugin declares (`contributes.admin.filters`): each
 * option narrows the list by a `where` the list read applies with the
 * caller's access, and the choice is kept in the page's URL.
 * @experimental No first-party plugin declares a filter yet (see STABILITY.md).
 */
export type {
  PluginListFilterDeclaration,
  PluginListFilterOption,
} from "nextly";

/**
 * Contributions a plugin adds to admin places (`contributes.admin.contributions`):
 * blocks, tabs, list columns, row and bulk actions and side panel sections,
 * each ordered at its place, with a declared visibility rule and permission.
 * @experimental The admin draws blocks and tabs at five places so far (see
 * STABILITY.md).
 */
export type {
  AdminBlockContribution,
  AdminBulkActionContribution,
  AdminColumnContribution,
  AdminContribution,
  AdminContributionAction,
  AdminRowActionContribution,
  AdminSidebarSectionContribution,
  AdminTabContribution,
  AdminContributionKind,
  RowPredicate,
  RowPredicateValue,
} from "nextly";

/**
 * Hook types.
 * @public `HookContext` — exercised by `plugin-form-builder`'s collection hook.
 * @experimental `HookType`, `HookContextPhase`, `HookHandler` — the `ctx.hooks`
 *   plugin-registration path is not yet exercised by a first-party plugin.
 *
 * `HookContextPhase` is what `ctx.hooks.on`/`off` accept: every phase except
 * `beforeOperation`, whose handler takes the operation's args instead. The
 * `BeforeOperation*` types below are what `ctx.hooks.onBeforeOperation`/
 * `offBeforeOperation` accept, and are exported so a plugin can type a handler
 * it holds in a variable in order to unregister the same function later.
 *
 * @experimental `InTransactionHandler`, `InTransactionContext` — what
 *   `ctx.hooks.onInTransaction`/`offInTransaction` accept: a handler run inside
 *   a write's own transaction, and the write plus the plugin's database bound
 *   to that transaction. New, and not yet exercised by a first-party plugin.
 */
export type {
  BeforeOperationArgs,
  BeforeOperationContext,
  BeforeOperationHandler,
  HookContext,
  HookContextPhase,
  HookHandler,
  HookType,
  InTransactionContext,
  InTransactionHandler,
} from "nextly";

/**
 * @experimental `recordAdvisoryNotice(notice)` — tell the person whose write
 * this is something TRUE about the state it leaves behind, from a hook that
 * runs inside the write's request (an `after*` hook, say): "this page now uses
 * the site's default layout". The write still reports success, and the admin
 * shows the notice beside it as its own advisories are shown, in an info
 * toast, never in failure wording. Throwing from a hook is how a hook says
 * something FAILED; this is for what did not.
 *
 * `AdvisoryNotice` is what it takes: `phase` (the hook's phase), `collection`
 * (the slug, or `single:<slug>`), a stable `code` of the plugin's own, the
 * whole `message`, and the `entryId` it is about when there is one. The
 * message is shown as written: put nothing in it the person could not already
 * see. A no-op outside a request, where there is nobody to tell. Core's own,
 * re-exported deliberately; intended to stay as it is once a first-party
 * plugin has used it in production.
 *
 * ```ts
 * // In an afterChange hook, with `recordAdvisoryNotice` imported from here:
 * recordAdvisoryNotice({
 *   phase: "afterChange",
 *   collection: "pages",
 *   code: "LAYOUT_FELL_BACK",
 *   message: "This page now uses the site's default layout.",
 *   entryId: id,
 * });
 * ```
 */
export { recordAdvisoryNotice, type AdvisoryNotice } from "nextly";
/**
 * `defineNoticeKind(kind)` — declare one of the plugin's own
 * Inbox kinds, and list it in `contributes.notices`. A kind says what it is
 * for (`intent`, a `NoticeIntent`: `activity`, listed in a person's For you,
 * or `operational`, an alert listed in Alerts until it is fixed), the
 * permission a person must hold to receive it (`audience`), its default
 * channels (`channels`: in the app, email, and its `NoticeEmailTiming`,
 * `ifUnread`, the one a plugin's kind may use), its words (`label` and
 * `render`), and for an alert, how it is found fixed (`resolve`). Its key
 * starts with the plugin's admin slug and a dot. There is no `promotional`
 * intent and a plugin's kind is never critical; startup refuses either, a key
 * outside the plugin's namespace or in core's, a key declared twice, an
 * audience the site doesn't have, and more than 10 kinds. `NoticeKind<TData>`
 * is the declaration's type, for a kind whose snapshot is `TData`. The plugin
 * records and fixes its own items through `ctx.notices`.
 *
 * These exports are intended to be stable: their names, what a kind declares
 * and the startup refusals are a compatibility promise, changed only with a
 * major version. An alert's `onRepeat`, given to `ctx.notices.record`, is
 * still experimental.
 *
 * @public
 */
export {
  definePluginNoticeKind as defineNoticeKind,
  type NoticeEmailTiming,
  type NoticeIntent,
  type PluginNoticeKindDeclaration as NoticeKind,
} from "nextly";

/**
 * `AnyNoticeKind` — any of the plugin's kinds, whatever its snapshot: the type
 * `contributes.notices` lists them as, for a helper that takes or returns a
 * kind without knowing its `TData`. A kind typed `NoticeKind<TData>`, or
 * returned by `defineNoticeKind`, fits it without a cast.
 *
 * This export is intended to be stable: its name and what it accepts are a
 * compatibility promise, changed only with a major version.
 *
 * @public
 */
export type { AnyPluginNoticeKind as AnyNoticeKind } from "nextly";

/**
 * `noticeReaderFor(userId)` — the person a notice kind's `readable` or
 * `visible` hook is asked about, as the read path judges them: a
 * `PluginRouteIdentity` to read as, or `null` for an account that is gone or
 * deactivated, who is told nothing. Core asks those hooks by user id alone;
 * this turns the id into the reader core's own notices read as, the stored
 * account with what a session's user carries, so a read made with it honours
 * a field rule that reads a claim of the user, such as its role. It is core's
 * own reader, not a second one: a read with it is judged by the same gate as
 * any other. A claim only a live session's sign-in adds is not there, as it
 * is not for core's notices either.
 *
 * This export is intended to be stable: its name, its parameter and its
 * answer are a compatibility promise, changed only with a major version.
 *
 * @public
 */
export { noticeReaderFor } from "nextly";

/**
 * `withRenamedNoticeKind(plugin, declaredSlug, kindFor)` — `plugin`, whose
 * `.rename()` also replaces its notice kind (matched by key) with
 * `kindFor(servedSlug)`, the kind built for the slug the collection named
 * `declaredSlug` is served under. Core checks a kind's audience against the
 * renamed collections when the site starts, so a kind still naming the
 * declared slug would stop a renamed site; the served slug is read by the
 * same lookup core uses for every other renamed contribution. `kindFor`
 * should answer the same kind for the same slug.
 *
 * This export is intended to be stable: its name, its parameters and its
 * answer are a compatibility promise, changed only with a major version.
 *
 * @public
 */
export { withRenamedNoticeKind } from "nextly";

/**
 * @experimental `contributes.connections` — the kinds of connection a plugin
 * keeps on people's behalf, such as apps they approved, listed and revoked
 * with the site's own at `/api/ai-access/connected`. Each is a
 * `PluginConnectionSource`: its `name`, `title`, an optional line `about` it
 * and its `kinds`, and three functions that take the plugin's `ctx` first.
 * `list` answers one page of the connections that stand (`ConnectionRow`, with
 * what each may do as a `ConnectionMay`), `standing` which stand
 * (`StandingConnection`), and `end` ends exactly the ids it is given. Nextly
 * decides who may see and end what before it asks, checks every answer,
 * records each end with who did it, and shows a source that fails as not
 * loaded without hiding another's. Held experimental until a first-party
 * plugin uses it in production (see STABILITY.md).
 */
export type {
  ConnectionMay,
  ConnectionRow,
  PluginConnectionSource,
  StandingConnection,
} from "nextly";

/**
 * @experimental `defineSuperAdminEmail(declaration)` — declare one email the
 * plugin may send the site's owners (its super admins), and list it in
 * `contributes.superAdminEmails`: its `event`, what happened (`label`), why
 * owners must know (`why`) and how many may go in 24 hours (`perDay`, 1 to 3).
 * Declaring one is what creates `ctx.notify` (`PluginNotifyApi`), whose
 * `superAdmins` takes the declaration as its `event` (a bare event name does
 * not compile; a declaration left out of `contributes.superAdminEmails` is
 * refused when sent, as `invalid: undeclared-event`), with a plain-text
 * `subject` and `body`, an
 * optional `dedupeKey` and an optional `adminPath` (`SuperAdminEmailInput`).
 * Core sends it to the owners only, in production only, never while the site
 * is held; at most `perDay` per event and 5 per plugin in 24 hours; prefixed
 * with the plugin's label; with no link but core's own admin link; and with
 * one Activity log row per email. It never throws: every outcome is a
 * `SuperAdminEmailResult`, `SuperAdminEmailSkipReason` and
 * `SuperAdminEmailProblem` naming why nothing went. Owners can turn each
 * event off through `/api/plugin-super-admin-emails`; its Settings screen
 * follows in a later release. Held experimental until a first-party plugin uses it
 * in production (see STABILITY.md).
 */
export {
  defineSuperAdminEmail,
  type PluginNotifyApi,
  type SuperAdminEmailDeclaration,
  type SuperAdminEmailInput,
  type SuperAdminEmailProblem,
  type SuperAdminEmailResult,
  type SuperAdminEmailSkipReason,
} from "nextly";

/**
 * Event bus (D8/D51) — `ctx.events` surface + types. A plugin's `ctx.events`
 * is `PluginEvents`: the bus's methods, with an `emit` that waits for the
 * work that emitted it to commit (`PluginEmitOptions` names its transaction).
 * @public
 */
export type {
  EventBus,
  EventEnvelope,
  EventHandler,
  EventName,
  PluginEvents,
} from "nextly";

/**
 * Where a plugin's event is delivered from: `{ tx }`, the handle
 * `ctx.db.transaction` passes its callback.
 * @experimental
 */
export type { PluginEmitOptions } from "nextly";

/**
 * A plugin's durable events: `ctx.events.emitDurable` and `onDurable`
 * (`PluginDurableEvents`, beside `PluginEvents` on `ctx.events`), what an
 * `onDurable` subscriber receives (the event's id, which it de-duplicates on,
 * its name, payload and which try this is) and the handler that receives it.
 * @experimental
 */
export type { DurableEvent, DurableHandler, PluginDurableEvents } from "nextly";

/**
 * Event-name constants (D69) — document/auth/media families. The event names
 * (and payloads) are part of the semver-protected surface (D40).
 * @public
 */
export {
  DocumentEvents,
  AuthEvents,
  MediaEvents,
  type DocumentEventName,
  type AuthEventName,
  type MediaEventName,
} from "nextly";

/**
 * Resized copies of stored images, for a plugin showing an image at a known
 * width: `ctx.services.media.copyOf(source, width)` answers a copy's address
 * (`MediaCopy`), or `null` when the image is to be used as it is. It is a
 * media read, checked as the call's options name it: called naming nobody on a
 * site whose Public role may not read media, it is refused, so a plugin acting
 * as itself passes `{ as: "system" }`. Copies come only at `MEDIA_COPY_WIDTHS`,
 * and any other width is served the nearest (`nearestMediaCopyWidth`), so a
 * plugin can build `srcset` from the same list the server keeps.
 * @experimental until a first-party plugin serves them on a deployed site.
 */
export {
  MEDIA_COPY_WIDTHS,
  nearestMediaCopyWidth,
  type MediaCopy,
  type MediaCopySource,
  type MediaCopyWidth,
} from "nextly";

/**
 * Account lifecycle events — `user.created` and `user.deleted`, which core
 * emits after the change commits, with `{ userId }`.
 * @experimental `UserEvents`, `UserEventName`, `UserCreatedPayload`,
 *   `UserDeletedPayload` — held experimental until a first-party plugin
 *   subscribes to them (see STABILITY.md).
 */
export {
  UserEvents,
  type UserEventName,
  type UserCreatedPayload,
  type UserDeletedPayload,
} from "nextly";

/**
 * Filter/action registry (D63) — `ctx.filters` / `ctx.actions` surface + seam types.
 * @experimental The form builder contributes one: an `email.templateReferences`
 *   handler reporting the notification rules that send a template (see
 *   STABILITY.md).
 */
export {
  FilterSeams,
  type Decision,
  type Filter,
  type Action,
  type CoreFilterSeam,
  type PluginFilterRegistry,
  type PluginActionRegistry,
  type HookPointContext,
  type HookPointNameOf,
  type HookPointPayload,
  type HookPointPayloads,
  type HookPointValue,
  type EmailPayloadFilterValue,
  type EmailFilterContext,
  type EmailAfterSendValue,
  type NavCollectionItem,
  type NavFilterContext,
  type ListQueryWhere,
  type ListQueryFilterContext,
  type PublicAddressTemplateContext,
  type EmailTemplateReference,
  type EmailTemplateReferencesContext,
} from "nextly";

/**
 * Auth extensibility (D71/D57) — pluggable strategies + auth-flow hooks +
 * challenge protocol + auth-page UI. Strategies are app-opt-in; hooks/challenges/
 * UI are normal contributions.
 * @experimental No first-party plugin exercises this yet; it stays experimental
 *   until one does (D55). See STABILITY.md.
 */
export type {
  AuthInput,
  AuthLimitAnswer,
  AuthOutcome,
  AuthStrategy,
  Challenge,
  ChallengeDefinition,
  AuthHooks,
  AuthHookName,
} from "nextly";

/**
 * Secrets (D37) — redact secret config/env values at every leak vector.
 * @experimental No first-party plugin wraps a secret yet; the redaction contract
 *   is solid but unexercised (see STABILITY.md).
 */
export { Secret, secret, isSecret } from "./secret";

/**
 * How a plugin's own data goes into an archive (an export, a backup) and
 * comes back out of one (an import, a restore): the types
 * `contributes.archive` is written in, read off `PluginContributions` so they
 * cannot drift from what core accepts.
 * @experimental Every name here, until the archive, backup and restore built
 *   on the declaration have shipped; its shape may still change.
 */
export type {
  PluginArchiveBatch,
  PluginArchiveDeclaration,
  PluginArchiveEntity,
  PluginArchiveFieldReference,
  PluginArchiveIds,
  PluginArchiveImported,
  PluginArchiveLabel,
  PluginArchivePage,
  PluginArchiveRowLabel,
  PluginArchiveRowLabels,
  PluginArchiveRows,
  PluginArchiveTable,
  PluginDataImported,
  PluginFieldReference,
  PluginReferenceShape,
} from "./archive";

/**
 * Build a contributable email provider.
 *
 * A value export, not a type: an author calls this so their own config type is
 * checked at the point they write the definition and erased only at the
 * boundary core stores it behind.
 */
/**
 * @experimental Email provider authoring. Unexercised by a first-party plugin,
 * so it graduates per D55 once one ships — see STABILITY.md.
 */
export { defineEmailProvider, MAX_EMAIL_PROVIDER_TYPE_LENGTH } from "nextly";
/** @experimental See `defineEmailProvider`. */
export type {
  EmailProviderDefinition,
  EmailProviderConfigField,
  EmailProviderCapabilities,
  EmailProviderDescriptor,
  ProviderAvailability,
  RegisteredEmailProvider,
} from "nextly";

/**
 * @experimental Background jobs.
 *
 * A plugin declares a job type with `defineJob` and asks for one to happen with
 * `nextly.jobs.queue`. `ctx.services.jobs.runSweepNow(slug)` runs one of the
 * plugin's OWN sweeps from a request, for a site no scheduler drains
 * (`PluginJobsNamespace`). Held experimental per D55 until a first-party plugin
 * ships one — the release drain is core's, not a plugin's, so nothing has yet
 * exercised this from the outside.
 */
export { defineJob, MAX_JOB_SLUG_LENGTH, UnrecoverableJobError } from "nextly";
/** @experimental See `defineJob`. */
export type {
  JobContext,
  JobDefinition,
  JobDefinitionInput,
  JobInputFor,
  JobRetryPolicy,
  JobSlug,
  PluginJobsNamespace,
  QueueJobArgs,
  QueueJobResult,
} from "nextly";

/**
 * @experimental Long-running work a plugin declares: kinds of run.
 *
 * A plugin declares a kind with `defineRunKind` in `contributes.runKinds`,
 * named in its own namespace (`<plugin slug>.<name>`), and starts, reads and
 * steers runs of its own kinds through `ctx.services.runs`
 * (`PluginRunsService`). A run does its work in bounded steps on the site's
 * jobs runner and keeps its place between passes. A step may pause its run
 * with a reason (`RunStepOutcome.pause`) or put its next pass off
 * (`retryAt`, at most `RUN_RETRY_AT_MOST_MS` ahead). A kind may run every
 * step as the person who started the run (`runAs`), judged again before
 * each step, and may narrow who may steer its runs from the command line
 * (`maySteer`).
 *
 * Held experimental until the first first-party plugin ships a kind: the
 * step contract is core's own and settled, but the plugin-facing shapes have
 * no exerciser outside this repository's tests yet. Intended to become
 * stable once one does. See STABILITY.md.
 */
export {
  defineRunKind,
  RUN_PAUSE_TEXT_MOST,
  RUN_RETRY_AT_MOST_MS,
  RUN_STARTER_NO_LONGER_STANDS,
  PLUGIN_RUN_DRIVE_NOW_MAX_MS,
} from "nextly";
/** @experimental See `defineRunKind`. */
export type {
  DataRunState,
  NoRunner,
  PluginListRuns,
  PluginRunsService,
  PluginStartRun,
  RunAsCaller,
  RunAsNeeds,
  RunCounts,
  RunJson,
  RunKind,
  RunPauseReason,
  RunStart,
  RunStepContext,
  RunStepOutcome,
  RunSteerer,
  RunView,
} from "nextly";

/**
 * @experimental Dashboard widgets (D22/C9) — the vocabularies a source and its
 * query are checked against, and the query contract itself.
 *
 * Nothing here adds, changes or removes a widget or a data source: a plugin's
 * widgets reach the dashboard only through `contributes.dashboard`, each
 * declared with `defineWidget`, whose `load` reads data as the person asking.
 *
 * Forwarded here for the reason the Singles surface above is: a plugin imports
 * only from `@nextlyhq/plugin-sdk` and `@nextlyhq/ui`, never from core. There
 * is no `nextly/widgets` subpath, so this is the only supported spelling.
 *
 * Every contract a published shape NAMES travels with it, the way core's own
 * root export does: a `WidgetSource` is built out of `WidgetSourceField`,
 * `WidgetSourceKind` and `WidgetOp` — a public property whose type has no
 * public name can be inferred but never annotated.
 *
 * Held `@experimental` with `defineWidget`: the widget contract graduates per
 * D55. See STABILITY.md.
 *
 * `WidgetSourceResolver`, `ResolverOptions`, `WidgetScope` and `ReadCaller`
 * are core's own source contract: what a source's resolver is handed and
 * answers with.
 *
 * `callerReadOptions(caller)` turns the caller a resolver is handed into the
 * `ServiceOpts` a managed read takes. Use it rather than assembling them: the
 * two identity shapes do not meet without an assertion, and it also carries
 * the `authenticatedScope` that keeps an API key judged on its OWN stamped
 * grants instead of the roles of whoever minted it.
 */
export {
  WIDGET_OPS,
  WIDGET_SOURCE_KINDS,
  WIDGET_SOURCE_FIELD_TYPES,
  WIDGET_LIFECYCLES,
  WIDGET_CONDITIONS,
  TIMESERIES_INTERVALS,
  isTimeseriesInterval,
  type WidgetLifecycle,
  type WidgetCondition,
  type WidgetSetting,
  type WidgetQuery,
  type WidgetSource,
  type WidgetSourceField,
  type WidgetFieldChoice,
  type WidgetSourceFieldType,
  type WidgetSourceKind,
  type WidgetOp,
  type TimeseriesInterval,
  callerReadOptions,
  type WidgetSourceResolver,
  type ResolverOptions,
  type WidgetScope,
  type ReadCaller,
} from "nextly";

/**
 * Where a finished login may land.
 * @experimental Re-exported so a plugin never keeps its own copy of the rule
 *   that decides whether a redirect is an open one.
 */
export { sanitizeAdminPath, DEFAULT_ADMIN_PATH } from "nextly";

/**
 * Reading what other plugins declared — an identity provider discovering
 * another plugin's declarations, a dashboard listing what it can integrate
 * with — because a plugin may import only from the SDK. `PluginDeclaration`
 * is exported above with the rest of the declaration types.
 * @experimental
 */
export { collectDeclarations } from "nextly";

/**
 * @experimental `markHtml` — mark HTML a plugin's own code built so an email
 *   template writes it unescaped.
 *
 * A template escapes every value it writes; the mark is what turns that off.
 * Only code marks HTML, and only markup that code built itself: never a value
 * from a request, a form, a stored row or another plugin, since marking it
 * lets whatever it holds into the email as markup.
 *
 * Re-exported here so a plugin reaches it through the package it builds
 * against. The same function as the `nextly` root's, so a mark made here is
 * one the template engine recognises.
 */
export { markHtml } from "nextly";
/**
 * @experimental `TrustedHtml` is what `markHtml` returns. Tagged on its own
 *   declaration: a release tag applies to the declaration it precedes.
 */
export { TrustedHtml } from "nextly";
/**
 * @experimental `EmailTemplateData` is the data a template is rendered with:
 *   lists and objects as well as strings, and a `TrustedHtml` wherever code
 *   marked a value.
 */
export type { EmailTemplateData } from "nextly";

/**
 * @experimental AI tasks.
 *
 * A plugin declares what an AI task needs (its input and output shapes, a
 * model role, fixed instructions, the fields it reads and where its result
 * goes) and lists it in `contributes.aiTasks`. The AI package's run pipeline
 * calls the model, checks the answer and writes the result; the task's
 * `toResult` gets only the checked output and reads of content as the person
 * the run acts as, never a write, a provider, a key or a network client. Held experimental until the first AI feature
 * has shipped and been used.
 */
export type {
  AITaskAbilities,
  AITaskContentReader,
  AITaskContext,
  AITaskCostHint,
  AITaskDeclaration,
  AITaskOfPlugin,
  AITaskPerson,
  AITaskResultTarget,
  AITaskShape,
} from "nextly";

/**
 * @experimental Declare an AI task for `contributes.aiTasks`. Returns the
 *   task as given; it exists so the task's `toResult` is typed by its own
 *   output shape.
 */
export function defineAITask<
  Input extends AITaskShape,
  Output extends AITaskShape,
>(task: AITaskDeclaration<Input, Output>): AITaskDeclaration<Input, Output> {
  return task;
}

/**
 * @experimental Run an AI task from a plugin's own code, as somebody.
 *
 * `runAITaskAs` runs it as a route's `await ctx.caller.identity()`, or as the
 * `runAs` a run kind's step is handed, judged as any caller of
 * `nextly.ai.run`: never as trusted code. `aiTaskStatusAs` says whether
 * they may run it on a collection, `checkBulkAIJobAs` refuses a caller who may
 * not run bulk AI jobs, and `describeAITask` says what a registered task is,
 * or undefined where there is none by that name. Held experimental
 * until a feature runs its tasks through them.
 */
export {
  aiTaskStatusAs,
  checkBulkAIJobAs,
  describeAITask,
  runAITaskAs,
} from "nextly";
export type { AIRunOutput, AITaskDescribed, AITaskRunAsked } from "nextly";

/**
 * @experimental Operations: what a plugin adds to Nextly's one operation list,
 * each becoming a `nextly <noun> <verb>` command and an agent tool. A plugin
 * declares each with `defineOperation` and lists it in
 * `contributes.operations`: its ID, command words, input and output schemas,
 * risk level (`RiskLevel`), effects (`OperationEffects`), the doors it runs on
 * (`Door`), the permission it needs, and at least one example. Its `plan` and
 * `run` stay in the plugin, and the run path calls them as the person the run
 * acts as, after the same checks as a core operation's. Held experimental
 * until Nextly's own plugins add their commands through it.
 *
 * `OperationAICaller` is who a run acts as for the AI functions here
 * (`runAITaskAs`): handed, as `context.aiCaller`, only to an operation of the
 * plugin that provides AI.
 */
export type {
  Door,
  OperationAICaller,
  OperationEffects,
  PluginOperationDefinition as OperationDefinition,
  RiskLevel,
} from "nextly";

/**
 * @experimental Declare an operation for `contributes.operations`. Returns
 *   the declaration as given; it exists so the examples, the raise rules and
 *   `plan` and `run` are typed by the operation's own input and output
 *   schemas.
 */
export function defineOperation<
  In extends StandardSchema,
  Out extends StandardSchema,
>(
  definition: PluginOperationDefinition<In, Out>
): PluginOperationDefinition<In, Out> {
  return definition;
}
