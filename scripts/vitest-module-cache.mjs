/**
 * Whether Vitest keeps the modules it transformed on disk for the next run
 * (`fsModuleCache`, on by default in `node_modules/.vitest-cache` since Vitest
 * 5.0.4): never, in every Vitest config in this repository. Each one imports
 * this, and `vitest-module-cache.test.mjs` holds every config to it.
 *
 * A cached module is found again by its own path and source, but its code also
 * holds the path each of its imports resolved to when it was cached
 * (`__vite_ssr_import__("/@fs/…/packages/adapter-drizzle/dist/index.mjs")`).
 * On a later run Vitest checks only that this path still exists, not that the
 * import still resolves to it. So when an import comes to resolve to another
 * file and the old one is still on disk, every module that did not change
 * keeps loading the old one, and only clearing the cache reads the new one.
 * Measured here with a test importing `@nextlyhq/adapter-drizzle`: with the
 * workspace link pointed at a copy of the package for one run and then put
 * back, as `pnpm install` does when it writes the workspace links again, the
 * next run still loaded the copy; and the same after the package's `exports`
 * pointed at another file and back. Where several checkouts share a machine,
 * the file left on disk is often another checkout's older build, and a test
 * then fails over code that is no longer there. Vitest tracks this as
 * vitest-dev/vitest#11575 and #12387.
 *
 * A rebuild alone is not the cause: a rebuilt file is read again, since its
 * source is part of its key. What goes stale is the modules that import it.
 *
 * What the cache saves, it saves only on a machine that runs the same files
 * again: CI starts every run from a fresh checkout, with no
 * `node_modules/.vitest-cache` to read. Measured here on one nextly file, a
 * warm cache ran it in about 0.4 s, against 0.6 s with the cache off.
 */
export const fsModuleCache = false;
