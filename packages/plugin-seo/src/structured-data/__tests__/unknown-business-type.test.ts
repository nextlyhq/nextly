/**
 * A fixed kind of business schema.org does not name.
 *
 * A kind of business the plugin's options give as a fixed value
 * (`businessType: { value: "AutoDealer" }`) writes every place of the type
 * as that LocalBusiness subtype. A value schema.org does not name is
 * ignored, and the business is described as a plain LocalBusiness, so a
 * misspelling would never show. The plugin's start says so, once per value,
 * naming where it is given; a kind read from a page's own field is the
 * page's, and its start cannot judge it.
 */
import type { PluginContext } from "@nextlyhq/plugin-sdk";
import { describe, expect, it, vi } from "vitest";

import { seoPlugin } from "../../plugin";
import type { StructuredDataOptions } from "../rules";

/**
 * A context the plugin's start runs against: every service it reaches is a
 * stand-in that does nothing, and the logger is watched.
 */
function startContext(): {
  ctx: PluginContext;
  warn: ReturnType<typeof vi.fn>;
} {
  const warn = vi.fn();
  // Callable, readable at any depth, empty when listed and blank as text;
  // never a promise, so nothing awaits it.
  const inert: object = new Proxy(() => inert, {
    get: (_target, key) => {
      if (key === "then") return undefined;
      if (key === Symbol.toPrimitive) return () => "";
      if (key === Symbol.iterator) return [][Symbol.iterator].bind([]);
      return inert;
    },
    apply: () => inert,
  });
  const ctx = new Proxy(
    { logger: { warn, error: vi.fn(), info: vi.fn(), debug: vi.fn() } },
    {
      get: (target, key) =>
        key in target ? target[key as keyof typeof target] : inert,
    }
  ) as unknown as PluginContext;
  return { ctx, warn };
}

/** The warnings the start gave about a kind of business. */
async function kindWarnings(
  structuredData: StructuredDataOptions
): Promise<string[]> {
  const { ctx, warn } = startContext();
  await seoPlugin({ collections: ["locations"], structuredData }).init?.(ctx);
  return warn.mock.calls
    .map(([message]) => String(message))
    .filter(message => message.includes("businessType"));
}

describe("a fixed kind of business at the plugin's start", () => {
  it("warns of a kind schema.org does not name, saying where it is given", async () => {
    const warnings = await kindWarnings({
      types: {
        locations: {
          type: "localBusiness",
          details: { localBusiness: { businessType: { value: "AutoDeal" } } },
        },
      },
    });

    expect(warnings).toHaveLength(1);
    expect(warnings[0]).toContain(
      "structuredData.types.locations.details.localBusiness.businessType"
    );
    expect(warnings[0]).toContain('"AutoDeal"');
  });

  it("says nothing of a kind schema.org names, in any case or as its address", async () => {
    expect(
      await kindWarnings({
        types: {
          locations: {
            details: {
              localBusiness: { businessType: { value: "autodealer" } },
            },
          },
          stores: {
            details: {
              localBusiness: {
                businessType: { value: "https://schema.org/Store" },
              },
            },
          },
        },
      })
    ).toEqual([]);
  });

  it("says nothing of a kind read from a page's own field", async () => {
    expect(
      await kindWarnings({
        types: {
          locations: { details: { localBusiness: { businessType: "kind" } } },
        },
      })
    ).toEqual([]);
  });
});
