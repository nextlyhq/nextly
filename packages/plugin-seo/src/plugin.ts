/**
 * `@nextlyhq/plugin-seo` — the first-party SEO plugin for Nextly.
 *
 * Opt-in and framework-agnostic (zero `next` dependency): it adds an SEO field
 * group to the collections you name, so it stays usable in every deployment
 * mode (integrated site, headless, internal admin).
 *
 * @module plugin
 */
import { resolve } from "node:path";

import {
  definePlugin,
  EXTENSION_SWITCH_SERVICE,
  group,
  isSecret,
  NextlyError,
  type ExtensionSwitch,
  type FieldConfig,
  type PageMetadataInput,
  type PageMetadataResolver,
  type PluginContext,
  type PluginContributions,
  type PluginDefinition,
  type PluginRoute,
  type Secret,
} from "@nextlyhq/plugin-sdk";
import { z } from "zod";

// The version and the Nextly ranges come from package.json, so the definition can never drift
// from what ships: the version is the package's own, and the ranges are its declaration's, which
// `nextly plugins add` and `nextly plugins search` read before any code runs. One range each,
// stated once, so the declaration and the definition can't differ.
import {
  nextly as PLUGIN_DECLARATION,
  version as PLUGIN_VERSION,
} from "../package.json";

import {
  CATCH_UP_TRANSACTION_BOUNDS,
  forgetCatchUpFingerprint,
  lastCatchUp,
  startCatchUp,
} from "./address-record/catch-up";
import { addressRecordCollection } from "./address-record/collection";
import {
  ADDRESSES_MOVED,
  REDIRECTS_CHANGED,
  addressRecord,
  releaseOnCollectionDelete,
} from "./address-record/participant";
import { startRecheck } from "./address-record/recheck";
import {
  ADDRESS_RECORD_CACHE_PART,
  ADDRESS_RECORD_CHANGED,
  prepareRecordMove,
  recordReady,
} from "./address-record/store";
import { seoArchive } from "./archive";
import { BULK_PAGE } from "./bulk/contract";
import { bulkRoutes } from "./bulk/route";
import { readCodeListing } from "./code-pages/code-listing";
import { codePagesCollection } from "./code-pages/collection";
import {
  keepCodeRoutes,
  withCodePageConnections,
} from "./code-pages/connections";
import { PAGES_PAGE, PAGES_PAGE_HREF } from "./code-pages/contract";
import { codePageRoutes } from "./code-pages/route";
import { readCodeBuild, type ReadCodeRoutes } from "./code-pages/routes";
import {
  statedAddressesOf,
  type CodeAddressesOption,
} from "./code-pages/stated";
import { codeAddressOf } from "./code-pages/store";
import {
  indexNowKeyProxyHandler,
  indexNowKeyRoutes,
  watchForIndexNow,
} from "./connections/indexnow";
import { INDEXNOW_HOST } from "./connections/indexnow-send";
import { searchConsoleRoutes } from "./connections/search-console";
import {
  SEARCH_CONSOLE_HOSTS,
  type GoogleClient,
} from "./connections/search-console-send";
import { CONNECTION_SECRETS, connectionSettings } from "./connections/store";
import { watchContentDates } from "./content-dates/hooks";
import { startFingerprintUpgrade } from "./content-dates/upgrade";
import { withFeedLinks } from "./feeds/head";
import {
  checkedFeeds,
  type CheckedFeed,
  type FeedOption,
} from "./feeds/options";
import { defaultSeoFields } from "./fields";
import { importRoutes } from "./import/route";
import { withLanguageLinks } from "./languages/head";
import { notFoundCollection } from "./not-found/collection";
import { moveLoggedRows } from "./not-found/log";
import { keepSeoContext } from "./not-found/report";
import { plainCopyProxyHandler, plainCopyRoute } from "./outputs/ai-outputs";
import { withCopyLink } from "./outputs/copy-link";
import { listPages, type ListedPagesService } from "./outputs/listing";
import type { AiCrawlerChoice } from "./outputs/robots";
import { siteServesOwnRobots } from "./outputs/robots-owner";
import {
  rootFileRoutes,
  sitemapResponse,
  type RootFilesConfig,
} from "./outputs/root-routes";
import {
  EMPTY_SITEMAP_BYTES,
  SITEMAP_LIMITS,
  type SitemapLimits,
} from "./outputs/sitemap-files";
import { withVerification } from "./outputs/verification";
import { checklistRoutes } from "./overview/checklist";
import {
  IMPORT_PAGE,
  INSPECT_PAGE,
  OVERVIEW_PAGE,
  OVERVIEW_PAGE_HREF,
  SETUP_PROGRESS_ROUTE_PATH,
} from "./overview/contract";
import {
  CHECK_SEO_PERMISSION,
  holdsPageSeo,
  MANAGE_SEO_PERMISSION,
  seoPermissionDeclarations,
} from "./permissions";
import { problemsForCard } from "./problems/card-source";
import { PROBLEMS_PAGE, PROBLEMS_PAGE_HREF } from "./problems/contract";
import { watchSaves } from "./problems/hooks";
import { registerSeoPageChecks } from "./problems/page-check-provider";
import { problemRoutes } from "./problems/route";
import { problemsCollection } from "./problems/store";
import { RECEIVED_PAGE } from "./received/contract";
import { receivedRoutes } from "./received/route";
import { verificationCheckRoute } from "./received/verification-check";
import { redirectsCollection } from "./redirects/collection";
import { REDIRECTS_PAGE, REDIRECTS_PAGE_HREF } from "./redirects/contract";
import { heldRedirectKeys } from "./redirects/held-keys";
import {
  redirectsProxyHandler,
  type GoneAnswerOptions,
} from "./redirects/proxy-handler";
import { proxySeenNotes } from "./redirects/proxy-seen";
import { redirectRoutes } from "./redirects/routes";
import { PAGE_BUILDER_PLUGIN } from "./resolver/design-level";
import type { TitleFields } from "./resolver/own-name";
import type { SiteRules } from "./resolver/page-levels";
import { seoPageMetadata, type ReadRules } from "./resolver/provider";
import { withSeoOff } from "./resolver/seo-off";
import { routeValuesCollection } from "./route-values/collection";
import { withRouteValues } from "./route-values/record";
import { seoSchema, seoSchemaPlugin } from "./schema/definition";
import { seoExtendClauses, seoTypesOf, type SeoTypes } from "./seo-types";
import { aiFilesPreviewRoute } from "./settings/ai-files-route";
import {
  contentTypesRoute,
  settingsDocumentRoute,
} from "./settings/content-types-route";
import { SETTINGS_PAGE, SETTINGS_PAGE_HREF } from "./settings/contract";
import {
  listingOrigins,
  robotsRulesCheckRoute,
  sitemapPaths,
} from "./settings/robots-rules-route";
import {
  readBrandFacts,
  readSeoRules,
  readVerificationTags,
  rememberSettingsSingle,
  setupWaiting,
} from "./settings/rules";
import { seoOffKeys, seoOffTypes } from "./settings/seo-off";
import { seoSettingsSingle } from "./settings/single";
import { socialCardFromSettings } from "./settings/social-card-rules";
import { structuredDataFromSettings } from "./settings/structured-data-rules";
import {
  resolveBaseOrigin,
  type SitemapOptions,
  type UrlForEntry,
} from "./sitemap";
import {
  socialCardRulesFromOptions,
  withSocialCard,
  type SocialCardOptions,
} from "./social/card";
import { shareCardRoute } from "./social/card-route";
import { shareImageRoute } from "./social/route";
import { decideStanding, stagingGuard } from "./staging/guard";
import { keepStartWork, lastStartWork } from "./start-work";
import { warnOfLeftOut } from "./structured-data/left-out";
import { withStructuredData } from "./structured-data/provider";
import { relatedRequestsOf } from "./structured-data/related";
import {
  checkedTypeRules,
  rulesFromOptions,
  type ReadStructuredDataRules,
  type StructuredDataBrand,
} from "./structured-data/rules";
import {
  checkedSiteNodes,
  type SeoStructuredDataOptions,
} from "./structured-data/site-nodes";
import { warnOfUnknownBusinessTypes } from "./structured-data/unknown-business-types";
import { seoTabParts } from "./tab/install";
import { SEO_GROUP } from "./tab/typed";
import {
  PAGE_BUILDER_SEARCH,
  PAGE_BUILDER_TAB,
} from "./template/contributions";
import { seoTemplateRoute } from "./template/route";
import {
  SEO_PROBLEMS_ATTENTION_ID,
  seoIssuesSetup,
  seoIssuesWidget,
  seoProblemsAttentionItem,
} from "./widget-card";

export interface SeoPluginOptions {
  /**
   * The collections to extend with the SEO field group, where the site names
   * its types. SEO is then added ONLY to these and to `singles`: types you do
   * not name are untouched.
   *
   * Leave both `collections` and `singles` out to add SEO to every collection
   * and Single the site defines, in code or in the Schema Builder, now or
   * later, and to a plugin's collection that holds the site's pages (such as
   * Page Builder's `pages`). Users, media and plugins' other collections never
   * get it. Removing a list moves a site to every type: run
   * `nextly migrate:create` and `nextly migrate` after.
   */
  collections?: string[];
  /**
   * The Singles to extend with the SEO field group, such as a homepage, where
   * the site names its types. None when absent and `collections` is given. A
   * Single's page gets the same SEO tab a collection's has.
   */
  singles?: string[];
  /**
   * @experimental Where the site names no `collections` or `singles`: types
   * to leave without SEO, by slug, such as an internal log. A type left out
   * before its first migration gets no SEO column; one left out later keeps
   * its column and values, unused, until `nextly prune` drops them.
   */
  exclude?: string[];
  /**
   * @experimental Where the site names no `collections` or `singles`: a
   * plugin's collections to add SEO to as well, by slug. For a plugin
   * collection whose pages are public but which its plugin does not mark as
   * the site's content; Page Builder's `pages` needs no entry here.
   */
  include?: string[];
  /**
   * The fields placed INSIDE the `seo` group. Defaults to
   * {@link defaultSeoFields}. Custom fields are still nested under `seo` (e.g. a `focusKeyword`
   * override lands at `entry.seo.focusKeyword`), so consumers always read SEO
   * data from one predictable place.
   */
  fields?: FieldConfig[];
  /**
   * Refuse a save of a title or description wider than Google shows of it:
   * about 600 px of a title and 920 px of a description, measured in the
   * font Google draws them in, the measure the SEO tab and the problem list
   * warn by. Off by default: search engines cut a wider one to fit rather
   * than refusing it, so it is saved and named as a warning in the SEO tab
   * and the problem list. Applies to the default fields; a site passing its
   * own `fields` sets its own `validate` or `maxLength` on them.
   */
  hardLengthLimits?: boolean;
  /**
   * The site's production origin (e.g. "https://example.com", no trailing
   * slash): every address the sitemap lists, and the sitemap's address in
   * robots.txt, are made absolute against it. When omitted, each request's own
   * origin is used — correct for a single-origin deployment, but wrong behind
   * a proxy that rewrites the host, so set it explicitly there.
   */
  baseUrl?: string;
  /**
   * @deprecated The sitemap lists each page at the public address its content
   * type declares (`publicAddress`), the same address its canonical names, so
   * this no longer shapes it. Declare `publicAddress` on the collection
   * instead. `buildSitemapUrls` still reads it.
   */
  urlFor?: UrlForEntry;
  /**
   * @deprecated As {@link SeoPluginOptions.urlFor}: the sitemap lists each
   * page at the address its content type declares (`publicAddress`).
   * `buildSitemapUrls` still reads it. Typed from {@link SitemapOptions}, which
   * it is passed to unchanged.
   */
  basePath?: SitemapOptions["basePath"];
  /**
   * Controls the sitemap, served at `/sitemap.xml`. `true` (the default) lists
   * every published page of each content type that declares a public address,
   * Singles included. `false` serves none. Pass `{ collections: [...] }` to
   * list only those collections' pages.
   *
   * Past `maxUrlsPerFile` addresses or `maxBytesPerFile` bytes (the protocol's
   * 50,000 and 50 MB by default, and never more), `/sitemap.xml` is a sitemap
   * index naming each file as `/sitemap.xml?page=<n>`.
   *
   * The sitemap is PUBLIC and lists every published page's address, read as
   * the system, so it bypasses per-collection read access. A content type
   * that declares a public address states that its pages are public; narrow
   * this list, or hide the type, for any that should not be enumerable.
   */
  sitemap?:
    | boolean
    | {
        collections?: string[];
        maxUrlsPerFile?: number;
        maxBytesPerFile?: number;
      };
  /**
   * @experimental Serve `/robots.txt`. On by default. It lets search engines
   * read every page but the admin, asks AI crawlers what `aiCrawlers` says,
   * and names the sitemap by its absolute address.
   */
  robots?: boolean;
  /**
   * @experimental What robots.txt asks AI crawlers: `"all"` (the default)
   * lets every one read the site; `"search"` asks those that collect pages to
   * train AI models to stay away, while tools that answer questions may still
   * read and cite pages; `"block"` asks every known one to stay away. These
   * are requests that crawlers may ignore. Asking Google not to train
   * (`Google-Extended`) also limits what Gemini can use; Google Search is not
   * affected by any of them.
   */
  aiCrawlers?: AiCrawlerChoice;
  /**
   * @experimental Content types hidden from search as a whole: every page of
   * one is served `noindex` and left out of the sitemap, whatever the page's
   * own setting, and returns to its own setting once the type is shown again.
   * A collection's slug, such as `"tags"`, or `"single:<slug>"` for a Single.
   */
  hiddenTypes?: string[];
  /**
   * @experimental Each content type's structured data type, the fields that
   * hold each detail it needs, and the brand facts every page names, until the
   * SEO settings hold them. Keyed by collection slug, or `single:<slug>`:
   *
   * ```ts
   * seoPlugin({
   *   collections: ["posts"],
   *   baseUrl: "https://example.com",
   *   structuredData: {
   *     brand: { name: "Example", profiles: [{ url: "https://x.com/example" }] },
   *     types: {
   *       posts: {
   *         type: "blogPosting",
   *         details: { blogPosting: { author: "writer", datePublished: "date" } },
   *       },
   *     },
   *   },
   * });
   * ```
   *
   * Structured data is written with absolute addresses, so `baseUrl` is
   * needed for any to be served.
   *
   * `nodes` adds the site's own nodes to each page's graph, linked to the
   * plugin's by `@id` (see {@link SeoStructuredDataOptions.nodes}).
   */
  structuredData?: SeoStructuredDataOptions;
  /**
   * @experimental What every page's social card states beyond the page:
   * the site's name, until one is saved in the SEO settings, the language
   * of a page the route read in no particular language, as a language tag,
   * and the site's X account, as `twitter:site`.
   *
   * ```ts
   * seoPlugin({
   *   collections: ["posts"],
   *   baseUrl: "https://example.com",
   *   socialCard: { siteName: "Example", language: "en-US", xAccount: "@example" },
   * });
   * ```
   *
   * A share image stored with a path from the root is stated on the site's
   * production address, else on `baseUrl`, since a network reading the card
   * needs its full address.
   */
  socialCard?: SocialCardOptions;
  /**
   * @experimental Give a page's SEO a permission of its own, one per content
   * type SEO is added to: `edit-seo-<slug>`, such as `edit-seo-posts`. A
   * role that may update a type's pages changes their SEO only while it also
   * holds that type's permission; without it the rest of each page is saved
   * and its SEO stays as it was, and the SEO tab shows it read-only.
   *
   * Off by default: whoever may edit a page changes its SEO, as before. The
   * built-in Editor and Author roles never hold a plugin's permissions, so a
   * site that turns this on gives the people who should change SEO a role
   * of its own that holds it. Admin and Super Admin hold every one.
   */
  pagePermissions?: boolean;
  /**
   * @experimental The field each content type's pages are named from, by
   * the type's key: a collection's slug, or `"single:<slug>"`. A field's
   * name, or a dotted path into a group (`"hero.heading"`). The page's own
   * name is what `{Title}` stands for in a title pattern, what structured
   * data names the page, and what llms.txt, llms-full.txt and plain-text
   * copies list it as.
   *
   * Without it a type's pages are named from the field its admin names its
   * entries by (`admin.useAsTitle`), else `title`, `name` or `heading`. A
   * Single's `title` that Nextly keeps for it, filled from its label ("Blog
   * Page"), names its page only where nothing else does: the title its
   * route gives it comes first.
   *
   * ```ts
   * seoPlugin({
   *   titleFields: { "single:blog": "hero.heading", posts: "headline" },
   * });
   * ```
   */
  titleFields?: Record<string, string>;
  /**
   * @experimental Where `next build` writes, relative to the app's
   * directory: `.next` unless the app's `next.config` sets `distDir`. The
   * pages the site's routes render from their own code are read from it,
   * for Pages and the sitemap.
   */
  nextBuildDir?: string;
  /**
   * @experimental Pages built in code that no build names, and the Markdown
   * a page built in code's plain-text copy is made of, by route as Next.js
   * names it, route groups left out. A route's params, as its
   * `generateStaticParams` would name them, list its pages in the sitemap,
   * llms.txt and Pages: for a route rendered on demand, such as one whose
   * pages come from a database. Stating a route says it calls
   * `seoMetadata`. A `markdown` function makes the copy of any page the
   * route serves, from its address and params; the plugin adds the front
   * matter. Params missing a part of the route list no page, with a
   * warning.
   *
   * ```ts
   * seoPlugin({
   *   codeAddresses: {
   *     "/products/[slug]": async () =>
   *       (await products()).map(product => ({ slug: product.slug })),
   *     "/docs/[[...slug]]": {
   *       params: () => source.generateParams(),
   *       markdown: ({ params }) => docsMarkdown(params.slug),
   *     },
   *   },
   * });
   * ```
   *
   * A page a production build rendered with `seoMetadata` needs no entry
   * here: the build records it, in the database, for the running site.
   */
  codeAddresses?: CodeAddressesOption;
  /**
   * @experimental The address of the site's own page to show for an address
   * made Gone on SEO › Redirects, such as `"/gone"`. The Proxy reads that
   * page and answers with it and status 410, so a visitor following an old
   * link sees the site's design; search engines read the status alone.
   * Without it, or where the page can't be read or doesn't answer 200, the
   * answer is a short plain page, with status 410 all the same. Keep the
   * page itself out of search: hide it on SEO › Pages.
   */
  gonePage?: string;
  /**
   * @experimental The Google sign-in Search Console is connected with, from
   * a Google Cloud OAuth client of the "Web application" kind. Without it,
   * the Connections tab says Search Console needs one. Keep the secret out
   * of the code: read it from the environment, wrapped in `secret()`.
   *
   * ```ts
   * seoPlugin({
   *   collections: ["posts"],
   *   searchConsole: {
   *     clientId: process.env.GOOGLE_CLIENT_ID ?? "",
   *     clientSecret: secret(process.env.GOOGLE_CLIENT_SECRET ?? ""),
   *   },
   * });
   * ```
   */
  searchConsole?: { clientId: string; clientSecret: string | Secret<string> };
  /**
   * @experimental The site's RSS 2.0 feeds, by name: where each is served,
   * what it is made from and how many of the newest items it holds. A
   * source is a collection's slug, whose published pages the sitemap lists
   * and the public may read, or a function giving items built in code.
   *
   * ```ts
   * seoPlugin({
   *   collections: ["posts"],
   *   baseUrl: "https://example.com",
   *   feeds: {
   *     blog: { path: "/blog/feed.xml", title: "Example blog", sources: ["posts"] },
   *     changelog: {
   *       path: "/changelog/feed.xml",
   *       sources: [async () => (await releases()).map(release => ({
   *         id: `release:${release.version}`,
   *         title: release.title,
   *         url: `/changelog#${release.version}`,
   *         published: release.date,
   *       }))],
   *     },
   *   },
   * });
   * ```
   *
   * A feed is served at `/feed.xml` or `feed.xml` in one folder, which
   * `withNextly` sends to the plugin where the site serves nothing there.
   * Every page's head links `/feed.xml`; a feed elsewhere is linked from its
   * listing page (its `link`, its folder by default) and the pages it is
   * made from, unless `everyPage` says otherwise. llms.txt names each feed.
   */
  feeds?: Record<string, FeedOption>;
}

/**
 * The value a client secret holds: wrapped in `secret()`, or as typed. A
 * wrapper made by another copy of the SDK than the plugin's, which a site
 * installing its own may load, is not an instance of the plugin's class, so
 * it is read by its `reveal()` too.
 */
function revealed(value: string | Secret<string>): unknown {
  if (isSecret(value)) return value.reveal();
  if (typeof value === "object" && value !== null) {
    const reveal: unknown = Reflect.get(value, "reveal");
    if (typeof reveal === "function") return Reflect.apply(reveal, value, []);
  }
  return value;
}

/** The Google sign-in `options` name, or none; a blank one is refused at boot. */
function googleClientOf(options: SeoPluginOptions): GoogleClient | undefined {
  const named = options.searchConsole;
  if (named === undefined) return undefined;
  const secretValue = revealed(named.clientSecret);
  const clientSecret = typeof secretValue === "string" ? secretValue : "";
  if (named.clientId.trim() === "" || clientSecret.trim() === "") {
    throw new Error(
      "seoPlugin: searchConsole needs both a clientId and a clientSecret"
    );
  }
  return { clientId: named.clientId.trim(), clientSecret };
}

/**
 * A file-size option: a positive whole number, at least `least`, no larger
 * than the protocol allows.
 */
function fileLimit(
  name: string,
  value: number | undefined,
  limits: { protocol: number; least: number }
): number {
  if (value === undefined) return limits.protocol;
  if (!Number.isInteger(value) || value < 1) {
    throw new Error(
      `seoPlugin: sitemap.${name} must be a positive whole number, got: ${value}`
    );
  }
  if (value < limits.least) {
    throw new Error(
      `seoPlugin: sitemap.${name} must be at least ${limits.least}, the size of an empty file, got: ${value}`
    );
  }
  return Math.min(value, limits.protocol);
}

/** The limits one sitemap file is held to. */
function sitemapLimits(sitemap: SeoPluginOptions["sitemap"]): SitemapLimits {
  const options = typeof sitemap === "object" ? sitemap : {};
  return {
    urls: fileLimit("maxUrlsPerFile", options.maxUrlsPerFile, {
      protocol: SITEMAP_LIMITS.urls,
      least: 1,
    }),
    bytes: fileLimit("maxBytesPerFile", options.maxBytesPerFile, {
      protocol: SITEMAP_LIMITS.bytes,
      least: EMPTY_SITEMAP_BYTES,
    }),
  };
}

/**
 * The collections `sitemap.collections` narrows the sitemap to, where it
 * does. Each must be one of the SEO collections: a slug outside them is
 * never extended, so a typo would only surface at request time, and is
 * refused at construction instead.
 */
function subsetOf(
  sitemap: SeoPluginOptions["sitemap"],
  types: SeoTypes
): string[] | undefined {
  if (typeof sitemap !== "object" || sitemap.collections === undefined) {
    return undefined;
  }
  const subset = [...new Set(sitemap.collections)];
  // Every type's list is known only once the site starts, so only a named
  // list is checked here.
  if (!types.named) return subset;
  const unknown = subset.filter(slug => !types.collections.includes(slug));
  if (unknown.length > 0) {
    throw new Error(
      `seoPlugin: sitemap.collections must be a subset of collections; ` +
        `unknown: ${unknown.join(", ")}`
    );
  }
  return subset;
}

/**
 * The site's rules as every page's head, the sitemap, robots.txt and the
 * staging guard read them alike: the SEO settings, with the plugin's hidden
 * types answering where the settings name none, so a hidden type is hidden in
 * every output and one production address answers for all of them. The
 * robots.txt route falls back to the plugin's own AI crawler option.
 */
function rulesReader(
  options: { hiddenTypes?: readonly string[] },
  types: Pick<SeoTypes, "keys">,
  titleFields: TitleFields | undefined
): ReadRules {
  const hiddenTypes = [...new Set(options.hiddenTypes ?? [])];
  return async (ctx, locale) => {
    const saved = await readSeoRules(ctx, locale);
    // The switch read once for every output: only types with SEO can be
    // off, so a stale key is ignored by the head, the listings and the
    // problems alike, as the admin's switch ignores it.
    const { typesWithSeoOff: _saved, ...rest } = saved;
    const off = seoOffKeys(saved, types, message => ctx.logger.warn(message));
    return {
      ...rest,
      ...(off.length > 0 ? { typesWithSeoOff: off } : {}),
      ...(saved.hiddenTypes === undefined && hiddenTypes.length > 0
        ? { hiddenTypes }
        : {}),
      ...(titleFields === undefined ? {} : { titleFields }),
    };
  };
}

/** A field's name, or a dotted path into groups: what `titleFields` names. */
const TITLE_FIELD_PATH = /^[A-Za-z_$][\w$]*(?:\.[A-Za-z_$][\w$]*)*$/;

/** The `titleFields` option, checked when the site starts. */
const titleFieldsSchema = z.record(
  z.string().trim().min(1),
  z.string().regex(TITLE_FIELD_PATH, "a field's name, or a dotted path")
);

/**
 * The `titleFields` option, checked, so a misspelled path fails when the
 * site starts rather than leaving a type named as before in silence.
 */
function titleFieldsOf(
  option: SeoPluginOptions["titleFields"]
): TitleFields | undefined {
  if (option === undefined) return undefined;
  const parsed = titleFieldsSchema.safeParse(option);
  if (!parsed.success) {
    throw new Error(
      `seoPlugin: titleFields must map each content type's key to a field's name or a dotted path (${parsed.error.issues
        .map(issue => `${issue.path.join(".")}: ${issue.message}`)
        .join("; ")})`
    );
  }
  return parsed.data;
}

/** What the sitemap lists, for the problem checks; nothing where it is off. */
function sitemapScopeOf(
  options: SeoPluginOptions,
  collections: readonly string[] | undefined
): { sitemap?: { collections?: readonly string[] } } {
  if (options.sitemap === false) return {};
  return { sitemap: collections === undefined ? {} : { collections } };
}

/** What the sitemap is served with, or nothing where it is turned off. */
function sitemapConfig(
  options: SeoPluginOptions,
  collections: readonly string[] | undefined
): RootFilesConfig["sitemap"] {
  if (options.sitemap === false) return undefined;
  return {
    limits: sitemapLimits(options.sitemap),
    ...(collections === undefined ? {} : { collections }),
  };
}

/**
 * The configured origin, `{ origin }`, wherever a baseUrl is set: the
 * plain-text copies, llms.txt and IndexNow name the site by it whether or not
 * the sitemap is served. An invalid baseUrl throws only where the sitemap,
 * which robots.txt names by it, is served; with the sitemap off it is left
 * out, as no baseUrl would be, so an environment's stray value never blocks
 * boot.
 */
function configuredOrigin(
  options: SeoPluginOptions,
  sitemap: RootFilesConfig["sitemap"]
): { origin?: string } {
  if (options.baseUrl === undefined) return {};
  if (sitemap !== undefined) {
    return { origin: resolveBaseOrigin(options.baseUrl) };
  }
  try {
    return { origin: resolveBaseOrigin(options.baseUrl) };
  } catch {
    return {};
  }
}

/**
 * The configured origin, `{ origin }`, that the site's feeds and the links
 * to them name it by, wherever a feed is named and a baseUrl set, whether or
 * not the sitemap is served: a feed is read from anywhere, often through a
 * proxy that asks at an internal host, and names the site's own addresses.
 */
function feedOrigin(
  options: SeoPluginOptions,
  feeds: readonly CheckedFeed[]
): { origin?: string } {
  return feeds.length > 0 && options.baseUrl !== undefined
    ? { origin: resolveBaseOrigin(options.baseUrl) }
    : {};
}

/**
 * What the site's root files are served with. A configured baseUrl must be an
 * absolute http(s) origin, or every listed address is invalid: checked at
 * construction so a typo fails at boot, and only where the sitemap, which
 * robots.txt names by it, is served.
 */
function rootFilesConfig(
  options: SeoPluginOptions,
  readers: {
    readRules: ReadRules;
    readStructuredDataRules: ReadStructuredDataRules;
  },
  collections: readonly string[] | undefined,
  code: Pick<RootFilesConfig, "codeRoutes" | "codeMarkdown" | "feeds">
): RootFilesConfig {
  const sitemap = sitemapConfig(options, collections);
  const { origin: feedSite } = feedOrigin(options, code.feeds ?? []);
  return {
    ...configuredOrigin(options, sitemap),
    ...readers,
    ...code,
    ...(feedSite === undefined ? {} : { feedOrigin: feedSite }),
    ...(sitemap === undefined ? {} : { sitemap }),
    ...(options.robots === false
      ? {}
      : { robots: { aiCrawlers: options.aiCrawlers ?? "all" } }),
  };
}

/**
 * The routes serving the site's sitemap and robots.txt at its root, and the
 * sitemap again at the plugin's own address, where sites served it from
 * before it reached the root.
 */
function siteFileRoutes(
  options: SeoPluginOptions,
  readers: {
    readRules: ReadRules;
    readStructuredDataRules: ReadStructuredDataRules;
  },
  collections: readonly string[] | undefined,
  code: Pick<RootFilesConfig, "codeRoutes" | "codeMarkdown" | "feeds">
): PluginRoute[] {
  const config = rootFilesConfig(options, readers, collections, code);
  const routes = rootFileRoutes(config);
  const { sitemap } = config;
  if (sitemap !== undefined) {
    routes.push({
      method: "GET",
      path: "/sitemap.xml",
      public: true,
      handler: (req, ctx) => sitemapResponse(req, ctx, { ...config, sitemap }),
    });
  }
  return routes;
}

/**
 * The route behind "Block these N pages anyway": the sitemap listed at each
 * of the site's origins with the rules the draft reads by, and judged only
 * where the plugin serves both robots.txt and the sitemap.
 */
function ownRulesCheckRoute(
  options: SeoPluginOptions,
  readers: {
    readRules: ReadRules;
    readStructuredDataRules: ReadStructuredDataRules;
    codeRoutes: ReadCodeRoutes;
    sitemapSubset: readonly string[] | undefined;
  }
): PluginRoute {
  const { codeRoutes, sitemapSubset } = readers;
  return robotsRulesCheckRoute({
    readRules: readers.readRules,
    aiCrawlers: options.aiCrawlers,
    servesBoth: options.robots !== false && options.sitemap !== false,
    siteServesOwnRobots: rules =>
      siteServesOwnRobots({ rules, baseUrl: options.baseUrl }),
    listPaths: async (ctx, readRules) => {
      const paths: string[] = [];
      // Each origin's sitemap, as the root sitemap answers on that host.
      for (const origin of await listingOrigins(
        ctx,
        readRules,
        options.baseUrl
      )) {
        const { pages } = await listPages(ctx, {
          origin,
          readRules,
          readStructuredDataRules: readers.readStructuredDataRules,
          codeRoutes,
          ...(sitemapSubset === undefined
            ? {}
            : { collections: sitemapSubset }),
        });
        paths.push(...sitemapPaths(pages));
      }
      return paths;
    },
  });
}

/**
 * Create the SEO plugin. Register it directly in your config — no unwrapping:
 *
 * @example
 * ```ts
 * import { defineConfig } from "nextly/config";
 * import { seoPlugin } from "@nextlyhq/plugin-seo";
 *
 * export default defineConfig({
 *   plugins: [seoPlugin({ collections: ["pages", "posts"] })],
 * });
 * ```
 */
/** The brand facts the options give, as the settings screen is handed them. */
function codeBrandOption(options: SeoPluginOptions): StructuredDataBrand {
  // A plain JSON copy: a client config must survive a JSON round trip, and
  // the options may hold a key set to undefined or a list shared by two facts.
  return JSON.parse(
    JSON.stringify(options.structuredData?.brand ?? {})
  ) as StructuredDataBrand;
}

/** The People the options give, as a plain JSON copy like the brand's. */
function codePeopleOption(options: SeoPluginOptions): unknown {
  return JSON.parse(JSON.stringify(options.structuredData?.people ?? []));
}

/** Every built-in preset role, by slug. */
const PRESET_ROLES = ["admin", "editor", "author", "viewer"] as const;

/** A collection as `contributes.collections` takes it. */
type ContributedCollection = NonNullable<
  PluginContributions["collections"]
>[number];

/**
 * `collection`, open to every preset role, each by its own rule (an Author
 * does not delete, a Viewer reads), as before collections started closed to
 * them: a new site's editors keep its redirects. One that already says which
 * presets it is open to keeps its own word.
 */
function openToPresetRoles(
  collection: ContributedCollection
): ContributedCollection {
  return {
    ...collection,
    grants: collection.grants ?? { presets: PRESET_ROLES },
  };
}

/**
 * How the Proxy answers an address made Gone: with the site's own page,
 * named as an address from the site's root, where the site names one.
 *
 * @throws NextlyError when `page` is not an address from the site's root.
 */
function goneAnswerOf(page: string | undefined): GoneAnswerOptions {
  if (page === undefined) return {};
  const address = codeAddressOf(page);
  if (address === undefined) {
    throw NextlyError.invalidInput({
      message: `seoPlugin: gonePage "${page}" is not an address from the site's root, such as "/gone".`,
      logContext: { gonePage: page },
    });
  }
  return { gonePage: address };
}

/**
 * `fields` each translated per language unless it says otherwise: a field that names its own
 * `localized` keeps it, and a field a language cannot keep whole is left as it is, since the
 * configuration refuses the flag on it at load: a repeater, group or component keeps one structure
 * in every language (its own fields say what of it is translated), and a password or a virtual
 * field is never translated.
 */
function perLanguageFields<
  F extends {
    type?: unknown;
    localized?: unknown;
    virtual?: unknown;
    options?: unknown;
  },
>(fields: readonly F[]): F[] {
  return fields.map(field =>
    field.localized !== undefined ||
    (typeof field.type === "string" && KEPT_WHOLE_NEVER.has(field.type)) ||
    isVirtual(field)
      ? field
      : { ...field, localized: true }
  );
}

/** The field types `localized: true` is refused on at load: one structure, or never translated. */
const KEPT_WHOLE_NEVER = new Set([
  "repeater",
  "group",
  "component",
  "fieldGroup",
  "password",
]);

/** Whether a field is virtual, stored nowhere: said on the field or in its options. */
function isVirtual(field: { virtual?: unknown; options?: unknown }): boolean {
  return (
    field.virtual === true ||
    (typeof field.options === "object" &&
      field.options !== null &&
      (field.options as { virtual?: unknown }).virtual === true)
  );
}

// Every option is optional, so the plugin may be placed with none: `nextly plugins add seo`
// registers `seoPlugin()`, as its declaration declares no options to ask for.
export function seoPlugin(options: SeoPluginOptions = {}): PluginDefinition {
  // Always nest the fields (default or custom) under a single `seo` group so
  // every project exposes SEO consistently at `entry.seo.*`.
  const seoFields =
    options.fields ??
    defaultSeoFields({ hardLengthLimits: options.hardLengthLimits === true });
  const pagePermissions = options.pagePermissions === true;
  const goneAnswer = goneAnswerOf(options.gonePage);
  // Checked here, so a value that is not a function fails when the site starts.
  const siteNodes = checkedSiteNodes(options.structuredData?.nodes);
  const seoGroup = group({
    name: "seo",
    label: "SEO",
    // Kept per language wherever the content is translated, so each language
    // has its own title, description, canonical and the rest; on a type that
    // is not translated, one value as before. A group keeps one structure in
    // every language and cannot itself be translated, so each field inside
    // says so (`perLanguageFields`).
    fields: perLanguageFields(seoFields),
    // Where a page's SEO has its own permission, a write of it by anyone
    // without that permission for the page's type keeps the stored SEO, and
    // the rest of the page is saved. Reading it is the page's own read.
    ...(pagePermissions
      ? { access: { create: holdsPageSeo, update: holdsPageSeo } }
      : {}),
  });

  // Which types carry the group: the ones the site names, or every type,
  // read from what the start added it to. Every part below reads it when
  // asked, so a Schema Builder type is answered once it has the group.
  const types = seoTypesOf(options);

  const sitemapSubset = subsetOf(options.sitemap, types);
  // The field each type's pages are named from, where the site chooses one.
  const titleFields = titleFieldsOf(options.titleFields);
  const readRules = rulesReader(options, types, titleFields);
  // The addresses redirects hold, kept for the Proxy and dropped whenever a
  // redirect saved here commits.
  const redirectKeys = heldRedirectKeys();
  // Notes that the Proxy runs, for every handler the plugin gives it.
  const proxySeen = proxySeenNotes();
  // The pages the site's routes render from their own code, read from the
  // build each time they are asked for, so a new deploy is read as it is.
  const codeBuild = () =>
    readCodeBuild(
      options.nextBuildDir === undefined
        ? {}
        : { buildDir: options.nextBuildDir }
    );
  // Where the build is, where `next build` writes its id.
  const buildDir = () =>
    resolve(process.cwd(), options.nextBuildDir ?? ".next");
  // What the site states in its options, checked here so a mistyped route
  // fails when the site starts.
  const stated = statedAddressesOf(options.codeAddresses);
  // The site's feeds, checked here so a mistyped address or source fails
  // when the site starts.
  const feeds = checkedFeeds(options.feeds);
  // Every page built in code the running site has: what its build files
  // name, what the build being served recorded, and what the options state.
  const codeListing = (ctx: PluginContext) =>
    readCodeListing(ctx, { build: codeBuild, buildDir, stated });
  const codeRoutes: ReadCodeRoutes = async ctx =>
    (await codeListing(ctx)).routes;
  // The site's configured origin, where the sitemap is served and a baseUrl
  // is set, for every output that names the site's addresses.
  const siteOrigin = configuredOrigin(
    options,
    sitemapConfig(options, sitemapSubset)
  );
  // The origin the feeds and the links to them name the site by.
  const feedSiteOrigin = feedOrigin(options, feeds);
  // What the plain-text copies are served and linked by: the Proxy that
  // answers them and the head that links them make one decision.
  const plainCopies = {
    readRules,
    // A page built in code is copied too, from the Markdown the options
    // give for it, else from the page as it renders.
    codeRoutes,
    // The pages the build's files name, which the Proxy reads before
    // anything has started.
    builtRoutes: () => codeBuild().routes,
    codeMarkdown: stated.markdownAt,
    ...siteOrigin,
    ...(sitemapSubset === undefined ? {} : { collections: sitemapSubset }),
  };
  const googleClient = googleClientOf(options);
  // Stops noting changes for IndexNow when the plugin is taken down.
  let stopIndexNow: (() => Promise<void>) | undefined;
  // The later look at what an earlier version wrote during a deploy.
  let stopRecheck: (() => void) | undefined;

  // Checked here, so a misspelled type or detail fails when the site starts.
  const readStructuredDataRules = rulesFromOptions(
    options.baseUrl,
    options.structuredData,
    titleFields
  );
  const readSocialCardRules = socialCardFromSettings(
    socialCardRulesFromOptions(options.baseUrl, options.socialCard)
  );

  // The SEO tab on each page the group is added to, and the route it reads
  // a page's automatic values from.
  const tab = seoTabParts({
    types,
    fields: seoFields,
    baseUrl: options.baseUrl,
    readRules,
    readStructuredDataRules,
    readSocialCardRules,
    pagePermissions,
  });

  // Every page's head, worked out by the one order of who wins, with its
  // links to its other languages, its social card completed, and its
  // structured data, worked out from that same answer and the settings'
  // brand facts, with the plugin's options where the settings say nothing;
  // the home page also carries the verification codes the settings hold,
  // and, where plain-text copies are on, a listed page links its copy, and
  // each page links the site's feeds it is one of.
  // What the site's routes are answered, and what the check of what search
  // engines received compares each page with.
  // A page of a type whose SEO is switched off is answered nothing, so its
  // route serves only what its own code sets. The verification codes are
  // the site's, not the type's, so the home page keeps them either way.
  // `told` hears what structured data was built for a page being served.
  const pageMetadata = (
    ctx: PluginContext,
    told?: Parameters<typeof withStructuredData>[4]
  ): PageMetadataResolver =>
    withVerification(
      withSeoOff(
        ctx,
        withFeedLinks(
          ctx,
          withCopyLink(
            ctx,
            withStructuredData(
              ctx,
              withSocialCard(
                ctx,
                withLanguageLinks(
                  ctx,
                  seoPageMetadata(ctx, readRules),
                  readRules
                ),
                readSocialCardRules
              ),
              structuredDataFromSettings(readStructuredDataRules),
              siteNodes,
              told
            ),
            plainCopies
          ),
          { feeds, readRules, ...feedSiteOrigin }
        ),
        readRules
      ),
      () => readVerificationTags(ctx)
    );

  // What the problem list checks, read with the rules every page's head is
  // worked out by, so the list and the page never disagree.
  const problemChecks = {
    // Read on each check, as the types are.
    get targets() {
      return types.collections;
    },
    get singles() {
      return types.singles;
    },
    // The pages built in code the sitemap lists, and what it lists, for the
    // check of its dates.
    codeRoutes,
    ...sitemapScopeOf(options, sitemapSubset),
    // Whether the plugin serves robots.txt, so its rules can block a page.
    servesRobots: options.robots !== false,
    // Whether a robots.txt of the site's own wins over the plugin's.
    siteServesOwnRobots: (rules: Pick<SiteRules, "productionAddresses">) =>
      siteServesOwnRobots({ rules, baseUrl: options.baseUrl }),
    readers: {
      readRules,
      readStructuredDataRules: structuredDataFromSettings(
        readStructuredDataRules
      ),
      readSocialCardRules,
    },
  };

  // The SEO issues card and its Needs attention line, counting what the
  // problem list finds as each person may read it, so the dashboard and the
  // list never disagree; the line's count is the
  // Problems menu item's badge too. Withheld where no collection carries SEO (see
  // `widget-card`). Where SEO is on every type, which types those are is
  // known only once the site starts, so whoever manages site-wide SEO is
  // shown them instead.
  const issues = seoIssuesSetup(types, problemsForCard(problemChecks));
  const issuesCard = seoIssuesWidget(issues);
  const issuesItem = seoProblemsAttentionItem(issues);

  // The site's sitemap and robots.txt, the action that makes a share image
  // of the right size, the settings and redirects screens' routes, the
  // check of what search engines received, the SEO tab's own and the
  // problem list's; all added below.
  const routes: PluginRoute[] = [];

  // Add the SEO group to each named type, or to every type. The admin is
  // told which types these leave out, read from the same clauses.
  const extend = seoExtendClauses(options, types, [seoGroup]);
  const contributes: PluginContributions = {
    extend,
    // Site-wide SEO, the check of what search engines received, and, where
    // the site asks for it, each named content type's page SEO.
    permissions: seoPermissionDeclarations({
      types: types.named ? [...types.collections, ...types.singles] : [],
      pagePermissions,
    }),
    // The redirects whose From addresses the address record holds, the log
    // of addresses not found, and what the problem list's checks found.
    // Each open to every preset role, by its own rule, as before collections
    // started closed to them (`openToPresetRoles`).
    collections: [
      // The collection the address record was kept in before it moved to the
      // plugin's own tables. Still declared so the rows a site already has
      // are kept, and moved to the tables at start (`recordReady`); nothing
      // writes it any more.
      addressRecordCollection(),
      redirectsCollection(),
      // The collection the not-found log was kept in before it moved to the
      // plugin's own table. Still declared so the rows a site already has are
      // kept, and moved to the table at start (`moveLoggedRows`); nothing
      // writes it any more.
      notFoundCollection(),
      problemsCollection(),
      // The SEO of each page a route renders from its own code, by address.
      codePagesCollection(),
      // What each entry's or Single's route supplies in code for its head,
      // which the SEO tab, bulk edit and the problem list read.
      routeValuesCollection(),
    ].map(openToPresetRoles),
    // The plugin's own tables, for bookkeeping written in one statement:
    // the log of addresses not found.
    schema: seoSchema,
    archive: seoArchive(problemChecks), // Its data in archives (`archive`).
    // Every page's head, as worked out above, each page built in code
    // recorded as connected as its route asks for its head, and what each
    // entry's or Single's route supplies in code kept for the admin.
    services: {
      pageMetadata: ctx => ({
        ...withCodePageConnections(
          ctx,
          withRouteValues(
            ctx,
            pageMetadata(ctx, (built, input) =>
              warnOfLeftOut(ctx, built, input)
            ),
            types
          )
        ),
        // The entries a page names that its route read only the ids of.
        related: async (input: PageMetadataInput) =>
          relatedRequestsOf(
            ctx,
            input,
            await problemChecks.readers.readStructuredDataRules(
              ctx,
              input.locale
            )
          ),
      }),
      // Which types' SEO the settings switch off: the admin then draws no
      // SEO tab or group on their pages, and nothing else changes.
      [EXTENSION_SWITCH_SERVICE]: (ctx): ExtensionSwitch => ({
        switchedOff: async field =>
          field === SEO_GROUP
            ? seoOffTypes(await readRules(ctx, undefined), types, message =>
                ctx.logger.warn(message)
              )
            : [],
      }),
      // The pages the site lists and the problems that left any out, read by
      // the same rules as the head: one reading for every listing output.
      listedPages: (ctx): ListedPagesService => ({
        list: (origin: string) =>
          listPages(ctx, {
            origin,
            readRules,
            readStructuredDataRules:
              problemChecks.readers.readStructuredDataRules,
            codeRoutes,
            ...(sitemapSubset === undefined
              ? {}
              : { collections: sitemapSubset }),
          }),
      }),
    },
    routes,
    // Every host but the site's production addresses is kept out of search,
    // and redirects answer before the page is served. Only a redirect
    // answers, so the order changes nothing a visitor gets.
    // A page's plain-text copy and the IndexNow key, once switched on, are
    // answered here too, each at its own address only: a copy's `.md`
    // address by sending it to the copy route, which reads what it needs.
    // Each notes that the Proxy runs, through one note-taker, so a Proxy
    // running any of them is seen, whatever it is matched for.
    proxy: [
      stagingGuard(readRules, proxySeen),
      redirectsProxyHandler(redirectKeys, undefined, goneAnswer, proxySeen),
      plainCopyProxyHandler(plainCopies, proxySeen),
      indexNowKeyProxyHandler({ readRules, ...siteOrigin }, proxySeen),
    ],
    // The optional connections' own state, their credentials sealed: core
    // encrypts each secret path and never returns it to the admin.
    settings: connectionSettings,
    // Changed only by whoever manages site-wide SEO, through core's own
    // settings route as through the plugin's.
    settingsPermission: MANAGE_SEO_PERMISSION,
    // The events the address record announces once a save commits: each
    // page's addresses, which IndexNow takes its notes from; that redirects
    // changed, which the Proxy's kept addresses are dropped on; and that who
    // holds an address changed, which expires the page heads built from it.
    events: [
      { name: ADDRESSES_MOVED },
      { name: REDIRECTS_CHANGED },
      { name: ADDRESS_RECORD_CHANGED },
    ],
    // The site-wide SEO settings: name, defaults, patterns and brand facts.
    singles: [seoSettingsSingle()],
    // The SEO settings screen, for whoever may read the settings, told what
    // the plugin's options answer until the site chooses: what robots.txt
    // asks AI tools and which types are hidden, which the site's own
    // robots.txt and pages already say.
    admin: {
      ...tab.admin,
      // The SEO tab on every edit page the group is added to, and the one in
      // the Page Builder's Settings, where it runs.
      contributions: [
        ...(tab.admin?.contributions ?? []),
        PAGE_BUILDER_TAB,
        PAGE_BUILDER_SEARCH,
      ],
      clientConfig: {
        aiCrawlers: options.aiCrawlers ?? "all",
        hiddenTypes: [...new Set(options.hiddenTypes ?? [])],
        // Each type's structured data choice the options make, which the
        // screen shows until the site chooses its own.
        structuredData: checkedTypeRules(options.structuredData?.types),
        // The brand facts the options give, which the Organization tab shows
        // where the settings hold none of their own. Every one is public
        // already: each page's structured data states it.
        brand: codeBrandOption(options),
        // The People the options give, which the People tab shows while
        // the settings list none: public too, as each page names them.
        people: codePeopleOption(options),
      },
      // The section's menu, in the order the section is used: where it
      // stands, its pages, what to fix, its redirects, its rules. Each
      // screen's other addresses (`overview/contract`) are reached from these.
      menu: [
        {
          label: "Overview",
          to: OVERVIEW_PAGE_HREF,
          icon: "LayoutDashboard",
          requiredPermission: MANAGE_SEO_PERMISSION,
        },
        // The site-wide screens are gated on the plugin's own permissions,
        // whose names no host renames. The settings also need the Single's
        // own read, which an entry can't ask beside this one: someone
        // holding `manage-seo` without it opens the screen and is refused
        // its contents by the routes.
        {
          label: "Pages",
          to: PAGES_PAGE_HREF,
          icon: "FileText",
          requiredPermission: MANAGE_SEO_PERMISSION,
        },
        // Shown to everyone in the admin: the list answers each person with
        // the pages of the types they may read, and says so where none. Its
        // badge is the errors and warnings they would find there.
        {
          label: "Problems",
          to: PROBLEMS_PAGE_HREF,
          icon: "AlertTriangle",
          ...(issuesItem === undefined
            ? {}
            : { badge: { attention: SEO_PROBLEMS_ATTENTION_ID } }),
        },
        {
          label: "Redirects",
          to: REDIRECTS_PAGE_HREF,
          icon: "Route",
          requiredPermission: MANAGE_SEO_PERMISSION,
        },
        {
          label: "Settings",
          to: SETTINGS_PAGE_HREF,
          icon: "Settings",
          requiredPermission: MANAGE_SEO_PERMISSION,
        },
      ],
      pages: [
        // No startup reads: the startup request answers only when every part
        // has, and the checklist can read every page while an earlier SEO
        // field group waits to be imported, which would hold up the whole
        // admin's first answer on a large site.
        { ...OVERVIEW_PAGE, requiredPermission: MANAGE_SEO_PERMISSION },
        { ...PAGES_PAGE, requiredPermission: MANAGE_SEO_PERMISSION },
        { ...IMPORT_PAGE, requiredPermission: MANAGE_SEO_PERMISSION },
        { ...INSPECT_PAGE, requiredPermission: CHECK_SEO_PERMISSION },
        PROBLEMS_PAGE,
        { ...REDIRECTS_PAGE, requiredPermission: MANAGE_SEO_PERMISSION },
        { ...SETTINGS_PAGE, requiredPermission: MANAGE_SEO_PERMISSION },
        // Old addresses, each sending a bookmark on to the screen that
        // replaced it: bulk edit to Pages in Edit mode, and the check of
        // what search engines received to Inspect, or to Pages.
        BULK_PAGE,
        RECEIVED_PAGE,
      ],
    },
  };

  if (issuesCard || issuesItem) {
    contributes.dashboard = {
      ...(issuesCard ? { widgets: [issuesCard] } : {}),
      ...(issuesItem ? { attention: [issuesItem] } : {}),
    };
  }

  // What an import reads and writes with, from the Import screen and the
  // Overview's checklist alike.
  const importSetup = {
    get targets() {
      return types.keys;
    },
    readRules,
    checks: problemChecks,
    pagePermissions,
  };

  routes.push(
    // The Connections tab's reads, and Search Console's sign-in.
    ...searchConsoleRoutes({ readRules, client: googleClient, ...siteOrigin }),
    // The IndexNow key file at the site's root, which needs no Proxy, and the
    // Connections tab's check that it answers.
    ...indexNowKeyRoutes({ readRules, ...siteOrigin }),
    ...siteFileRoutes(
      options,
      {
        readRules,
        readStructuredDataRules: problemChecks.readers.readStructuredDataRules,
      },
      sitemapSubset,
      // The llms files link a page's copy where its Markdown is given, and
      // name the site's feeds.
      {
        codeRoutes,
        codeMarkdown: stated.markdownAt,
        feeds,
      }
    ),
    // Each page's plain-text copy at its `.md` address, which the Proxy
    // rewrites there, so its reads run beside the site's database.
    plainCopyRoute(plainCopies),
    shareImageRoute(options.baseUrl),
    // The cards a page's own picture is served as where networks would not
    // show the picture in full, cut when first fetched.
    shareCardRoute(options.baseUrl),
    // What the settings screen reads: the types SEO is added to, and which
    // Single holds the settings.
    contentTypesRoute(types, titleFields),
    // The groups llms.txt lists, and llms.txt as the choices being edited
    // would write it.
    aiFilesPreviewRoute({ ...plainCopies, feeds }),
    // Which sitemap pages the own robots.txt rules being typed would block.
    ownRulesCheckRoute(options, {
      readRules,
      readStructuredDataRules: problemChecks.readers.readStructuredDataRules,
      codeRoutes,
      sitemapSubset,
    }),
    settingsDocumentRoute(),
    // What the redirects screen reads and writes.
    ...redirectRoutes(),
    // What Inspect checks.
    ...receivedRoutes({
      get collections() {
        return types.collections;
      },
      get singles() {
        return types.singles;
      },
      ...(options.baseUrl === undefined ? {} : { baseUrl: options.baseUrl }),
      readRules,
      pageMetadata: ctx => pageMetadata(ctx),
      structuredDataReaders: problemChecks.readers,
      aiCrawlers: options.aiCrawlers,
    }),
    // Whether the live home page carries the saved verification codes.
    verificationCheckRoute({
      baseUrl: options.baseUrl,
      readRules,
      readTags: readVerificationTags,
    }),
    ...tab.routes,
    // What a Page Builder template's SEO panel reads.
    seoTemplateRoute({ readRules, baseUrl: options.baseUrl }),
    ...problemRoutes(problemChecks),
    // Pages' list, and its save of a page with no
    // entry's SEO.
    ...codePageRoutes({
      readRules,
      build: codeListing,
      origin: () =>
        options.baseUrl === undefined
          ? undefined
          : resolveBaseOrigin(options.baseUrl),
    }),
    // The bulk edit table, and the import beside it, over every type SEO is
    // added to: each collection, and each Single as `single:<slug>`.
    ...bulkRoutes({
      get targets() {
        return types.keys;
      },
      readRules,
      checks: problemChecks,
      pagePermissions,
    }),
    ...importRoutes(importSetup),
    // The Overview's setup checklist, read from what the plugin stores.
    ...checklistRoutes({
      get types() {
        return types.keys;
      },
      readRules,
      readBrand: ctx => readBrandFacts(ctx),
      readSetupWaiting: setupWaiting,
      importSetup,
      codeListing,
    })
  );

  return definePlugin({
    name: "@nextlyhq/plugin-seo",
    version: PLUGIN_VERSION,
    // Core-compat range (the field is literally `nextly`), read from the
    // package's declaration, which the release stamps with the version this
    // plugin ships at (`scripts/release/plugin-declarations.mjs`), never typed.
    //
    // 🔴 A hand-written floor goes stale the moment the plugin starts using
    // something newer, and the staleness is silent in the direction that
    // accepts: an older core satisfying the wider range is installed, does not
    // read the `contributes.dashboard` this plugin declares in the shape it
    // declares it, and the card and its Needs attention line silently never
    // appear. The floor stood at alpha.55 -- the
    // release that first exported `slugToStaticParam` -- while this plugin had
    // begun requiring a contract that shipped much later.
    //
    // Every package in this repository releases at ONE version, so the core
    // published beside this plugin always carries exactly what it was built
    // against. Naming that version is therefore both the tightest honest floor
    // and one that cannot fall behind: the release's version step stamps the
    // declaration's `core` with the version being cut, and its check refuses
    // a Version PR whose floor is any other.
    nextly: PLUGIN_DECLARATION.core,
    // The schema version its migrations bring the database to, read from the
    // one declaration of its tables.
    schemaVersion: seoSchemaPlugin.schemaVersion,
    author: "Nextly <contact@nextlyhq.com> (https://nextlyhq.com)",
    homepage: "https://nextlyhq.com",
    repository: "https://github.com/nextlyhq/nextly",
    license: "MIT",
    // How the plugin presents itself wherever the admin lists it. Without a
    // description the plugins list shows a bare name, which says nothing about
    // what installing this does. The other first-party plugins declare theirs
    // in the same place.
    admin: {
      // Its own place in the admin's rail, after Media, as SEO.
      placement: "standalone",
      after: "media",
      // The section opens on its Overview; someone who may not open it
      // lands on the first menu item they may.
      landing: OVERVIEW_PAGE_HREF,
      // Its settings live on its own Settings page, where "Settings" goes.
      settingsPage: SETTINGS_PAGE_HREF,
      // Setup lives on the Overview, whose checklist reports how far along it is.
      setup: { page: OVERVIEW_PAGE_HREF, progress: SETUP_PROGRESS_ROUTE_PATH },
      // A globe: how the site appears on the web. Not `Search`, which the
      // rail's Search button wears, and which made SEO read as a second way
      // into search.
      appearance: { icon: "Globe", label: "SEO", tint: "blue" },
      description:
        "Add an SEO meta field group to your collections, with title, description and social preview fields",
    },
    category: "seo",
    tags: ["seo", "meta"],
    // The route helpers ask this plugin for each page's head.
    provides: ["page-metadata"],
    // Where the Page Builder runs, its Settings dialog has an SEO tab; where
    // it does not, the tab is left out and the site starts as before.
    // Its range is the declaration's, which the release stamps with the
    // version being cut, as it does the Nextly range above.
    optionalDependsOn: {
      [PAGE_BUILDER_PLUGIN]:
        PLUGIN_DECLARATION.plugins.worksWith["@nextlyhq/plugin-page-builder"],
    },
    contributes,
    capabilities: {
      // IndexNow's shared endpoint and Google's Search Console addresses,
      // and nothing else.
      net: { outbound: [INDEXNOW_HOST, ...SEARCH_CONSOLE_HOSTS] },
      secrets: CONNECTION_SECRETS,
    },
    init(ctx) {
      // The settings Single's registered name, for readers other plugins call.
      rememberSettingsSingle(ctx);
      if (options.urlFor !== undefined || options.basePath !== undefined) {
        ctx.logger.warn(
          "seoPlugin: urlFor and basePath no longer shape the sitemap, which lists each page at the address its content type declares. Declare publicAddress on each public collection instead."
        );
      }
      // A fixed kind of business schema.org does not name, named once.
      warnOfUnknownBusinessTypes(ctx, options.structuredData?.types);
      // The site-wide record that keeps each public address to one page:
      // asked on every save, and told what each document holds after it.
      prepareRecordMove(ctx);
      ctx.publicAddresses.participate(addressRecord(ctx));
      releaseOnCollectionDelete(ctx);
      // A page head reads who holds its address, so a change to that
      // expires the heads, once it commits.
      ctx.events.on(ADDRESS_RECORD_CHANGED, () =>
        ctx.cache.expire(ADDRESS_RECORD_CACHE_PART)
      );
      // A redirect saved here applies from this server's next request.
      ctx.events.on(REDIRECTS_CHANGED, () => redirectKeys.forget());
      // Kept for the routes that answer not found, which log through it, and
      // for the pages built in code, which read their SEO through it.
      keepSeoContext(ctx);
      // Each saved page checked again for the problem list.
      watchSaves(ctx, problemChecks);
      // And what it found on a page, in the page builder's Page checks under
      // Search, where the page builder runs.
      registerSeoPageChecks(ctx, problemChecks);
      // Each saved page's sitemap date moved only where its content changed.
      watchContentDates(ctx, types);
      keepCodeRoutes({ read: codeRoutes, buildDir });
      // Changed pages noted for IndexNow, told once they settle.
      stopIndexNow = watchForIndexNow(ctx, { readRules, ...siteOrigin }, types);
    },
    // Between an uninstall that keeps the data and the next install, the
    // plugin does not run: pages saved meanwhile reach no record. Both
    // forget the catch-up's fingerprint, so the first start after the
    // install records them. A full uninstall drops the record instead.
    //
    // Each first waits for the start's background work, the catch-up under
    // way among it: the command that runs the hook boots the app for it,
    // which starts the work, and tears that boot down once the hook returns.
    // Left running, the work would read services the teardown has taken
    // away, store the catch-up's fingerprint after the hook forgot it, or
    // write to a record an uninstall is dropping.
    async onInstall(ctx) {
      await lastStartWork();
      await forgetCatchUpFingerprint(ctx);
    },
    async onUninstall(ctx, { keepData }) {
      await lastStartWork();
      if (keepData) await forgetCatchUpFingerprint(ctx);
    },
    async destroy() {
      stopRecheck?.();
      stopRecheck = undefined;
      // What was noted is still sent: a notice is not lost to a shutdown.
      const stop = stopIndexNow;
      stopIndexNow = undefined;
      await stop?.();
    },
    async onReady(ctx) {
      // Awaited, so the start waits for it: the address record an earlier
      // version kept in a collection moves to the plugin's table before this
      // process answers any save, or a page could take an address the
      // collection says another holds. One read once it has moved.
      await recordReady(ctx);
      // The start's background work runs one part after another, never side
      // by side: on a serverless host the pool holds three connections, or
      // one in the Proxy's function, and parts running together would take
      // every one of them while the admin's first requests wait for one.
      //
      // Started, not awaited: it waits for the boot to finish, and brings the
      // record up to date with content saved while the plugin was absent or
      // addresses a deploy moved. First, as the outputs wait for it.
      const catchUp = startCatchUp(ctx);
      // Started, not awaited, for the same reason, once the catch-up has
      // settled: the content fingerprints an earlier release kept, brought up
      // to date while the field group rows they were taken from are as they
      // were, so a save that rewrites them does not move a page's date. One
      // read once that is done.
      const upgrade = startFingerprintUpgrade(ctx, catchUp);
      // Then the not-found log an earlier version kept in a collection, moved
      // to the plugin's table; one count once there is nothing left to move.
      // Bounded as the catch-up's are: it runs unawaited, and a function
      // frozen with one of its transactions open must not keep that
      // transaction's locks.
      const moved = upgrade
        .then(() =>
          ctx.db.withTransactionBounds(CATCH_UP_TRANSACTION_BOUNDS, () =>
            moveLoggedRows(ctx)
          )
        )
        .catch((error: unknown) => {
          ctx.logger.error(
            "The SEO plugin could not move its not-found log to its table",
            { error }
          );
        });
      // Both again once, a while later, unawaited and never keeping the
      // process alive: a process of the earlier version still serving
      // during a deploy may write after this start, and a long-running
      // server may not start again until the next one.
      stopRecheck?.();
      stopRecheck = startRecheck(
        async () => {
          await lastCatchUp();
          await startCatchUp(ctx);
          await startFingerprintUpgrade(ctx);
          await ctx.db.withTransactionBounds(CATCH_UP_TRANSACTION_BOUNDS, () =>
            moveLoggedRows(ctx)
          );
        },
        (error: unknown) => {
          ctx.logger.error(
            "The SEO plugin could not take in what an earlier version wrote during a deploy",
            { error }
          );
        }
      );
      // Decided once, the first time the plugin starts on a site: whether a
      // site with no production address known is kept out of search. Last
      // of the start's background work, one part at a time.
      // Kept, so a hook that tears the boot down waits for all of it.
      keepStartWork(
        moved
          .then(() => decideStanding(ctx))
          .catch((error: unknown) => {
            ctx.logger.error(
              "The SEO plugin could not record the site's standing",
              {
                error,
              }
            );
          })
      );
    },
  });
}
