/**
 * `@nextlyhq/plugin-sdk/routing` — the content route's own answer to where a
 * stored slug renders.
 *
 * ## Why this is a subpath rather than part of the root
 *
 * `export … from "nextly/runtime"` is a STATIC ESM edge, so putting it on the
 * root would make every consumer of `@nextlyhq/plugin-sdk` instantiate that
 * barrel — including one importing nothing but `definePlugin`. Measured from the
 * built artifact, `nextly/runtime` transitively reaches 124 modules and about
 * 3.9 MB, and pulls `fs`, `async_hooks`, `crypto`, `path` and `util` with it.
 * That is Next request-lifecycle and server Direct API code, so a browser or
 * isomorphic consumer can fail to bundle and every server plugin inherits a
 * graph it never asked for.
 *
 * A subpath makes the cost opt-in: it is paid by a plugin that wants routing and
 * by nobody else. The same reasoning already separates `/blocks`, so that a
 * plugin unrelated to blocks never pulls the engine into its type graph.
 *
 * A subpath was only half of it, and this module used to say so: the helper
 * still arrived through `nextly/runtime`, so a consumer of THIS entry paid that
 * graph anyway. Core now publishes the function as its own entry,
 * `nextly/route-path`, built from a module that imports only the reserved-path
 * list — so the cost is no longer opt-in, it is gone. Measured through package
 * resolution: this entry pulled 2,471 inputs and 21.1 MB before, and pulls 5 and
 * 1.4 KB now.
 *
 * @module routing
 */

/**
 * @experimental Anything a plugin emits a URL FOR an entry with — a sitemap
 *   `<loc>`, a canonical, a link between entries — derives it from this rather
 *   than rebuilding the rule, because a second opinion names a path the route
 *   does not serve. It returns the segments the catch-all matches, or `null`
 *   when the route would refuse the slug: a reserved path, a `.`/`..` segment,
 *   or one whose normalization changed.
 *
 *   Note what it is NOT told: the route's MOUNT. It judges the value Next hands
 *   the route, which excludes the static prefix, so a caller mounting a
 *   collection under `/blog` supplies that prefix itself — and a slug the route
 *   refuses at the root is refused under every mount, because the route decides
 *   on the same mount-less value.
 *
 *   `@nextlyhq/plugin-seo` exercises it for sitemap URLs, which starts the D55
 *   clock rather than ending it.
 */
// 🔴 From `nextly/route-path`, NOT `nextly/runtime`. Both spell the same
// function and only one of them is a leaf: `nextly/runtime` is the built route
// bundle, which has already inlined this beside its eager Direct API imports,
// so a consumer that bundles rather than externalises `nextly` pays 21 MB for a
// string function. Measured through package resolution, which is the only way
// this is visible — a source-graph check reports the leaf either way.
export { slugToStaticParam } from "nextly/route-path";
/**
 * The route's own reading of a paginated list's later pages: the segment
 * they sit under (`LIST_PAGE_SEGMENT`) and which segments are page numbers
 * (`listPageNumber`), so a plugin reserving or linking those addresses names
 * exactly the ones the route serves.
 *
 * @experimental Settles with list pagination.
 */
export { LIST_PAGE_SEGMENT, listPageNumber } from "nextly/route-path";
/**
 * The one spelling of an address in a URL: each segment composed (NFC) and
 * percent-encoded as UTF-8, as the content route, links, canonical tags and
 * redirects write it, so a plugin writing an address (a sitemap, a canonical)
 * names a page exactly as they do. From the same leaf, for the same reason.
 *
 * @experimental Settles with addresses in every script.
 */
export { addressSegment, addressSegments } from "nextly/route-path";
/**
 * Core's one slug rule, from its client-safe leaf (`nextly/slugify`, which
 * imports nothing): a plugin making an address from a title, or cutting one
 * to a tighter bound of its own, makes it exactly as the server does, in a
 * browser dialog as on the server.
 *
 * @experimental Settles with addresses in every script.
 */
export {
  SLUG_SEGMENT_MAX_BYTES,
  slugify,
  slugWithin,
  type SlugifyOptions,
  type SlugLetters,
  type SlugLimits,
} from "nextly/slugify";
