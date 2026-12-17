/**
 * The origin this site's absolute URLs are built from.
 *
 * Absolute URLs are needed in places that leave the browser's context —
 * `metadataBase`, canonical links, Open Graph tags, the sitemap, RSS and
 * JSON-LD. A relative path is meaningless in all of them, so something has to
 * name the origin.
 *
 * ## Why two variables, in this order
 *
 * `NEXT_PUBLIC_SITE_URL` is where READERS find the site. `NEXT_PUBLIC_APP_URL`
 * is where the Nextly app itself lives — the admin, the API, the origin its
 * emails and preview links point at. They are usually the same host and are
 * not the same question: a headless setup serves its public pages from one
 * origin and runs the admin on another.
 *
 * So the public one wins when it is set, and the app's own origin is used when
 * it is not: a project that set only the app's address must not publish
 * `localhost` canonicals and OG tags to production, silently, because nothing
 * about a wrong absolute URL fails at build time.
 *
 * ## On Vercel, Vercel's production address
 *
 * With neither set, a Vercel deployment uses the production address Vercel
 * gives the project (`VERCEL_PROJECT_PRODUCTION_URL`, always https), so a
 * project deployed with no address configured still publishes its real one.
 * Previews use it too, which is what a canonical link should name. The
 * browser reads Vercel's `NEXT_PUBLIC_` copy, the only one Next inlines.
 * `VERCEL_ENV=development` is `vercel dev` or `vercel env pull` on a laptop,
 * where links must stay on the local server, so it is skipped there.
 *
 * ## The development fallback reads the port it is actually served on
 *
 * Not a hardcoded 3000. Next assigns `process.env.PORT` to the port it ends up
 * listening on — after its own "port in use, using available port instead"
 * fallback — so this follows `next dev -p 4000`, and follows Next onto a
 * different port when 3000 is taken. A literal cannot do either, and the
 * failure is quiet: pages render while every absolute URL points somewhere
 * nothing is listening.
 *
 * `PORT` is a server-side value and is not inlined into client bundles, so a
 * client component importing this reads the plain default. That is the same
 * answer it would have had anyway, and client code should prefer
 * `window.location.origin`, which is exact. The `3000` left is Next's own
 * default port, for when nothing has set `PORT`, as in `next build`.
 */
const DEV_PORT = process.env.PORT ?? "3000";

/** Vercel's production address for this project, outside development; else undefined. */
function vercelProductionUrl(): string | undefined {
  const host =
    process.env.VERCEL_PROJECT_PRODUCTION_URL ??
    process.env.NEXT_PUBLIC_VERCEL_PROJECT_PRODUCTION_URL;
  const env = process.env.VERCEL_ENV ?? process.env.NEXT_PUBLIC_VERCEL_ENV;
  return host && env !== "development" ? `https://${host}` : undefined;
}

export const SITE_URL =
  process.env.NEXT_PUBLIC_SITE_URL ??
  process.env.NEXT_PUBLIC_APP_URL ??
  vercelProductionUrl() ??
  `http://localhost:${DEV_PORT}`;

/**
 * Join a path onto {@link SITE_URL} without duplicating slashes.
 *
 * @param path - A root-relative path; a leading slash is optional
 * @returns The absolute URL
 */
export function absoluteUrl(path = "/"): string {
  const base = SITE_URL.replace(/\/$/, "");
  const p = path.startsWith("/") ? path : `/${path}`;
  return `${base}${p}`;
}
