/**
 * Runs in every test file's context before the file itself.
 *
 * Next.js's server modules read `globalThis.AsyncLocalStorage` as they load:
 * the work-unit store a render is recorded in is created from it, and loading
 * it where the global is unset throws "AsyncLocalStorage accessed in runtime
 * where it is not available". Next.js sets the global first thing at server
 * boot (its node environment baseline); Node.js itself never does. Suites here
 * that drive the `/next` entry's routes load those modules, so the test process
 * starts with the global set exactly as a Next.js server has it.
 *
 * Set here rather than by importing Next.js's baseline module: that module is
 * an internal file of the `next` package, not an entry it exports, and it also
 * installs a WebSocket global nothing here uses. Only when unset, as Next.js
 * does, so a runtime that provides one keeps it.
 */
import { AsyncLocalStorage } from "node:async_hooks";

const host = globalThis as { AsyncLocalStorage?: unknown };
if (typeof host.AsyncLocalStorage !== "function") {
  host.AsyncLocalStorage = AsyncLocalStorage;
}
