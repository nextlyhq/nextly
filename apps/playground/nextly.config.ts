/**
 * Nextly Playground Configuration
 *
 * Internal contributor playground for the Nextly monorepo. NOT a
 * template for end-user projects — see templates/blog for that.
 *
 * Collections Posts, Categories, Tags, BlockPages (defined here) plus Media and
 * Users (core, registered automatically), three singles (Homepage,
 * LandingPage, SiteSettings) and the Seo field group. SiteSettings and Seo
 * are registered as a pair on purpose: SiteSettings embeds Seo through a
 * field-group field, so together they exercise the embed path a field group
 * registered on its own would never reach. Dev-harness plugins — page
 * builder, form builder, and a styling fixture — exercise the plugin
 * surfaces; the playground otherwise stays minimal so a broken change is
 * easy to spot.
 *
 * Storage falls through to the local-disk default when no cloud env
 * vars are set (handled by packages/nextly/src/storage/env-config.ts).
 *
 * admin.devAutoLogin makes the contributor land on /admin already
 * logged in. It is hard-blocked in production by the framework's
 * session handler — even if NODE_ENV ends up wrong on a deploy, the
 * runtime ignores this field. See packages/nextly/src/auth/handlers/session.ts.
 */

import { ai } from "@nextlyhq/plugin-ai";
import { formBuilder } from "@nextlyhq/plugin-form-builder";
import { mcpPlugin } from "@nextlyhq/plugin-mcp";
import { blocks, pageBuilder } from "@nextlyhq/plugin-page-builder";
import { seoPlugin } from "@nextlyhq/plugin-seo";
import {
  defineCollection,
  defineConfig,
  date,
  defineSingle,
  reviewWorkflow,
  text,
  textarea,
  upload,
} from "nextly/config";

import { JOURNAL, JOURNAL_COLLECTIONS } from "./src/blog-fixture/collections";
import { Authors } from "./src/collections/authors";
import { BlockPages } from "./src/collections/block-pages";
import { BoundEntries } from "./src/collections/bound-entries";
import { BuilderFirstPages } from "./src/collections/builder-first-pages";
import { FoldedBlocksPages } from "./src/collections/folded-blocks-pages";
import { EntryArticles } from "./src/collections/entry-articles";
import { ContributionStories } from "./src/collections/contribution-stories";
import { ListStories } from "./src/collections/list-stories";
import { SummaryStories } from "./src/collections/summary-stories";
import { e2eFormSends, e2eRateLimit } from "./src/e2e-rate-limit";
import { E2E_NAMED_QUERIES } from "./src/named-queries";
import { E2E_STARTER_PAGES } from "./src/starter-pages";
import { Categories } from "./src/collections/categories";
import { DevReloadProbe } from "./src/collections/dev-reload-probe";
import { HistoryNotes } from "./src/collections/history-notes";
import { LinkedEntries } from "./src/collections/linked-entries";
import { Posts } from "./src/collections/posts";
import { Tags } from "./src/collections/tags";
import { TranslatedPages } from "./src/collections/translated-pages";
import { TranslatorNotes } from "./src/collections/translator-notes";
import { WebhookProbes } from "./src/collections/webhook-probes";
import { siteNotesWidget } from "./src/dashboard/site-notes-widget";
import { LinkCard, LinkQuote } from "./src/field-groups/related-link-groups";
import { Seo } from "./src/field-groups/seo";
import { SITE_STYLE_DEFAULTS } from "./src/lib/site-style-defaults";
import { blockFixturePlugin } from "./src/plugins/block-fixture/plugin";
import { pageCheckFixturePlugin } from "./src/plugins/page-check-fixture/plugin";
import { contributionsFixturePlugin } from "./src/plugins/contributions-fixture/plugin";
import { missingWidgetFixturePlugin } from "./src/plugins/missing-widget-fixture/plugin";
import { pageSummaryFixturePlugin } from "./src/plugins/page-summary-fixture/plugin";
import { UNPLACED_SLUG } from "./src/plugins/placement-fixture/constants";
import {
  placementFixturePlugin,
  unplacedFixturePlugin,
} from "./src/plugins/placement-fixture/plugin";
import { aiJobsFixturePlugin } from "./src/plugins/ai-jobs-fixture/plugin";
import { readingListsFixturePlugin } from "./src/plugins/reading-lists-fixture/plugin";
import { slowWidgetFixturePlugin } from "./src/plugins/slow-widget-fixture/plugin";
import { startupReadFixturePlugin } from "./src/plugins/startup-read-fixture/plugin";
import {
  releaseNotesFixturePlugin,
  whatsNewFixturePlugin,
} from "./src/plugins/item-place-fixture/plugin";
import { styleFixturePlugin } from "./src/plugins/style-fixture/plugin";
import { widgetCheckFixturePlugin } from "./src/plugins/widget-check-fixture/plugin";
import { widgetKitFixturePlugin } from "./src/plugins/widget-kit-fixture/plugin";
import { Announcement } from "./src/singles/announcement";
import { ContactDetails } from "./src/singles/contact-details";
import { Homepage } from "./src/singles/homepage";
import { LandingPage } from "./src/singles/landing-page";
import { RelatedLinks } from "./src/singles/related-links";
import { SiteSettings } from "./src/singles/site-settings";

// Set by e2e/playwright.config.ts for the suite's own server. Compared to
// "1" rather than checked for presence so an empty value reads as off.
const brandingColorsEnabled = process.env.NEXTLY_E2E_BRANDING === "1";

// Set by e2e/playwright.config.ts for the run of its own Settings › Languages
// specs (`E2E_LANGUAGES_UNLOCKED_ONLY`): the site declares no languages, so
// Settings keeps them.
const languagesInSettings = process.env.NEXTLY_E2E_LANGUAGES === "settings";

// The AI package, on the suite's own server, but for the run of the specs of
// a site without one (`E2E_AI_SITE=no-package`).
const withAIPackage =
  process.env.NEXTLY_E2E_STYLE_FIXTURE === "1" &&
  process.env.NEXTLY_E2E_NO_AI_PACKAGE !== "1";

/**
 * `node` with every `localized` flag in it cleared, its fields' included.
 * Anything not a plain object or array (a hook, a component) is kept as it is.
 */
function withoutLocalizedFlags<T>(node: T): T {
  if (Array.isArray(node)) {
    return node.map(each => withoutLocalizedFlags(each)) as T;
  }
  if (
    node === null ||
    typeof node !== "object" ||
    Object.getPrototypeOf(node) !== Object.prototype
  ) {
    return node;
  }
  const kept: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(node)) {
    if (key !== "localized") kept[key] = withoutLocalizedFlags(value);
  }
  return kept as T;
}

/**
 * `defineConfig`, given the config as written. When Settings keeps the
 * languages, its collections, Singles and field groups are made untranslated
 * first: a site that declares no languages may declare no translated content.
 */
const definePlaygroundConfig: typeof defineConfig = config =>
  defineConfig(
    languagesInSettings
      ? {
          ...config,
          collections: withoutLocalizedFlags(config.collections),
          singles: withoutLocalizedFlags(config.singles),
          fieldGroups: withoutLocalizedFlags(config.fieldGroups),
        }
      : config
  );

/**
 * Plugins this playground registers only when asked, by name, in a
 * comma-separated `NEXTLY_PLAYGROUND_PLUGINS` (`seo`, `reading-lists`). Off by
 * default: each
 * one adds fields, routes or dashboard cards that a contributor's daily
 * `pnpm dev:app` and every other browser spec would otherwise meet.
 * `e2e/playwright.config.ts` names the ones the suite's own server runs with.
 */
const playgroundPlugins = new Set(
  (process.env.NEXTLY_PLAYGROUND_PLUGINS ?? "")
    .split(",")
    .map(name => name.trim())
    .filter(name => name !== "")
);
const seoPluginEnabled = playgroundPlugins.has("seo");
/**
 * The reading-lists fixture: a plugin with tables of its own, their migration
 * modules and a hidden column on Posts, for trying the plugin schema surface
 * and its install commands against this site (see its `plugin.ts`). Its
 * integration test runs it on a scratch site of its own, not this one.
 */
const readingListsEnabled = playgroundPlugins.has("reading-lists");

/**
 * The collection and the Single the SEO plugin extends here, registered with
 * it. Their own rather than Posts or a Single another spec edits, so the `seo`
 * group and the SEO tab the plugin adds reach no entry form, list or count
 * another spec reads. Each page has an address and an excerpt, so its tab has
 * automatic values to show.
 */
const SeoPages = defineCollection({
  slug: "seo-pages",
  labels: { singular: "SEO page", plural: "SEO pages" },
  fields: [
    text({ name: "title", label: "Title", required: true }),
    text({ name: "slug", label: "Slug" }),
    textarea({ name: "excerpt", label: "Excerpt" }),
    text({ name: "author", label: "Author" }),
    date({ name: "publishedAt", label: "Published at" }),
    upload({ name: "coverImage", label: "Cover image", relationTo: "media" }),
    // A Page Builder field after the excerpt, so these pages still open as a
    // form while the builder can open them too: the builder's SEO tab is then
    // the plugin's own, as on the entry page, for builder-seo-tab.spec.ts.
    blocks({ name: "body", label: "Body" }),
  ],
  publicAddress: "/seo/{slug}",
});
/**
 * A collection a workflow holds: the preset `review` workflow (Drafting, In review, Approved),
 * so the editor's next step, the review panel and the publish gate can be shown and tested.
 * Its own collection rather than one another spec publishes, which the workflow would hold.
 * Registered for the e2e run and the visual check only, by the fixture switch.
 */
const ReviewedNotes = defineCollection({
  slug: "reviewed-notes",
  labels: { singular: "Reviewed note", plural: "Reviewed notes" },
  status: true,
  versions: { drafts: true },
  fields: [
    text({ name: "title", label: "Title", required: true }),
    textarea({ name: "summary", label: "Summary" }),
  ],
  workflow: reviewWorkflow(),
});

/**
 * The same workflow, under a name of its own, over a collection kept per language: each language
 * is submitted and approved by itself, for the browser test of its review on its translation page.
 * Reviewed notes are in one language, and a workflow on another spec's collection would hold what
 * that spec publishes.
 */
const ReviewedTranslations = defineCollection({
  slug: "reviewed-translations",
  labels: {
    singular: "Reviewed translation",
    plural: "Reviewed translations",
  },
  localized: true,
  status: true,
  versions: { drafts: true },
  fields: [
    text({ name: "title", label: "Title", required: true }),
    textarea({ name: "summary", label: "Summary" }),
  ],
  workflow: reviewWorkflow({
    slug: "translation-review",
    label: "Translation review",
  }),
});

/**
 * A translated collection a workflow holds: each language and the fields every language shares
 * stand in a stage of their own, so the Languages panel's stages can be shown and tested. Its
 * own workflow rather than the notes' `review`, so the settings each is given never meet.
 * Registered for the e2e run and the visual check only, by the fixture switch.
 */
const ReviewedPages = defineCollection({
  slug: "reviewed-pages",
  labels: { singular: "Reviewed page", plural: "Reviewed pages" },
  localized: true,
  status: true,
  versions: { drafts: true },
  fields: [
    text({ name: "title", label: "Title", required: true, localized: true }),
    textarea({ name: "summary", label: "Summary", localized: true }),
    text({ name: "reference", label: "Reference" }),
  ],
  workflow: reviewWorkflow({
    slug: "translated-review",
    label: "Translated review",
  }),
});

/**
 * Pages a workflow holds, each opening in the page editor: its Page Builder
 * field first, so the editor's own Publish, review steps and "Ready to
 * publish?" can be shown and tested in both of its views. Its own workflow,
 * so the settings each workflow is given never meet another spec's.
 * Registered for the e2e run and the visual check only, by the fixture switch.
 */
const ReviewedLayouts = defineCollection({
  slug: "reviewed-layouts",
  labels: { singular: "Reviewed layout", plural: "Reviewed layouts" },
  status: true,
  versions: { drafts: true },
  fields: [
    blocks({ name: "content", label: "Content" }),
    text({ name: "title", label: "Title", required: true }),
    textarea({ name: "summary", label: "Summary", required: true }),
  ],
  workflow: reviewWorkflow({
    slug: "layout-review",
    label: "Layout review",
  }),
});

/**
 * A Single that opens in the page editor and keeps drafts, so its History can
 * restore a version as the draft: the playground's Landing Page keeps a
 * Draft / Published lifecycle without drafts, where a restore is refused.
 * Registered for the e2e run and the visual check only, by the fixture switch.
 */
const DraftedLanding = defineSingle({
  slug: "drafted-landing",
  label: { singular: "Drafted landing" },
  status: true,
  versions: { drafts: true },
  fields: [
    text({ name: "title", label: "Title" }),
    blocks({ name: "layout", label: "Layout" }),
  ],
});

/**
 * A kind of listing page hidden from search as a whole, as tag pages often are.
 * Labelled apart from the blog's own Tags, so the menu and tables never list
 * two collections of one name.
 */
const SeoTags = defineCollection({
  slug: "seo-tags",
  labels: { singular: "SEO tag", plural: "SEO tags" },
  fields: [
    text({ name: "title", label: "Title", required: true }),
    text({ name: "slug", label: "Slug" }),
    textarea({ name: "description", label: "Description" }),
  ],
  publicAddress: "/seo/tag/{slug}",
});
const SeoHome = defineSingle({
  slug: "seo-home",
  label: { singular: "SEO home" },
  fields: [
    text({ name: "title", label: "Title" }),
    textarea({ name: "summary", label: "Summary" }),
  ],
});

/**
 * Extra plain collections for the admin speed check's comparison of a start
 * with few entities and with many (`e2e/admin-speed`): a start's work must not
 * grow with the number of collections, and this is how that check adds them.
 * `NEXTLY_SPEED_EXTRA_COLLECTIONS` is a count, unset or 0 everywhere else, so
 * no other run or contributor sees them.
 */
const speedExtraCollections = Array.from(
  {
    length: Math.max(
      0,
      Number(process.env.NEXTLY_SPEED_EXTRA_COLLECTIONS) || 0
    ),
  },
  (_, index) =>
    defineCollection({
      slug: `speed-extra-${index + 1}`,
      labels: {
        singular: `Speed extra ${index + 1}`,
        plural: `Speed extras ${index + 1}`,
      },
      fields: [text({ name: "title", label: "Title", required: true })],
    })
);

/**
 * The page builder, as one instance, so the site's routes can hand their
 * pages this site's own named queries (`namedQueriesOf`) and never another
 * site's served from the same process.
 */
export const pageBuilderPlugin = pageBuilder({
  siteStyle: SITE_STYLE_DEFAULTS,
  // The browser suite's server counts ten times the form sends a minute, by
  // the same switch as its REST limits: its workers share one address.
  ...e2eFormSends(process.env.NEXTLY_E2E_RATE_LIMIT),
  // A site that draws its header and footer in code, for the browser tests
  // of that mode alone (`NEXTLY_E2E_SITE_HEADER_FOOTER=code`); the Page
  // Builder's own sets otherwise, as a default install has.
  ...(process.env.NEXTLY_E2E_SITE_HEADER_FOOTER === "code"
    ? { siteHeaderFooter: "code" as const }
    : {}),
  // The browser tests' custom sources, registered by the same switch as
  // the collections and the Single they read.
  ...(process.env.NEXTLY_E2E_STYLE_FIXTURE === "1"
    ? { namedQueries: [...E2E_NAMED_QUERIES] }
    : {}),
  // The browser tests' starter page, by the same switch: an empty page
  // started from it. The page builder's own five, off by default, are turned
  // on there too, so the browser tests reach them as a site that turns them
  // on does; the playground otherwise offers none, as a default install.
  ...(process.env.NEXTLY_E2E_STYLE_FIXTURE === "1"
    ? { starterPages: [...E2E_STARTER_PAGES], builtInStarterPages: true }
    : {}),
  pagePreviewPath: "/{slug}",
  // Each post is served at `/blog/<its slug>` by the same route as the pages,
  // drawn with the Posts template once one is published.
  // The Entry content fixture's articles at `/articles/<slug>`, and the blog
  // fixture's posts at `/journal/<slug>`, with it.
  templates: {
    addresses: {
      posts: "/blog",
      ...(process.env.NEXTLY_E2E_STYLE_FIXTURE === "1"
        ? {
            "entry-articles": "/articles",
            // The blog fixture's posts, rebuilt with their template.
            [JOURNAL.posts]: "/journal",
          }
        : {}),
    },
  },
  // The route that draws the editor's canvas inside this site's layout.
  canvasPath: "/page-builder-canvas",
  // The browser suite's stand-in Google Fonts catalogue, so adding a font
  // there never reaches the real one. Unset everywhere else: the plugin's
  // defaults (Fontsource and jsDelivr) apply.
  ...(process.env.NEXTLY_E2E_FONT_CATALOGUE === undefined
    ? {}
    : {
        fonts: {
          catalogue: {
            api: process.env.NEXTLY_E2E_FONT_CATALOGUE,
            files: process.env.NEXTLY_E2E_FONT_CATALOGUE,
          },
        },
      }),
});

export default definePlaygroundConfig({
  admin: {
    // Under the e2e suite only: the placement fixture's second plugin put in
    // the retired Plugins place, as an older site's config would, so its pages
    // get no menu link and a development start warns about each. The value is
    // no longer one the type offers, which is the point.
    ...(process.env.NEXTLY_E2E_STYLE_FIXTURE === "1"
      ? {
          pluginOverrides: {
            [UNPLACED_SLUG]: { placement: "plugins" as never },
          },
        }
      : {}),
    branding: {
      logoUrlLight: "/Nextly_Icon_dark.svg",
      logoUrlDark: "/Nextly_Icon_Light.svg",
      logoText: "Nextly Playground",
      // Branded colors only under the e2e suite, which sets this flag.
      //
      // The admin's identity is monochrome: --nx-primary is pure black in
      // light and pure white in dark. Configuring a brand color overwrites
      // that token and every token derived from it, so a contributor running
      // the playground would see an admin no end user gets by default.
      //
      // The colors cannot simply be dropped either: they are the only thing
      // that exercises the branding path, and it stayed silently broken for
      // as long as the harness configured logos alone. Gating on the flag
      // keeps the regression cover without repainting the daily dev surface.
      ...(brandingColorsEnabled
        ? { colors: { primary: "#6366f1", accent: "#f59e0b" } }
        : {}),
    },
    devAutoLogin: {
      email: "dev@nextly.local",
      password: "DevPassword123!",
    },
    // A widget the site declares itself, offered in the Add panel like a
    // plugin's, for site-widget.spec.ts.
    dashboard: { widgets: [siteNotesWidget] },
    // The environment badge in the dashboard's header, only when a contributor
    // names one: never guessed, as an app is told to configure it.
    ...(process.env.NEXTLY_ENV_LABEL
      ? { environment: { label: process.env.NEXTLY_ENV_LABEL } }
      : {}),
  },
  // Declared here, the languages are locked: Settings › Languages only shows
  // them. The browser tests of changing them in Settings start the playground
  // with `NEXTLY_E2E_LANGUAGES=settings`, which declares none, so the site
  // starts with one language and Settings holds the rest.
  localization: languagesInSettings
    ? undefined
    : {
        locales: [
          { code: "en", label: "English" },
          { code: "es", label: "Spanish", fallbackLocale: "en" },
          // `rtl: true` renders this language's translatable fields right-to-left.
          { code: "ar", label: "Arabic", rtl: true, fallbackLocale: "en" },
        ],
        defaultLocale: "en",
        // Untranslated fields fall back to another locale's value on read (default true).
        fallback: true,
      },
  // Authors is the localized collection, registered so the i18n admin surfaces
  // (language row, copy-from, publish-all, list translation status) are
  // exercised in development rather than existing only in code.
  collections: [
    Posts,
    Categories,
    Tags,
    BlockPages,
    Authors,
    // The collection the dev-reload test edits during `next dev`; see
    // e2e/dev-reload/schema-edit.spec.ts. Off unless that test starts this app.
    ...(process.env.NEXTLY_E2E_DEV_RELOAD === "1" ? [DevReloadProbe] : []),
    // The Page Builder's default-language browser test needs a localized
    // collection with a translated blocks field; registered for the e2e run
    // only, by the same switch as the style fixture below.
    ...(process.env.NEXTLY_E2E_STYLE_FIXTURE === "1" ? [TranslatedPages] : []),
    // A collection that says its entries open in the Page Builder, for the
    // browser tests of where an entry opens; registered for the e2e run only,
    // by the same switch.
    ...(process.env.NEXTLY_E2E_STYLE_FIXTURE === "1"
      ? [BuilderFirstPages]
      : []),
    // A collection whose blocks fields are all folded out of sight, for the
    // browser test of the publish question asked about fields not drawn.
    // Registered only for that test's own run (`NEXTLY_E2E_FOLDED_BLOCKS=1`):
    // no usage count reaches such a field, so on a site holding it every
    // count is a floor and no shared style can be removed, which every other
    // run's specs would meet.
    ...(process.env.NEXTLY_E2E_FOLDED_BLOCKS === "1"
      ? [FoldedBlocksPages]
      : []),
    // A collection embedding field groups that hold a relationship and an
    // upload, for the browser test of a related item the editor cannot read
    // inside one; registered for the e2e run only, by the same switch.
    ...(process.env.NEXTLY_E2E_STYLE_FIXTURE === "1" ? [LinkedEntries] : []),
    // The history browser test needs a document with a group and an embedded
    // field group, so a past version can be read in that layout; registered
    // for the e2e run only, by the same switch.
    ...(process.env.NEXTLY_E2E_STYLE_FIXTURE === "1" ? [HistoryNotes] : []),
    // A collection the `review` workflow holds, for the browser tests and the
    // visual check of the editor under a workflow; by the same switch.
    ...(process.env.NEXTLY_E2E_STYLE_FIXTURE === "1" ? [ReviewedNotes] : []),
    // The same, kept per language; by the same switch.
    ...(process.env.NEXTLY_E2E_STYLE_FIXTURE === "1"
      ? [ReviewedTranslations]
      : []),
    // The same under its own workflow, translated, for the Languages panel's stages; by the
    // same switch.
    ...(process.env.NEXTLY_E2E_STYLE_FIXTURE === "1" ? [ReviewedPages] : []),
    // The same in the page editor, for its review steps and checks; by the
    // same switch.
    ...(process.env.NEXTLY_E2E_STYLE_FIXTURE === "1" ? [ReviewedLayouts] : []),
    // The browser test of a document editable in one language and read-only
    // in another needs a rule that answers by language; registered for the
    // e2e run only, by the same switch.
    ...(process.env.NEXTLY_E2E_STYLE_FIXTURE === "1" ? [TranslatorNotes] : []),
    // The browser test of bindings served to the public needs a list whose
    // fields include one the public may not read; registered for the e2e run
    // only, by the same switch.
    ...(process.env.NEXTLY_E2E_STYLE_FIXTURE === "1" ? [BoundEntries] : []),
    // What a template's Entry content block draws, for its browser tests.
    ...(process.env.NEXTLY_E2E_STYLE_FIXTURE === "1" ? [EntryArticles] : []),
    // The browser test of a collection list's related source needs a public,
    // page-built entry holding a public to-many relation; registered for the
    // e2e run only, by the same switch.
    ...(process.env.NEXTLY_E2E_STYLE_FIXTURE === "1" ? [ListStories] : []),
    // The browser test of a draft made from its title alone, with a second
    // required field left for publishing to ask for; by the same switch.
    ...(process.env.NEXTLY_E2E_STYLE_FIXTURE === "1" ? [SummaryStories] : []),
    // The one collection the contributions fixture's replacement applies to,
    // for the browser test of a plugin extending a page, by the same switch.
    ...(process.env.NEXTLY_E2E_STYLE_FIXTURE === "1"
      ? [ContributionStories]
      : []),
    // The one collection the browser test of an endpoint disabled after
    // failing writes, so its endpoint counts only its own missed events; by
    // the same switch.
    ...(process.env.NEXTLY_E2E_STYLE_FIXTURE === "1" ? [WebhookProbes] : []),
    // The blog template's own posts, authors, categories and tags, renamed,
    // for the browser test of its post page rebuilt with a template.
    ...(process.env.NEXTLY_E2E_STYLE_FIXTURE === "1"
      ? JOURNAL_COLLECTIONS
      : []),
    // The collection the SEO plugin extends, by the plugin's own switch.
    ...(seoPluginEnabled ? [SeoPages, SeoTags] : []),
    // The admin speed check's extra collections; none unless it asks.
    ...speedExtraCollections,
  ],
  // Announcement is the localized single WITH the draft/published lifecycle,
  // registered for the same reason Authors is: so the per-language publish
  // surfaces are exercised in development rather than existing only in code.
  singles: [
    Homepage,
    LandingPage,
    SiteSettings,
    Announcement,
    // A Single holding a relationship and an upload, for the browser test of a
    // related item the editor cannot read; registered for the e2e run only, by
    // the same switch as the style fixture below.
    ...(process.env.NEXTLY_E2E_STYLE_FIXTURE === "1" ? [RelatedLinks] : []),
    // A Single with a field the public may not read, for the browser test of
    // the editor marking a bound value a visitor will not see.
    ...(process.env.NEXTLY_E2E_STYLE_FIXTURE === "1" ? [ContactDetails] : []),
    // A Single with drafts that opens in the page editor, for the browser
    // test of its History's Restore as draft.
    ...(process.env.NEXTLY_E2E_STYLE_FIXTURE === "1" ? [DraftedLanding] : []),
    // The Single the SEO plugin extends, by the plugin's own switch.
    ...(seoPluginEnabled ? [SeoHome] : []),
  ],
  fieldGroups: [
    Seo,
    // The field groups the e2e fixtures above embed, registered by the same
    // switch.
    ...(process.env.NEXTLY_E2E_STYLE_FIXTURE === "1"
      ? [LinkCard, LinkQuote]
      : []),
  ],
  // Dev-harness plugins: page builder and form builder are what a contributor
  // works against.
  //
  // The styling fixture is registered only for the e2e run. It exists so
  // plugin-admin-styling.spec.ts can prove a plugin's admin UI is styled in the
  // real admin, and plugin-page-routing.spec.ts can resolve a deep link to a
  // plugin page. In a normal `pnpm dev:app` it is neither of those things: it
  // is a test double listed among real plugins, and it injects a showcase
  // section into the Posts collection list, both of which read as product.
  plugins: [
    // The style defaults tier: the same object the public block routes hand to
    // `loadSiteStyle`, so the validator, the canvas and the published page all
    // read one statement of this site's breakpoints.
    //
    // `pagePreviewPath` states where those pages are served, which is what lets
    // an editor mint a shareable preview link for one. It has no default and
    // cannot have one: the plugin can neither install this app's preview route
    // nor discover that `(frontend)/[[...slug]]` is mounted at the site root, so
    // passing it is the only signal available that a minted link will land.
    // Without it every page-builder share is refused at the click.
    pageBuilderPlugin,
    // `redirectRelationships` states where each collection's documents are
    // served, for the same reason `pagePreviewPath` above does and in the same
    // syntax: the plugin cannot discover that this app mounts
    // `(frontend)/[[...slug]]` at the site root. Without it a form can still
    // show a message or redirect to a typed URL, but "redirect to a page" is
    // not offered, because choosing it could only produce a form with nowhere
    // to send anyone.
    formBuilder({ redirectRelationships: { pages: "/{slug}" } }).plugin,
    // The MCP endpoint, on, so an agent client can be pointed at a local
    // install at `/admin/api/mcp` with a key from Settings › API keys. It
    // answers on the hostname of NEXT_PUBLIC_APP_URL, or on localhost when that
    // is unset, which is how the dev server and the e2e run are reached.
    mcpPlugin({ enabled: true }),
    // AI, on the suite's own server only, for the AI settings pages' browser
    // test and visual checks. Its one provider is a local stub address: an
    // OpenAI-compatible service on this machine's discard port, where nothing
    // listens, so no key is configured and no request ever leaves the machine.
    ...(withAIPackage
      ? [
          ai({
            providers: [
              {
                kind: "openai-compatible",
                id: "local-stub",
                baseURL: "http://localhost:9/v1",
              },
            ],
            roles: { writer: { provider: "local-stub", model: "stub-writer" } },
          }),
        ]
      : []),
    ...(process.env.NEXTLY_E2E_STYLE_FIXTURE === "1"
      ? [styleFixturePlugin]
      : []),
    // A plugin menu item in each place, and pages in none, for the browser
    // suite's menu-place spec.
    ...(process.env.NEXTLY_E2E_STYLE_FIXTURE === "1"
      ? [placementFixturePlugin, unplacedFixturePlugin]
      : []),
    // A plugin's own item at the rail's foot and in the person's menu, for the
    // browser suite and the visual checks, which run with the same switch.
    ...(process.env.NEXTLY_E2E_STYLE_FIXTURE === "1"
      ? [releaseNotesFixturePlugin, whatsNewFixturePlugin]
      : []),
    // The test fixtures' "Test fixture: …" dashboard widgets, for the
    // dashboard and widget-kit specs: on the suite's own server only, so a
    // contributor's dashboard never offers them. The committed component map
    // is written with them off; `widget-kit-fixture/admin.tsx` registers
    // their components from the admin route instead. To see these fixtures
    // locally, start with `NEXTLY_E2E_STYLE_FIXTURE=1` and, as the suite does,
    // `NEXTLY_GENERATED_FILES_WRITE=0`, or the dev server rewrites the
    // committed map to import them.
    ...(process.env.NEXTLY_E2E_STYLE_FIXTURE === "1"
      ? [widgetKitFixturePlugin]
      : []),
    // The widget check's page, where the e2e suite draws every widget from its
    // preview cases and checks each state's accessibility. A test page, so it
    // exists only on that suite's own server.
    ...(process.env.NEXTLY_E2E_WIDGET_CHECK === "1"
      ? [widgetCheckFixturePlugin]
      : []),
    // A plugin page that draws the AI package's parts for a job over many
    // entries, as a feature would, for the browser suite and the visual checks.
    ...(process.env.NEXTLY_E2E_STYLE_FIXTURE === "1"
      ? [aiJobsFixturePlugin]
      : []),
    // A plugin page that declares the read it makes as it opens, for the
    // browser test that a tab opening on it asks for that read inside the
    // admin's startup request. A test page, on the suite's own server only.
    ...(process.env.NEXTLY_E2E_STYLE_FIXTURE === "1"
      ? [startupReadFixturePlugin]
      : []),
    // A "Summary" field on the Page Builder's Pages, as a site adds one, for
    // the browser test of the builder's Page settings. Fixtures only.
    ...(process.env.NEXTLY_E2E_STYLE_FIXTURE === "1"
      ? [pageSummaryFixturePlugin]
      : []),
    // The "Test fixture: …" blocks in the builder's Add panel, for
    // plugin-blocks.spec.ts, by the same switch; `block-fixture/admin.tsx`
    // hands their editor modules over, as the map would.
    ...(process.env.NEXTLY_E2E_STYLE_FIXTURE === "1"
      ? [blockFixturePlugin]
      : []),
    // A plugin's own page check, listed in the builder's Page checks, for
    // builder-plugin-page-checks.spec.ts. Fixtures only.
    ...(process.env.NEXTLY_E2E_STYLE_FIXTURE === "1"
      ? [pageCheckFixturePlugin]
      : []),
    // The plugin contributions fixture (the dashed card on the dashboard, its
    // pieces on Posts, its proxy header), for the contributions specs, by the
    // same switch; `contributions-fixture/admin.tsx` registers its components.
    ...(process.env.NEXTLY_E2E_STYLE_FIXTURE === "1"
      ? [contributionsFixturePlugin]
      : []),
    // The SEO plugin as it ships, for the browser test of its dashboard card
    // and its Needs attention line, by the switch above. No sitemap: a public
    // route is not what that test is about.
    ...(seoPluginEnabled
      ? [
          seoPlugin({
            collections: [SeoPages.slug, SeoTags.slug],
            singles: [SeoHome.slug],
            sitemap: false,
            // Its pages are articles, which name their author; its tags are
            // hidden from search whole.
            structuredData: { types: { [SeoPages.slug]: { type: "article" } } },
            hiddenTypes: [SeoTags.slug],
            // Where a production build is served, so share images and
            // structured data name whole addresses; unset in development.
            ...(process.env.NEXT_PUBLIC_APP_URL
              ? { baseUrl: process.env.NEXT_PUBLIC_APP_URL }
              : {}),
          }),
        ]
      : []),
    // The reading-lists fixture, by the switch above.
    ...(readingListsEnabled ? [readingListsFixturePlugin] : []),
    // A card whose data answers as late as a spec asks, for the slow-card
    // spec; off in a contributor's dev server, where it would be a test double.
    ...(process.env.NEXTLY_E2E_SLOW_WIDGET === "1"
      ? [slowWidgetFixturePlugin]
      : []),
    // Refuses the admin by design (a widget whose component the committed map
    // lacks), so only the component-map e2e spec's own server turns it on.
    ...(process.env.NEXTLY_E2E_MISSING_WIDGET === "1"
      ? [missingWidgetFixturePlugin]
      : []),
  ],
  typescript: {
    outputFile: "./src/types/nextly-types.ts",
  },
  // The product's REST limits, unless the browser suite's server asks for
  // its higher ones (`NEXTLY_E2E_RATE_LIMIT=1`; see `src/e2e-rate-limit.ts`).
  ...e2eRateLimit(process.env.NEXTLY_E2E_RATE_LIMIT),
  db: {
    schemasDir: "./src/db/schemas/collections",
    migrationsDir: "./src/db/migrations",
  },
});
