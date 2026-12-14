/**
 * Where the package gets its sealing: core's, from the plugin's context, or
 * a stand-in that refuses to seal on a Nextly whose context has none.
 */
import { NextlyError, type PluginContext } from "@nextlyhq/plugin-sdk";
import { describe, expect, it } from "vitest";

import { keyPath, sealedValuesOf, type SealedValues } from "./sealing";

/** A plugin context's `security`, with or without core's sealing. */
function contextWith(sealed?: SealedValues): Pick<PluginContext, "security"> {
  const security = {
    ...(sealed === undefined ? {} : { sealed }),
  } as unknown as PluginContext["security"];
  return { security };
}

describe("the package's sealing", () => {
  it("is the context's own when it has one", () => {
    const sealed: SealedValues = {
      seal: () => "sealed",
      open: () => ({ readable: false, reason: "malformed" }),
    };
    expect(sealedValuesOf(contextWith(sealed))).toBe(sealed);
  });

  it("refuses to seal, and opens nothing, on a context without one", () => {
    const sealing = sealedValuesOf(contextWith());
    const refused = (() => {
      try {
        sealing.seal("sk-anything-1234", keyPath("openai"));
      } catch (error) {
        return error;
      }
      return undefined;
    })();
    expect(NextlyError.is(refused) ? refused.logContext : undefined).toEqual({
      reason: "ai-sealing-unavailable",
    });
    expect(sealing.open("v2:anything", keyPath("openai"))).toEqual({
      readable: false,
      reason: "unknown-key",
    });
  });

  it("binds each provider's key to its own row", () => {
    expect(keyPath("openai")).toEqual(["ai__keys", "openai"]);
    expect(keyPath("openai")).not.toEqual(keyPath("anthropic"));
  });
});
