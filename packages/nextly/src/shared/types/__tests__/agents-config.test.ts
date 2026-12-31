/**
 * Phone sign-in for the command line is on unless the configuration turns it
 * off, and the setting survives sanitizing, which names every field it keeps.
 */
import { describe, expect, it } from "vitest";

import { sanitizeConfig, type NextlyConfig } from "../config";

describe("the agents block", () => {
  it.each([
    ["no agents block", {}, true],
    ["an empty agents block", { agents: {} }, true],
    ["phone sign-in on", { agents: { phoneSignIn: true } }, true],
    ["phone sign-in off", { agents: { phoneSignIn: false } }, false],
  ] as const)("resolves %s to phone sign-in %s", (_case, config, expected) => {
    expect(sanitizeConfig(config as NextlyConfig).agents?.phoneSignIn).toBe(
      expected
    );
  });
});
