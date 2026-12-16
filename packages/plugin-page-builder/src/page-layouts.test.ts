/**
 * The route's provider reads the site's default header and footer through the
 * one shared reader of the settings Single, and names that Single so a change
 * of default revalidates the pages that depend on it. The header & footer
 * sets were dropped, so it names no default set.
 */
import { describe, expect, it, vi } from "vitest";

/**
 * The SDK's accessor, standing in for the booted instance a route reads
 * through when it names none. Plugin code reaches the Direct API through the
 * SDK, so this is the one place the default may come from.
 */
const sdkInstance = vi.hoisted(() => ({
  findSingle: vi.fn(async () => ({ defaultHeader: "from-sdk" })),
}));
vi.mock("@nextlyhq/plugin-sdk", async importActual => ({
  ...(await importActual<typeof import("@nextlyhq/plugin-sdk")>()),
  getCachedNextly: vi.fn(async () => sdkInstance),
}));

import { PAGE_BUILDER_SETTINGS_SLUG } from "./default-layout/settings-single";
import { pageBuilderLayouts } from "./page-layouts";

/** A settings Single holding `doc`, recording what it was asked. */
function settingsReading(doc: Record<string, unknown> | null) {
  const asked: Record<string, unknown>[] = [];
  return {
    asked,
    nextly: {
      findSingle: async (args: Record<string, unknown>) => {
        asked.push(args);
        return doc;
      },
    } as never,
  };
}

describe("pageBuilderLayouts", () => {
  it("reads each part's default the Single names, as the system", async () => {
    const site = settingsReading({
      defaultHeader: "header-1",
      noDefaultFooter: true,
    });
    const provider = pageBuilderLayouts({ nextly: site.nextly });

    expect(await provider.readPartDefaults()).toEqual({
      defaultHeader: "header-1",
      noDefaultHeader: false,
      defaultFooter: null,
      noDefaultFooter: true,
    });
    // Matched rather than equal: the arguments are `readLayoutSettings`'s to
    // choose, and what this provider owes is one system read of its Single.
    expect(site.asked).toHaveLength(1);
    expect(site.asked[0]).toMatchObject({
      slug: PAGE_BUILDER_SETTINGS_SLUG,
      overrideAccess: true,
    });
    // Both identity channels stated and empty: an omitted one is filled from
    // the instance's defaults, and the answer is cached for every visitor.
    const asked = site.asked[0] ?? {};
    expect("user" in asked && asked.user === undefined).toBe(true);
    expect("req" in asked && asked.req === undefined).toBe(true);
  });

  it("names no default set, reading nothing for it", async () => {
    const site = settingsReading({ defaultLayout: "a-set-left-behind" });
    const provider = pageBuilderLayouts({ nextly: site.nextly });
    expect(await provider.readDefault()).toBeNull();
    expect(site.asked).toEqual([]);
  });

  it("reads through the SDK's instance when the route names none", async () => {
    expect((await pageBuilderLayouts().readPartDefaults()).defaultHeader).toBe(
      "from-sdk"
    );
    expect(sdkInstance.findSingle).toHaveBeenCalledWith(
      expect.objectContaining({ slug: PAGE_BUILDER_SETTINGS_SLUG })
    );
  });

  it("follows a renamed Single into both the read and the tags", async () => {
    const site = settingsReading({ defaultHeader: "header-1" });
    const provider = pageBuilderLayouts({
      nextly: site.nextly,
      settingsSingle: "site-settings",
    });

    await provider.readPartDefaults();
    expect(site.asked[0]?.slug).toBe("site-settings");
    expect(provider.singles).toEqual(["site-settings"]);
  });
});
