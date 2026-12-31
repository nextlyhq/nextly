/**
 * Reading the file whose code defined a plugin never throws and never leaves
 * the stack machinery changed: with `Error.prepareStackTrace` set by someone
 * else it still reads the call site and puts theirs back, with stack traces
 * turned off it reads none, and a definition carries the file through a spread
 * copy but cannot be given one by setting a property.
 *
 * What separates a correct reader from a plausible broken one: one that
 * leaves its own `prepareStackTrace` installed (every later stack in the
 * process formats as empty), one that throws where traces are off (every
 * `definePlugin` call fails), and one keyed by a property any code can set.
 */
import { sep } from "node:path";
import { fileURLToPath } from "node:url";

import { afterEach, describe, expect, it, vi } from "vitest";

import { definePlugin } from "./define-plugin";
import { callerFileOf, definedIn, withDefinedIn } from "./defined-in";

/** This file as Vite names it in a stack: with `/` on Windows too. */
const THIS_FILE = fileURLToPath(import.meta.url)
  .split(sep)
  .join("/");

const originalPrepare = Error.prepareStackTrace;
const originalLimit = Error.stackTraceLimit;

afterEach(() => {
  Error.prepareStackTrace = originalPrepare;
  Error.stackTraceLimit = originalLimit;
});

/** Calls `callerFileOf` for itself, so the call site read is this file. */
function readFromHere(): string | undefined {
  return callerFileOf(readFromHere);
}

/** A caller of `readFromHere`, whose frame is the one read. */
function callsRead(): string | undefined {
  return readFromHere();
}

describe("the file that defined a plugin", () => {
  it("is this test file for a plugin defined here", () => {
    const plugin = definePlugin({
      name: "acme-defined-here",
      version: "1.0.0",
      nextly: ">=0.0.0",
    });
    expect(definedIn(plugin)).toBe(THIS_FILE);
  });

  it("is read past someone else's prepareStackTrace, which is put back", () => {
    const theirs = () => "their stack";
    Error.prepareStackTrace = theirs;
    expect(callsRead()).toBe(THIS_FILE);
    expect(Error.prepareStackTrace).toBe(theirs);
    expect(new Error("after").stack).toBe("their stack");
  });

  it("is not read, and nothing throws, where stack traces are off", () => {
    Error.stackTraceLimit = 0;
    expect(callsRead()).toBeUndefined();
    const plugin = definePlugin({
      name: "acme-no-trace",
      version: "1.0.0",
      nextly: ">=0.0.0",
    });
    // Marked as defined through definePlugin, with no file to hold it to.
    expect(definedIn(plugin)).toBeNull();
  });

  it("goes with a spread copy, and cannot be set by a property of the same name", () => {
    const plugin = definePlugin({
      name: "acme-copied",
      version: "1.0.0",
      nextly: ">=0.0.0",
    });
    expect(definedIn({ ...plugin })).toBe(definedIn(plugin));
    const forged = {
      name: "acme-forged",
      [Symbol("nextly.plugin.definedIn")]: "/somewhere/else.js",
    };
    expect(definedIn(forged)).toBeUndefined();
  });

  it("is read by another copy of this module, as when a bundler loads core in two server module graphs", async () => {
    // Next.js and Turbopack can evaluate core once per server module graph:
    // the config's `definePlugin` may mark a definition in one copy while
    // the email check reads it in another.
    vi.resetModules();
    const other = await import("./defined-in");
    const marked = other.withDefinedIn(
      { name: "acme-other-copy" },
      "/app/node_modules/@nextlyhq/plugin-x/dist/index.js"
    );
    expect(definedIn(marked)).toBe(
      "/app/node_modules/@nextlyhq/plugin-x/dist/index.js"
    );
    expect(
      other.definedIn(withDefinedIn({ name: "acme-this-copy" }, undefined))
    ).toBeNull();
  });
});
