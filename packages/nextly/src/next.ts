/**
 * Next.js Config Wrapper
 *
 * Provides `withNextly()` to automatically configure Next.js for
 * compatibility with Nextly's server-side packages. This prevents
 * bundler errors (e.g., "Cannot find package 'pg'") on Vercel and
 * other serverless platforms.
 *
 * @module nextly/next
 * @since 1.0.0
 *
 * @example
 * ```typescript
 * // next.config.ts
 * import { withNextly } from "nextly/next";
 *
 * export default withNextly({
 *   // your Next.js config
 * });
 * ```
 */

import { createRequire } from "node:module";
import { resolve } from "node:path";

import { warnIfCacheComponentsOff } from "./cache-components";
import {
  BUILD_SCHEMA_VERSION_ENV,
  newestMigrationIn,
  type RunnersFolderReading,
} from "./domains/schema/build-schema-version";
import { NextlyError } from "./errors/nextly-error";
import { nextlyTracingIncludes } from "./next-runtime-includes";
import { UNFRAMED_PAGES_PREFIX } from "./plugins/unframed-pages";
import { statedDialect } from "./shared/lib/stated-dialect";
import { DEFAULT_MIGRATIONS_DIR } from "./shared/types/migrations-dir-default";
import { getSvgSecurityHeaders } from "./storage/svg-security";

// The files `withNextly` adds to every route's trace, for a config that is not
// wrapped in it to add itself.
export { nextlyTracingIncludes } from "./next-runtime-includes";

/**
 * Packages that must be loaded from node_modules at runtime
 * instead of being bundled by Next.js.
 *
 * These are server-only packages that use native Node.js features
 * (TCP sockets, native bindings, etc.) incompatible with bundling.
 */
const NEXTLY_SERVER_EXTERNAL_PACKAGES = [
  // Nextly core and adapters
  "nextly",
  "@nextlyhq/adapter-drizzle",
  "@nextlyhq/adapter-postgres",
  "@nextlyhq/adapter-mysql",
  "@nextlyhq/adapter-sqlite",
  // Database drivers
  "pg",
  "mysql2",
  "better-sqlite3",
  // ORM
  "drizzle-orm",
  // Kit — loaded lazily via createRequire (bundler-opaque), so this entry is
  // defense-in-depth rather than load-bearing; the bare package covers the
  // per-dialect payload/* subpaths in Next's externals matching.
  "drizzle-kit",
  // Auth (jose is a pure ESM package, no native bindings)
  "jose",
  // Loaded at run time and broken by a bundle: the password hasher, the image
  // library (a native binding) and the compiler that loads the config. A new
  // project's config lists them; here too, for a config wrapped with no list.
  "bcryptjs",
  "sharp",
  "esbuild",
  // The command line's keychain: a native binding no bundler can place in a
  // server chunk. No app graph reaches it (a test walks them); listed so a
  // later reach loads it from node_modules instead of failing the bundle.
  "@napi-rs/keyring",
  // The SVG sanitiser (DOMPurify on jsdom; Next.js keeps jsdom out by
  // itself). Where Node's require(esm) is off, it runs in a worker thread
  // that loads it from disk, so it must be in the function's file trace,
  // which a package bundled into a server chunk is not.
  "isomorphic-dompurify",
];

/**
 * The crawlers Next.js's own default already waits for: those that read a
 * page's head from the first HTML and run no script, so streamed metadata
 * would reach them too late. Kept as its source, from Next.js's
 * `HTML_LIMITED_BOT_UA_RE`, because setting `htmlLimitedBots` replaces that
 * default rather than adding to it; a test holds this copy to the installed
 * Next.js, so a crawler Next.js adds is not silently dropped.
 */
const NEXT_DEFAULT_HTML_LIMITED_BOTS =
  "[\\w-]-Google|Google-[\\w-]|Chrome-Lighthouse|Slurp|DuckDuckBot|baiduspider|yandex|sogou|bitlybot|tumblr|vkShare|quora link preview|redditbot|ia_archiver|Bingbot|BingPreview|applebot|facebookexternalhit|facebookcatalog|Twitterbot|LinkedInBot|Slackbot|Discordbot|WhatsApp|SkypeUriPreview|Yeti|googleweblight";

/**
 * The crawlers a Nextly site also waits for, besides Next.js's own list: the
 * main Googlebot, which Next.js leaves out because it runs scripts, but whose
 * first reading of a page is the HTML it was sent; and the AI crawlers and
 * answer engines, which run none.
 */
const NEXTLY_ADDED_HTML_LIMITED_BOTS = [
  "Googlebot",
  "GPTBot",
  "OAI-SearchBot",
  "ChatGPT-User",
  "ClaudeBot",
  "Claude-User",
  "Claude-SearchBot",
  "PerplexityBot",
  "Perplexity-User",
  "CCBot",
  "Amazonbot",
  "Bytespider",
  "meta-externalagent",
  // Meta's and Amazon's AI search crawlers and the fetchers each sends for a
  // person's request: they read the HTML they are sent, and none is known
  // to run a page's script.
  "meta-webindexer",
  "meta-externalfetcher",
  "Amzn-SearchBot",
  "Amzn-User",
  "DuckAssistBot",
  "MistralAI-User",
  "cohere-ai",
];

/**
 * `htmlLimitedBots` for a Nextly site's `next.config`: Next.js's own list and
 * the crawlers above. A request from one of them is answered with the page's
 * whole head in the first HTML, rather than streamed in after it, so what a
 * search engine or an AI crawler reads of a page is what the page's metadata
 * says. `withNextly` sets it; a config not wrapped in it sets it directly:
 *
 * ```ts
 * import { nextlyHtmlLimitedBots } from "nextly/next";
 * const nextConfig = { htmlLimitedBots: nextlyHtmlLimitedBots };
 * ```
 */
export const nextlyHtmlLimitedBots: RegExp = new RegExp(
  [NEXT_DEFAULT_HTML_LIMITED_BOTS, ...NEXTLY_ADDED_HTML_LIMITED_BOTS].join("|"),
  "i"
);

/** A path separator as a request may spell it: `/` or `%2F`. */
const SENT_SLASH = `(?:\\/|%2[fF])`;

/** Options for {@link nextlyUploadHeaders}. */
export interface NextlyUploadHeadersOptions {
  /**
   * The address local uploads are served at: the local storage's
   * `publicPath`. Defaults to `/uploads`, that setting's default.
   */
  publicPath?: string;
  /**
   * Who may show the admin's pages in a frame. Unset, the admin's pages are
   * sent `X-Frame-Options: SAMEORIGIN` alone, so only the site's own pages
   * may frame them, which stops another site, even one on a sibling
   * subdomain, laying its own page over the admin's buttons (clickjacking).
   * Set, it is the sources of a `Content-Security-Policy: frame-ancestors`
   * directive sent as well, such as `"'self' https://preview.example.com"`,
   * with `X-Frame-Options` beside it for `'self'` (`SAMEORIGIN`) and
   * `'none'` (`DENY`), the two values it can say. `false` sends neither.
   * Either way the rule comes first, so a header rule of the site's own
   * sending either header on an admin page overrides it. It widens nothing
   * for the pages nobody may frame (`/admin/alone/`), which keep a rule of
   * their own.
   */
  adminFrameAncestors?: string | false;
}

/** A rule of a Next.js config's `headers()`. */
export interface NextlyHeaderRule {
  source: string;
  headers: { key: string; value: string }[];
}

/**
 * The admin's pages as a request may spell their address: `/admin` and
 * every path below it, each character also percent-encoded (Next.js matches
 * a header rule against the address as sent but routes it decoded, so
 * `/%61dmin/approvals/1` is the approvals page), except the API handler at
 * `/admin/api`, whose route sets its own `frame-ancestors 'none'` on what
 * it answers (`createSecurityHeadersMiddleware`).
 */
const ADMIN_PAGES_SOURCE = `/:nextlyAdmin(${asSent("admin", false)}(?:${SENT_SLASH}(?!${asSent("api", false)}(?:${SENT_SLASH}|$)).*)?)`;

/**
 * The headers an admin page carries against being framed:
 * `X-Frame-Options: SAMEORIGIN` by default, which every browser reads; a
 * `frame-ancestors` policy only when the site names its sources, so a policy
 * the site sends itself is never replaced by one of Nextly's.
 */
function adminFrameHeaders(
  frameAncestors: string | false | undefined
): NextlyHeaderRule["headers"] {
  if (frameAncestors === false) return [];
  if (frameAncestors === undefined) {
    return [{ key: "X-Frame-Options", value: "SAMEORIGIN" }];
  }
  const sources = frameAncestorSources(frameAncestors);
  const headers = [
    { key: "Content-Security-Policy", value: `frame-ancestors ${sources}` },
  ];
  const xFrameOptions = X_FRAME_OPTIONS_FOR.get(sources);
  if (xFrameOptions !== undefined) {
    headers.push({ key: "X-Frame-Options", value: xFrameOptions });
  }
  return headers;
}

/**
 * The `X-Frame-Options` value saying the same as a `frame-ancestors` list.
 * It cannot list origins, so only these two have one; for any other the
 * policy stands alone, which browsers that read `frame-ancestors` follow
 * over `X-Frame-Options` anyway.
 */
const X_FRAME_OPTIONS_FOR: ReadonlyMap<string, string> = new Map([
  ["'self'", "SAMEORIGIN"],
  ["'none'", "DENY"],
]);

/**
 * The sources `adminFrameAncestors` names. The value becomes part of a
 * header, so it must be one directive's sources: never a second directive
 * (`;`), a second policy (`,`) or a line break.
 */
function frameAncestorSources(frameAncestors: string): string {
  const sources = frameAncestors.trim();
  if (sources === "" || /[;,\r\n]/.test(sources)) {
    throw NextlyError.configuration({
      logMessage: `adminFrameAncestors must be the sources of one frame-ancestors directive, such as "'self' https://preview.example.com" (got ${JSON.stringify(frameAncestors)}).`,
    });
  }
  return sources;
}

/**
 * The rule sending {@link adminFrameHeaders} on the admin's pages; none when
 * it sends nothing. Placed FIRST in every list of rules Nextly returns:
 * Next.js applies every matching rule, and when two set the same header the
 * later one wins ("If two headers match the same path and set the same
 * header key, the last header key will override the first",
 * https://nextjs.org/docs/app/api-reference/config/next-config-js/headers).
 * A site rule of its own for either header, scoped to one admin route or
 * conditional on `has`/`missing`, so overrides it on the requests it matches.
 */
function adminFrameRules(
  frameAncestors: string | false | undefined
): NextlyHeaderRule[] {
  const headers = adminFrameHeaders(frameAncestors);
  return headers.length === 0 ? [] : [{ source: ADMIN_PAGES_SOURCE, headers }];
}

/** The addresses under {@link UNFRAMED_PAGES_PREFIX}, as a request may spell them. */
const UNFRAMED_PAGES = `${UNFRAMED_PAGES_PREFIX.split("/")
  .filter(Boolean)
  .map(segment => asSent(segment, false))
  .join(SENT_SLASH)}${SENT_SLASH}.+`;
const UNFRAMED_SOURCE = `/:nextlyUnframed(${UNFRAMED_PAGES})`;

const FRAMED_BY_NOBODY = "frame-ancestors 'none'";

/**
 * The rule for the pages nobody may frame, whatever `adminFrameAncestors`
 * says: after the rule for the admin's other pages, which matches these too.
 */
const UNFRAMED_RULE: NextlyHeaderRule = {
  source: UNFRAMED_SOURCE,
  headers: [
    { key: "Content-Security-Policy", value: FRAMED_BY_NOBODY },
    { key: "X-Frame-Options", value: "DENY" },
  ],
};

/** Whether a header is named `name`, in whatever case the site wrote it. */
const isNamed = (name: string) => (header: { key: string }) =>
  header.key.toLowerCase() === name;

/**
 * The rules that keep {@link UNFRAMED_RULE} in force after the site's own
 * (`own`), for the pages nobody may frame. Where two rules set one header,
 * Next.js sends the later one's value alone, so a policy of the site's would
 * replace Nextly's there, and Nextly's, sent last, would take the site's
 * script rules with it. Each policy of the site's is therefore sent again for
 * these pages alone, on the same condition and in the same order, with the
 * refusal beside it as a second policy: a browser holds a page to every policy
 * it is sent. `X-Frame-Options` is put back under the name the site wrote it
 * by.
 */
function unframedRulesAfter(
  own: readonly NextlyHeaderRule[]
): NextlyHeaderRule[] {
  const refused = own.flatMap(rule =>
    rule.headers
      .filter(isNamed("x-frame-options"))
      .map(({ key }) => ({ key, value: "DENY" }))
  );
  const policies = own.flatMap(rule => {
    const headers = rule.headers
      .filter(isNamed("content-security-policy"))
      .map(({ key, value }) => ({
        key,
        value: `${value}, ${FRAMED_BY_NOBODY}`,
      }));
    return headers.length === 0
      ? []
      : narrowedToUnframed(rule.source).map(source => ({
          ...rule,
          source,
          headers,
        }));
  });
  return refused.length === 0
    ? policies
    : [{ source: UNFRAMED_SOURCE, headers: refused }, ...policies];
}

/** What a source's parameter matches where it gives no pattern: one segment. */
const ONE_SEGMENT = "[^/]+?";

/** Holds an address, from after its first slash, to the pages nobody may frame; takes up no characters. */
const IS_UNFRAMED = `(?=${UNFRAMED_PAGES}$)`;

/**
 * A rule's `source` narrowed to the pages nobody may frame: the addresses
 * both match, every parameter of it kept by name, so Next.js fills in the
 * rule's values as it does for the site's own rule.
 *
 * The check that an address is one of those pages takes up no characters and
 * stands right after the first slash. A parameter there takes the slash with
 * it, so the check goes inside that parameter's own pattern; before anything
 * else it is a parameter of its own.
 *
 * A first parameter that repeats (`/:path*`) is written as one that takes all
 * its segments at once, since its pattern is asked of each segment, and only
 * the first starts where the check holds. One that may be left out
 * (`/:locale?/...`) is no place for the check where it is, so the source
 * without it is narrowed as well, and comes first: where both match, the one
 * with the parameter is sent, as Next.js reads the site's own.
 */
function narrowedToUnframed(source: string): string[] {
  const rest = source.slice(1);
  const first = firstParameter(rest);
  if (first === null) {
    // Next.js asks for text between two parameters, or the later one's pattern.
    const spelled = rest.replace(
      /^(\{:\w+)(?![\w(])/,
      (_, named: string) => `${named}(${ONE_SEGMENT})`
    );
    return [`/:nextlyUnframed(${IS_UNFRAMED})${spelled}`];
  }
  const { name, pattern, modifier, after } = first;
  const segments =
    modifier === "*" || modifier === "+"
      ? `(?:${pattern})(?:/(?:${pattern}))*`
      : `(?:${pattern})`;
  const mayBeLeftOut = modifier === "*" || modifier === "?";
  return [
    ...(mayBeLeftOut && after.startsWith("/") ? narrowedToUnframed(after) : []),
    `/${name}(${IS_UNFRAMED}${segments})${after}`,
  ];
}

/**
 * The parameter `rest` starts with, as Next.js reads a source: its name
 * (`:path`), its pattern in parentheses or one segment, or a pattern alone,
 * and whether it may be left out or repeats. Null where it starts with none,
 * or with one that is never closed, which Next.js refuses itself.
 */
function firstParameter(rest: string): {
  name: string;
  pattern: string;
  modifier: string;
  after: string;
} | null {
  const name = /^:\w+/.exec(rest)?.[0] ?? "";
  const written = parenthesized(rest.slice(name.length));
  if (written === null || (name === "" && written === "")) return null;
  const end = name.length + written.length;
  const modifier = /^[*+?]/.exec(rest.slice(end))?.[0] ?? "";
  return {
    name,
    pattern: written === "" ? ONE_SEGMENT : written.slice(1, -1),
    modifier,
    after: rest.slice(end + modifier.length),
  };
}

/** The parentheses `text` starts with and all they hold, "" where it starts with none, null where they never close. */
function parenthesized(text: string): string | null {
  if (!text.startsWith("(")) return "";
  let depth = 0;
  for (const { 0: found, index } of text.matchAll(/\\.|[()]/gs)) {
    if (found === "(") depth += 1;
    if (found === ")") depth -= 1;
    if (depth === 0) return text.slice(0, index + 1);
  }
  return null;
}

/**
 * Header rules for a Next.js config's `headers()`, for media stored on local
 * disk. Next.js serves a file in `public/uploads` itself, as a static file,
 * whenever it has it (every request in development, and every file present
 * when a production server starts), so the uploads route never sees those
 * requests and cannot set their headers. These rules send the same ones it
 * does: `nosniff` on every upload, and on an SVG the policy that stops it
 * running script or loading anything when opened directly
 * (`getSvgSecurityHeaders`). An `<img>` or a CSS background draws it as
 * before.
 *
 * They also carry the admin's pages' refusal to be framed by another site
 * (`adminFrameAncestors`): the admin is prebuilt HTML Next.js serves itself,
 * like those files, so a `headers()` rule is the one place its headers can
 * be set, and this is the call every Nextly app's `headers()` already makes.
 * That rule is first in the list, so the site's own rules listed after these
 * override it on the requests they match. The rule after it is for the pages
 * nobody may frame, under `/admin/alone/`: a site whose own rules send a
 * `Content-Security-Policy` or `X-Frame-Options` there overrides that one too,
 * unless its config is wrapped in `withNextly`, which keeps both. `withNextly`
 * adds them; a config not wrapped in it adds them itself:
 *
 * ```ts
 * import { nextlyUploadHeaders } from "nextly/next";
 * const nextConfig = {
 *   async headers() {
 *     return [...nextlyUploadHeaders()];
 *   },
 * };
 * ```
 */
export function nextlyUploadHeaders(
  options: NextlyUploadHeadersOptions = {}
): NextlyHeaderRule[] {
  return [
    ...adminFrameRules(options.adminFrameAncestors),
    UNFRAMED_RULE,
    ...uploadFileRules(options.publicPath),
  ];
}

/** The rules for local uploads alone: `nosniff`, and an SVG's policy. */
function uploadFileRules(publicPath: string | undefined): NextlyHeaderRule[] {
  const folder = (publicPath ?? "/uploads")
    .split("/")
    .filter(Boolean)
    .map(segment => asSent(segment, false))
    .join(SENT_SLASH);
  const svg = getSvgSecurityHeaders();
  return [
    {
      source: `/:nextlyUpload(${folder}${SENT_SLASH}.+)`,
      headers: [
        { key: "X-Content-Type-Options", value: svg["X-Content-Type-Options"] },
      ],
    },
    {
      // A name ending in `.svg` in any case, as an upload's type is read
      // from its name case-insensitively, at any depth below the folder.
      source: `/:nextlyUpload(${folder}${SENT_SLASH}.*${asSent(".svg", true)})`,
      headers: Object.entries(svg).map(([key, value]) => ({ key, value })),
    },
  ];
}

/**
 * A pattern for `text` as a request may spell it in an address: each
 * character as itself or percent-encoded, in either hex case, and each
 * letter in either case when `anyCase`.
 *
 * Next.js matches a header rule against the address as sent, but finds a
 * static file by the address decoded, so `/uploads/icon.%73vg` is served
 * `icon.svg`. A rule matching only the plain spelling would leave that
 * request without the file's headers.
 */
function asSent(text: string, anyCase: boolean): string {
  return [...text]
    .map(char => {
      const spellings = anyCase
        ? [...new Set([char.toLowerCase(), char.toUpperCase()])]
        : [char];
      const alternatives = spellings.flatMap(spelling => [
        spelling.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"),
        `%${hexAnyCase(spelling.charCodeAt(0))}`,
      ]);
      return `(?:${alternatives.join("|")})`;
    })
    .join("");
}

/** A byte's two hex digits, each letter in either case. */
function hexAnyCase(code: number): string {
  return [...code.toString(16).padStart(2, "0")]
    .map(digit =>
      /[a-f]/.test(digit) ? `[${digit}${digit.toUpperCase()}]` : digit
    )
    .join("");
}

/**
 * The app's own `headers()` between Nextly's rules: the admin's rule against
 * being framed first, so any rule of the site's for the same header on an
 * admin page overrides it; after the site's, the rules that keep the pages
 * nobody may frame refused, the site's own policy kept beside; and the upload
 * rules last, so an SVG upload keeps its stricter policy whatever a site-wide
 * rule sets.
 */
function withUploadHeaders(
  nextConfig: Record<string, unknown>,
  options: WithNextlyOptions
): () => Promise<NextlyHeaderRule[]> {
  const theirs = nextConfig.headers as
    | (() => Promise<NextlyHeaderRule[]>)
    | undefined;
  return async () => {
    // A config that sends the upload rules itself, as a new project's does
    // from its own `headers()`, gets them once: its copies are dropped and
    // Nextly's put back in their places. Its copy is the default set, so
    // that is dropped too when this config sets `adminFrameAncestors`.
    const sent = new Set(
      nextlyUploadHeaders().map(rule => JSON.stringify(rule))
    );
    const own = ((await theirs?.()) ?? []).filter(
      rule => !sent.has(JSON.stringify(rule))
    );
    return [
      ...adminFrameRules(options.adminFrameAncestors),
      UNFRAMED_RULE,
      ...own,
      ...unframedRulesAfter(own),
      ...uploadFileRules(undefined),
    ];
  };
}

/**
 * Wraps a Next.js config to add Nextly-required settings.
 *
 * Warns once when the config has Cache Components or Partial Prefetching
 * off: Nextly supports only both on.
 *
 * Sets `htmlLimitedBots` to {@link nextlyHtmlLimitedBots} unless the config
 * sets its own, so search engines and AI crawlers read each page's whole head
 * in the first HTML.
 *
 * Automatically adds server-external packages so database drivers
 * and adapters are loaded from node_modules at runtime instead of
 * being bundled (which fails on serverless platforms like Vercel).
 *
 * @param nextConfig - Your Next.js configuration
 * @returns Enhanced Next.js configuration with Nextly compatibility
 *
 * @example
 * ```typescript
 * // next.config.ts
 * import { withNextly } from "nextly/next";
 *
 * export default withNextly({
 *   images: {
 *     remotePatterns: [{ hostname: "example.com" }],
 *   },
 * });
 * ```
 *
 * @example With other plugins
 * ```typescript
 * import { withNextly } from "nextly/next";
 *
 * const nextConfig = {
 *   reactCompiler: true,
 * };
 *
 * export default withNextly(nextConfig);
 * ```
 */
/**
 * The files a site serves at its root that plugins may answer for: the
 * crawler files every site has a place for. A plugin route mounted at the
 * root (`mount: "root"`) answers one of them behind the API handler.
 */
const ROOT_FILES = [
  "/robots.txt",
  "/sitemap.xml",
  "/llms.txt",
  // The whole site in one file, which tools reading llms.txt may ask for too.
  "/llms-full.txt",
] as const;

/**
 * The neutral prefix a site's own generated files are served under, such as
 * a stylesheet a plugin writes for every page: forwarded, path and all, to
 * the API handler, where a plugin route mounted at the root under `/_site/`
 * answers. Core knows nothing of what is served there. Like the root files,
 * the site's own (a `public/_site` file, a page, a rewrite of its own) comes
 * first; an `app/_site` folder is private to Next and serves nothing.
 */
const SITE_FILES_SOURCE = "/_site/:path*";

/** An address under {@link SITE_FILES_SOURCE}, to ask whether the site rewrites them itself. */
const SITE_FILES_SAMPLE = "/_site/file.css";

/**
 * The IndexNow key file: a key of 32 lower-case hex characters, served at the
 * site's root, where the protocol requires it to prove the whole host. Like
 * the files above, the site's own (a `public/` file, a route, a rewrite of
 * its own) comes first, and a plugin route mounted at
 * {@link KEY_FILE_ROUTE_PREFIX} answers it otherwise, with no Proxy needed.
 */
const KEY_FILE_SOURCE = "/:key([0-9a-f]{32}).txt";

/**
 * Where the key file is answered behind the API handler: `<prefix>/<key>`. A
 * plugin's root route at `/indexnow-key/:key` answers it.
 */
export const KEY_FILE_ROUTE_PREFIX = "/indexnow-key";

/**
 * Where a feed file is answered behind the API handler: `<prefix><address>`,
 * so `/blog/feed.xml` reaches `<api>/feed-files/blog/feed.xml`. A plugin's
 * root route at that path answers it. A prefix of its own, as the key file's
 * is, so a feed under a name the built-in router claims (`/users/feed.xml`)
 * still reaches the plugin.
 */
export const FEED_FILE_ROUTE_PREFIX = "/feed-files";

/**
 * The feed addresses a plugin may answer: `feed.xml` at the site's root, or
 * in one folder of it (`/blog/feed.xml`), the names feed readers and sites
 * use for a site's feed and a section's. On the same terms as the files
 * above: the site's own page, route file, `public/` file or rewrite of such
 * an address comes first.
 */
const ROOT_FEED_SOURCE = "/feed.xml";
const SECTION_FEED_SOURCE = "/:section/feed.xml";

/**
 * Where a folder's llms files are answered behind the API handler:
 * `<prefix><address>`, so `/docs/llms.txt` reaches
 * `<api>/llms-files/docs/llms.txt`. A plugin's root route at that path
 * answers it, on the same terms as a folder's feed.
 */
export const LLMS_FILE_ROUTE_PREFIX = "/llms-files";

/**
 * The llms files a folder of the site may have of its own, as the llms.txt
 * proposal allows a file to cover the addresses under its path.
 */
const FOLDER_LLMS_FILES = ["llms.txt", "llms-full.txt"] as const;

/**
 * A folder name no site's rule names, to ask whether a rule reaches every
 * folder's file rather than one folder's.
 */
const ANY_FOLDER_SAMPLE = "nextly-any-folder-7f3a";

/**
 * A folder name a folder file's rewrite can leave to the site by name: the
 * characters an address's segment holds unescaped, none of which a route
 * pattern reads as anything but itself once `.` is escaped.
 */
const PLAIN_FOLDER = /^[A-Za-z0-9._~-]+$/;

/**
 * The source of the rewrite of `/<folder>/<file>` to a plugin, given the
 * sources of the site's own rewrites; none where the site rewrites every
 * folder's `file` itself. Next asks our `afterFiles` before the site's
 * `fallback`, so a folder the site rewrites, such as `/blog/feed.xml` or
 * `/blog/:path*`, is left out of the pattern by name and keeps reaching the
 * site's rule. A site rule under a folder pattern this cannot read name by
 * name (`/:lang(en|fr)/feed.xml`, `/:lang(en|fr)/:path*`) that reaches a
 * folder's `file` keeps every folder's.
 */
function sectionFileSource(
  theirs: readonly string[],
  matches: (source: string, path: string) => boolean,
  file: string
): string | null {
  const claimed = new Set<string>();
  for (const source of theirs) {
    // Asked of a folder no site names, so a rule for one folder (even one
    // called `section`) is left out by name below rather than read as a
    // rule for every folder.
    if (matches(source, `/${ANY_FOLDER_SAMPLE}/${file}`)) return null;
    const folder = /^\/([^/]+)\//.exec(source)?.[1];
    if (folder === undefined) continue;
    if (!PLAIN_FOLDER.test(folder)) {
      // A folder pattern (`/:lang(en|fr)/:path*`) can't be left out by name:
      // read as one plain folder, a rule whose rest reaches the file keeps
      // every folder's for the site.
      const rest = source.slice(folder.length + 1);
      if (matches(`/x${rest}`, `/x/${file}`)) return null;
      continue;
    }
    if (matches(source, `/${folder}/${file}`)) claimed.add(folder);
  }
  if (claimed.size === 0) return `/:section/${file}`;
  // A lookahead at the folder's start, which Next's matcher accepts inside a
  // non-capturing group: any folder but the ones the site rewrites.
  const names = [...claimed].map(folder => folder.replace(/\./g, "\\."));
  return `/:section((?:(?!(?:${names.join("|")})/)[^/]+))/${file}`;
}

/**
 * The source of the forward of `/_site/`, around the site's own rules: none
 * where a rule of the site's reaches any address under it (`/_site/:file`, a
 * catch-all), and otherwise every address but those under a folder the site
 * rewrites itself (`/_site/assets/:path*`), whichever phase its rule is in:
 * Next asks `afterFiles` before `fallback`, so a forward of ours there would
 * win over the site's own fallback.
 */
function siteFilesSource(
  theirs: readonly string[],
  matches: (source: string, path: string) => boolean
): string | null {
  const claimed = new Set<string>();
  for (const source of theirs) {
    if (matches(source, SITE_FILES_SAMPLE)) return null;
    const folder = /^\/_site\/([^/]+)(?:\/|$)/.exec(source)?.[1];
    if (folder === undefined) continue;
    // A folder pattern can't be left out by name: the whole of `/_site/` is
    // left to the site.
    if (!PLAIN_FOLDER.test(folder)) return null;
    claimed.add(folder);
  }
  if (claimed.size === 0) return SITE_FILES_SOURCE;
  // Any address under `/_site/` but one in a folder the site rewrites.
  const names = [...claimed].map(folder => folder.replace(/\./g, "\\."));
  return `/_site/:path((?!(?:${names.join("|")})(?:/|$)).*)`;
}

/** A key file's address, to ask whether the site rewrites such addresses itself. */
const KEY_FILE_SAMPLE = `/${"0".repeat(32)}.txt`;

/** Options for {@link withNextly}. */
export interface WithNextlyOptions {
  /**
   * Where the app mounts Nextly's API handler. Defaults to `/admin/api`, the
   * scaffolded `app/admin/api/[[...params]]` route.
   */
  apiRoute?: string;
  /** More root files, beyond robots.txt, sitemap.xml, llms.txt and llms-full.txt, that a plugin answers. */
  rootFiles?: readonly string[];
  /**
   * Whether `/feed.xml` and `/<folder>/feed.xml` reach a plugin that answers
   * feeds, where the site serves no file of its own there. On by default.
   * Turn it off where the site's own dynamic route answers such an address
   * (`app/[section]/feed.xml/route.ts`): a rewrite is asked before a dynamic
   * route, so the plugin would answer it instead.
   */
  feedFiles?: boolean;
  /**
   * Whether `/<folder>/llms.txt` and `/<folder>/llms-full.txt` reach a
   * plugin that answers a folder's own llms files, where the site serves no
   * file of its own there. On by default. Turn it off where the site's own
   * dynamic route answers such an address (`app/[section]/llms.txt/route.ts`):
   * a rewrite is asked before a dynamic route, so the plugin would answer it
   * instead.
   */
  folderLlmsFiles?: boolean;
  /**
   * The app's migrations folder, relative to the project root, as
   * `db.migrationsDir` in the Nextly config sets it. Defaults to
   * `./src/db/migrations`, that setting's default. Its newest migration is
   * the build's schema version, which a production start compares with the
   * database's.
   */
  migrationsDir?: string;
  /**
   * The database dialect the app's migrations run on, which decides which of
   * a migration's dialect variants runs and how an earlier Schema Builder's
   * files are recognised. Defaults to the one the environment states
   * (`DB_DIALECT`, else the one `DATABASE_URL` implies, else PostgreSQL), as
   * Nextly reads it at run time.
   */
  dialect?: "postgresql" | "mysql" | "sqlite";
  /**
   * Who may show the admin's pages in a frame, as
   * {@link NextlyUploadHeadersOptions.adminFrameAncestors} says: unset,
   * `X-Frame-Options: SAMEORIGIN` alone; a string, also that
   * `frame-ancestors` policy; `false`, neither.
   */
  adminFrameAncestors?: string | false;
}

type Rewrite = Record<string, unknown>;
interface RewritePhases {
  beforeFiles: Rewrite[];
  afterFiles: Rewrite[];
  fallback: Rewrite[];
}

/** Whether a rewrite source of the site's can match `path`. */
type SourceMatcher = (source: string, path: string) => boolean;

/** Next's own reader of a rule's `source`; none should a Next release move it. */
async function nextPathMatch(): Promise<GetPathMatch | undefined> {
  try {
    const mod = (await import(
      "next/dist/shared/lib/router/utils/path-match.js"
    )) as {
      getPathMatch?: GetPathMatch;
      default?: { getPathMatch?: GetPathMatch };
    };
    return mod.getPathMatch ?? mod.default?.getPathMatch;
  } catch {
    return undefined;
  }
}

/**
 * Next's own matcher for rewrite sources, so a pattern counts as matching
 * exactly when Next would apply it. Should a Next release move it, a source
 * with a parameter in its first segment (`/:path*`) is taken to match: the
 * site's rewrite is kept, as when it matches.
 */
async function sourceMatcher(): Promise<SourceMatcher> {
  const getPathMatch = await nextPathMatch();
  if (getPathMatch) {
    return (source, path) => getPathMatch(source)(path) !== false;
  }
  return (source, path) => source === path || /^\/[:(*]/.test(source);
}
type GetPathMatch = (
  source: string,
  options?: { strict?: boolean; regexModifier?: (pattern: string) => string }
) => (path: string) => Record<string, unknown> | false;

/** The rewrites of the feed files to the handler's feed routes, around the site's own rules. */
function feedRewrites(
  theirs: readonly string[],
  matches: (source: string, path: string) => boolean,
  apiRoute: string
): Rewrite[] {
  const rewrites: Rewrite[] = [];
  if (!theirs.some(source => matches(source, ROOT_FEED_SOURCE))) {
    rewrites.push({
      source: ROOT_FEED_SOURCE,
      destination: `${apiRoute}${FEED_FILE_ROUTE_PREFIX}${ROOT_FEED_SOURCE}`,
    });
  }
  const section = sectionFileSource(theirs, matches, "feed.xml");
  if (section !== null) {
    rewrites.push({
      source: section,
      destination: `${apiRoute}${FEED_FILE_ROUTE_PREFIX}${SECTION_FEED_SOURCE}`,
    });
  }
  return rewrites;
}

/**
 * The rewrites of a folder's llms files to the handler's routes for them,
 * around the site's own rules: each folder's left to a site that rewrites
 * that folder's file itself.
 */
function folderLlmsRewrites(
  theirs: readonly string[],
  matches: (source: string, path: string) => boolean,
  apiRoute: string
): Rewrite[] {
  return FOLDER_LLMS_FILES.flatMap(file => {
    const source = sectionFileSource(theirs, matches, file);
    return source === null
      ? []
      : [
          {
            source,
            destination: `${apiRoute}${LLMS_FILE_ROUTE_PREFIX}/:section/${file}`,
          },
        ];
  });
}

/**
 * The site's own rewrites, with each root file rewritten to the API handler
 * after them. `afterFiles` is checked once the site's own pages, route files
 * (`app/robots.ts`) and `public/` files have been, and before its dynamic
 * pages (`app/[[...slug]]`), so a plugin answers only where the site does not.
 * A root file the site rewrites itself, in any phase, is left to the site:
 * Next asks `afterFiles` before `fallback`, so an entry of ours would win over
 * the site's own fallback. Rewritten to the handler, never past it, so no core
 * route is exposed at the root.
 */
function withRootFileRewrites(
  config: Record<string, unknown>,
  options: WithNextlyOptions
): () => Promise<RewritePhases> {
  const own = config.rewrites as (() => unknown) | undefined;
  const apiRoute = (options.apiRoute ?? "/admin/api").replace(/\/+$/, "");
  const files = [...new Set([...ROOT_FILES, ...(options.rootFiles ?? [])])];
  return async () => {
    // As Next calls it: a method of the config, which may read `this`.
    const theirs: unknown = own ? await own.call(config) : undefined;
    const phases: Partial<RewritePhases> = Array.isArray(theirs)
      ? // A plain list is Next's `afterFiles`.
        { afterFiles: theirs as Rewrite[] }
      : (theirs ?? {});
    const all = [
      ...(phases.beforeFiles ?? []),
      ...(phases.afterFiles ?? []),
      ...(phases.fallback ?? []),
    ];
    const matches = await sourceMatcher();
    const rootRewrites = files
      .filter(
        file =>
          !all.some(
            rule =>
              typeof rule.source === "string" && matches(rule.source, file)
          )
      )
      .map(file => ({ source: file, destination: `${apiRoute}${file}` }));
    // The key file, on the same terms: left to a site that rewrites such an
    // address itself.
    const keyFileRewrites = all.some(
      rule =>
        typeof rule.source === "string" && matches(rule.source, KEY_FILE_SAMPLE)
    )
      ? []
      : [
          {
            source: KEY_FILE_SOURCE,
            destination: `${apiRoute}${KEY_FILE_ROUTE_PREFIX}/:key`,
          },
        ];
    // The site's generated files under `/_site/`, on the same terms: shaped
    // around the folders under it the site rewrites itself (`siteFilesSource`).
    const siteSource = siteFilesSource(
      all.flatMap(rule =>
        typeof rule.source === "string" ? [rule.source] : []
      ),
      matches
    );
    const siteFileRewrites =
      siteSource === null
        ? []
        : [
            {
              source: siteSource,
              // The whole address under `/_site/`, as the source captured it.
              destination: `${apiRoute}/_site/${siteSource === SITE_FILES_SOURCE ? ":path*" : ":path"}`,
            },
          ];
    // The feed files, on the same terms: the root's left to a site that
    // rewrites it itself, each folder's to a site that rewrites that folder's,
    // and all of them where the site turns them off.
    // The sources of the site's own rules, which the folder files' rewrites
    // are shaped around.
    const theirSources = all.flatMap(rule =>
      typeof rule.source === "string" ? [rule.source] : []
    );
    const feedFileRewrites =
      options.feedFiles === false
        ? []
        : feedRewrites(theirSources, matches, apiRoute);
    // A folder's own llms files, on the same terms as a folder's feed.
    const llmsFileRewrites =
      options.folderLlmsFiles === false
        ? []
        : folderLlmsRewrites(theirSources, matches, apiRoute);
    return {
      beforeFiles: phases.beforeFiles ?? [],
      afterFiles: [
        ...(phases.afterFiles ?? []),
        ...rootRewrites,
        ...keyFileRewrites,
        ...siteFileRewrites,
        ...feedFileRewrites,
        ...llmsFileRewrites,
      ],
      fallback: phases.fallback ?? [],
    };
  };
}

/**
 * The runner's reading of the migrations folder (`readMigrationFolderSync`),
 * loaded when it is first needed: it brings the core schema with it, which
 * would add most of a second to every load of `next.config`, and a folder
 * needs it only when it holds a file an earlier Schema Builder wrote.
 *
 * Required synchronously, since `withNextly` returns the config at once: the
 * built `cli/utils` entry, which sits beside this one in `dist`.
 */
function loadRunnersReading(): RunnersFolderReading {
  const loaded = createRequire(import.meta.url)("./cli/utils/index.mjs") as {
    readMigrationFolderSync: RunnersFolderReading;
  };
  return loaded.readMigrationFolderSync;
}

export function withNextly<T extends object>(
  // A function is an object too, but not a config this can wrap.
  nextConfig: T extends (...args: never[]) => unknown ? never : T,
  options: WithNextlyOptions = {}
): T {
  // Next.js also takes a config written as a function of the build phase.
  // Spread as an object it would keep none of the app's settings, so it is
  // refused here, at the one place that would lose them, rather than lost.
  if (typeof nextConfig === "function") {
    throw NextlyError.configuration({
      logMessage:
        "withNextly() takes a Next.js config object, not a function of the build phase: call withNextly() on the object it returns.",
    });
  }
  // Any object: Next.js types a config as `NextConfig`, an interface with no
  // index signature, so asking for `Record<string, unknown>` refused
  // `withNextly(nextConfig)` in a typed next.config.ts. Read through one view
  // of its fields; what comes back keeps the config's own type.
  const config = nextConfig as Record<string, unknown>;
  // Read while Next.js loads the config, before anything builds or serves.
  // Only here does Nextly see `partialPrefetching`: Next.js passes it to no
  // code at run time.
  warnIfCacheComponentsOff(
    {
      cacheComponents: config.cacheComponents,
      partialPrefetching: config.partialPrefetching,
    },
    "this next.config"
  );

  const existing =
    (config.serverExternalPackages as string[] | undefined) ?? [];

  // Merge without duplicates
  const merged = [
    ...new Set([...existing, ...NEXTLY_SERVER_EXTERNAL_PACKAGES]),
  ];

  // Force-include database packages in Vercel Lambda output, and the
  // Next.js files Nextly loads at request time through requires no trace
  // follows (`nextlyTracingIncludes`). pnpm's strict .pnpm store uses
  // symlinks for peer deps, but Vercel's Lambda filesystem doesn't follow
  // symlink chains.
  //
  // Next.js reads `outputFileTracingIncludes` at the top level only. Under
  // `experimental` it warns on every build that the key is unrecognized and
  // has moved, then copies it to the top level by assignment, replacing the
  // app's own. So the app's entries, from either place, are merged with
  // Nextly's at the top level, and none is left under `experimental`.
  const { outputFileTracingIncludes: experimentalIncludes, ...experimental } =
    (config.experimental as Record<string, unknown> | undefined) ?? {};
  const includes = mergeIncludes(
    mergeIncludes(
      config.outputFileTracingIncludes as TracingIncludes | undefined,
      experimentalIncludes as TracingIncludes | undefined
    ),
    { "/**": nextlyTracingIncludes() }
  );

  // The build's schema version: the newest migration in the app's folder,
  // named while Next.js loads this config, from the project root it loads it
  // in. Handed to the server two ways, since Nextly itself is a server
  // external that Next.js does not inline values into: through `env`, which
  // Next.js inlines into the app's `instrumentation.ts` for it to pass to
  // `createRegister` on every host, and on `process.env`, which Next.js keeps
  // for the server `next start` starts after loading the config, for a hook
  // that passes none. No migration, no version, and a production start then
  // compares nothing.
  // Read as the runner reads it on the app's dialect, so a file the runner
  // sets aside is never named; its reading is loaded only for a folder that
  // could hold one (`loadRunnersReading`).
  const buildVersion = newestMigrationIn(
    resolve(process.cwd(), options.migrationsDir ?? DEFAULT_MIGRATIONS_DIR),
    options.dialect ?? statedDialect(process.env),
    loadRunnersReading
  );
  if (buildVersion !== undefined) {
    process.env[BUILD_SCHEMA_VERSION_ENV] = buildVersion;
  }
  const env = config.env as Record<string, string> | undefined;

  return {
    ...nextConfig,
    ...(buildVersion === undefined
      ? {}
      : { env: { ...env, [BUILD_SCHEMA_VERSION_ENV]: buildVersion } }),
    serverExternalPackages: merged,
    ...(config.experimental === undefined ? {} : { experimental }),
    outputFileTracingIncludes: includes,
    // The app's own list stands where it set one; otherwise Nextly's, so the
    // crawlers it names read each page's whole head in the first HTML.
    htmlLimitedBots: config.htmlLimitedBots ?? nextlyHtmlLimitedBots,
    rewrites: withRootFileRewrites(config, options),
    // Local uploads Next.js serves as static files carry the headers the
    // uploads route sends.
    headers: withUploadHeaders(config, options),
  };
}

/** Next.js's `outputFileTracingIncludes`: route pattern to file globs. */
type TracingIncludes = Record<string, string[]>;

/** Both sets of globs for each route pattern, `first`'s before `second`'s, each glob once. */
function mergeIncludes(
  first: TracingIncludes | undefined,
  second: TracingIncludes | undefined
): TracingIncludes {
  const merged: TracingIncludes = { ...first };
  for (const [pattern, globs] of Object.entries(second ?? {})) {
    merged[pattern] = [...new Set([...(merged[pattern] ?? []), ...globs])];
  }
  return merged;
}
