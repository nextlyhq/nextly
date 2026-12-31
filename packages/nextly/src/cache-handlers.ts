/**
 * `nextly/cache-handlers`: the `use cache` handler for `next.config`'s
 * `cacheHandlers.default`. Its entries expire for writes made on any instance,
 * or outside any request.
 *
 * ```ts
 * cacheHandlers: { default: require.resolve("nextly/cache-handlers") },
 * ```
 *
 * It serves `"use cache: remote"` too when neither the app
 * (`cacheHandlers.remote`) nor the host supplies a handler for it, as on a
 * plain `next start`, where Next.js's own would keep nothing with
 * `cacheMaxMemorySize: 0`.
 *
 * @module cache-handlers
 */
export { default } from "./runtime/cache/use-cache-handler";
