/**
 * Where the package gets its sealing, and the path each provider's key is
 * sealed for.
 */
import type { PluginContext } from "@nextlyhq/plugin-sdk";
import { describe, expect, it } from "vitest";

import { resolveOptions } from "../options";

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

  it("binds a key to its provider's row, kind and address", () => {
    const { providers } = resolveOptions({
      providers: [
        { kind: "openai" },
        {
          kind: "openai-compatible",
          id: "box",
          baseURL: "https://a.example.com/v1",
        },
        {
          kind: "openai-compatible",
          id: "other",
          baseURL: "https://b.example.com/v1",
        },
        { kind: "azure", id: "az", resourceName: "acme" },
      ],
    });
    const [openai, box, other, azure] = providers;
    expect(keyPath(openai)).toEqual([
      "ai__keys",
      "openai",
      "openai",
      "https://api.openai.com/v1",
    ]);
    expect(keyPath(box)).toEqual([
      "ai__keys",
      "box",
      "openai-compatible",
      "https://a.example.com/v1",
    ]);
    expect(keyPath(azure)).toEqual([
      "ai__keys",
      "az",
      "azure",
      "https://acme.openai.azure.com/openai",
    ]);
    // The same id pointed at another endpoint is another path.
    expect(keyPath({ ...other, id: "box" })).not.toEqual(keyPath(box));
  });
});
