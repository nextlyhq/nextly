/**
 * The site's Proxy: every request it matches is handed to the handlers the
 * site's plugins contribute before the page is served. The SEO plugin's serve
 * redirects, log addresses nobody holds, keep a site off production out of
 * search results and answer each page's plain-text copy. Added by
 * `nextly plugins add @nextlyhq/plugin-seo`; it is yours to change.
 *
 * https://nextlyhq.com/docs/plugins/proxy
 */
import { composeProxy, createNextlyProxy } from "nextly/runtime";

import nextlyConfig from "../nextly.config";

export const proxy = composeProxy(createNextlyProxy(nextlyConfig));

// The pattern `nextlyProxyMatcher` (from "nextly/runtime") holds, written out:
// Next.js reads the matcher when it builds, without running this file, and
// refuses a value imported from elsewhere.
export const config = {
  matcher: [
    "/((?!_next/static|_next/image|admin(?:/|$)|.*\\.(?:js|mjs|cjs|css|map|png|jpe?g|gif|webp|avif|svg|ico|bmp|tiff?|woff2?|ttf|otf|eot|mp4|webm|ogg|mp3|wav|flac|m4a|mov)$).*)",
  ],
};
