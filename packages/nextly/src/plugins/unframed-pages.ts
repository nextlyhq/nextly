/**
 * The one address the admin's pages that nobody may frame are served under.
 *
 * The headers that forbid framing are decided while the site is built, when
 * no plugin has been asked anything: Next.js runs the config's `headers()`
 * then and keeps the answer. So a page is covered by where it is, not by what
 * it declares: `nextly/next` sends the headers for everything under this
 * address, and a page that declares `forbidsFraming` is given an address under
 * it. Nothing else is served there.
 *
 * Its own module, importing nothing, since the site's `next.config` and the
 * admin's browser bundle both read it.
 *
 * @module plugins/unframed-pages
 */

/** Ahead of a plugin's slug and its page's path: `/admin/alone/<slug>/<path>`. */
export const UNFRAMED_PAGES_PREFIX = "/admin/alone/";
