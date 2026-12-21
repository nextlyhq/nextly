/**
 * Next.js's request functions, as the Next.js entry reaches them: each
 * loaded inside the call that needs it, never at the top of a module.
 *
 * `next` declares no `exports`, so Node's own ESM loader finds a subpath of
 * it only by its file name, and a module-level `import ... from
 * "next/headers"` fails to load under it (`ERR_MODULE_NOT_FOUND`). That took
 * the whole entry down wherever Next.js's bundler does not load it:
 * `next.config` calling `linkPageHeaders`, a script, a site's own tests.
 * Loaded here, inside the call, the entry loads anywhere, and in a Next.js
 * app the bundler resolves each literal `import()` exactly as it resolved
 * the static import. Not the `.js` file name, which Node resolves but which
 * sends Turbopack into Next.js internals that are not on disk; not
 * `createRequire`, which a test's `vi.mock` cannot reach and a bundled copy
 * would resolve from a build-time path.
 *
 * Each function still needs a request, as Next.js's own do: a call outside
 * Next.js's runtime fails, now at the call rather than at the entry's load.
 *
 * @module next/request
 */
// Types only, erased from the build: no `next/*` module is loaded here.
import type { cookies, headers } from "next/headers";

/** What Next.js's `headers()` resolves to. */
type RequestHeaders = Awaited<ReturnType<typeof headers>>;
/** What Next.js's `cookies()` resolves to. */
type RequestCookies = Awaited<ReturnType<typeof cookies>>;

/** The request's headers, from `next/headers`. */
export async function requestHeaders(): Promise<RequestHeaders> {
  const next = await import("next/headers");
  return next.headers();
}

/** The request's cookies, from `next/headers`: for an action to write, or a page to read. */
export async function requestCookies(): Promise<RequestCookies> {
  const next = await import("next/headers");
  return next.cookies();
}

/**
 * Send the visitor to `path` with Next.js's `redirect`, which throws the
 * signal Next.js answers with a redirect: call it outside any `try`.
 */
export async function redirectTo(path: string): Promise<never> {
  const { redirect } = await import("next/navigation");
  return redirect(path);
}
