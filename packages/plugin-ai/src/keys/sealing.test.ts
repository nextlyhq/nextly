/**
 * Where the package gets its sealing, and the path each provider's key is
 * sealed for.
 */
import type { PluginContext } from "@nextlyhq/plugin-sdk";
import { describe, expect, it } from "vitest";

import { keyPath, sealedValuesOf, type SealedValues } from "./sealing";

describe("the package's sealing", () => {
  it("is the plugin context's own", () => {
    const sealed: SealedValues = {
      seal: () => "sealed",
      open: () => ({ readable: false, reason: "malformed" }),
    };
    const ctx = { security: { sealed } } as unknown as Pick<
      PluginContext,
      "security"
    >;
    expect(sealedValuesOf(ctx)).toBe(sealed);
  });

  it("binds each provider's key to its own row", () => {
    expect(keyPath("openai")).toEqual(["ai__keys", "openai"]);
    expect(keyPath("openai")).not.toEqual(keyPath("anthropic"));
  });
});
