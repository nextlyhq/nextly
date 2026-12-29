/**
 * A page's window for a test of a page script, opened after the plugin's own
 * modules are loaded.
 *
 * The scripts are written by the server: `condition-script.ts` carries
 * nextly's own functions into the module, and nextly's root entry refuses to
 * load where there is a `window`, since it is server code. A page never loads
 * it; it is sent the text. So a test of the scripts loads them in Node, as the
 * server does, and only then opens the window the text runs in. A
 * `@vitest-environment jsdom` line opens it before the first import instead.
 *
 * Import this file for its effect. nextly is imported here first, so the order
 * of a test's own imports doesn't matter.
 *
 * @module form-provider/page-window.test-setup
 */
import "nextly";
import { afterAll } from "vitest";
import { builtinEnvironments } from "vitest/runtime";

const opened = await builtinEnvironments.jsdom.setup(globalThis, {});
afterAll(() => opened.teardown(globalThis));
