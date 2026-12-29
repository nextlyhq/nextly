/**
 * The words and the error of a plugin's failed start, on their own: which
 * plugin errors count as coded, what the message reads, and what of the
 * plugin's error the wrapper keeps. The boot paths that throw them are tested
 * in `di/__tests__` (`plugin-start-error.integration.test.ts` for `init`,
 * `boot-plugin-consent.test.ts` for a setup transformer).
 */
import { describe, expect, it } from "vitest";

import { NextlyError } from "../../errors/nextly-error";

import {
  codedPluginStartError,
  pluginStartMessage,
} from "./plugin-start-error";

describe("the message of a plugin's failed start", () => {
  it("reads a plain error's message, for each stage", () => {
    expect(
      pluginStartMessage("@acme/p", "initialization", new Error("no"))
    ).toBe('Plugin "@acme/p" initialization failed: no');
    expect(
      pluginStartMessage("@acme/p", "setup transformer", new Error("no"))
    ).toBe('Plugin "@acme/p" setup transformer failed: no');
  });

  it("reads a NextlyError's log message, never its generic public one", () => {
    const thrown = new NextlyError({
      code: "X",
      publicMessage: "An unexpected error occurred.",
      logMessage: "what to change",
    });
    expect(pluginStartMessage("@acme/p", "initialization", thrown)).toBe(
      'Plugin "@acme/p" initialization failed: what to change'
    );
  });

  it("reads a thrown value that is not an error as text", () => {
    expect(pluginStartMessage("@acme/p", "initialization", "boom")).toBe(
      'Plugin "@acme/p" initialization failed: boom'
    );
  });
});

describe("the error of a plugin's failed start", () => {
  it("is none for a plain error, or a value that is not an error, which the boot throws as it always has", () => {
    expect(
      codedPluginStartError("@acme/p", "initialization", new Error("no"))
    ).toBeUndefined();
    expect(
      codedPluginStartError("@acme/p", "initialization", { code: "X" })
    ).toBeUndefined();
    // A code that is not a string is no code.
    const numbered = Object.assign(new Error("no"), { code: 42 });
    expect(
      codedPluginStartError("@acme/p", "initialization", numbered)
    ).toBeUndefined();
  });

  it("keeps a log context only when it is an object", () => {
    const listed = Object.assign(new Error("no"), {
      code: "X",
      logContext: ["a"],
    });
    expect(
      codedPluginStartError("@acme/p", "initialization", listed)?.logContext
    ).toEqual({
      reason: "plugin-init-failed",
      plugin: "@acme/p",
      pluginCode: "X",
    });
  });
});
