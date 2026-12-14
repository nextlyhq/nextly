/**
 * The settings readers find the SEO settings Single under the name the host
 * gave it, whichever plugin calls them: another plugin's context knows only
 * its own Singles. And the site's production addresses they answer are
 * core's for the deploy (`ctx.site.productionAddresses`) where it names any,
 * else the settings' own.
 */
import type { PluginContext } from "@nextlyhq/plugin-sdk";
import { describe, expect, it, vi } from "vitest";

import { siteView } from "../../__tests__/site-view";

/** The slug each read asked for. */
const asked: string[] = [];

/** The settings document every read finds. */
const stored = vi.hoisted(() => ({
  document: { siteName: "Acme" } as Record<string, unknown>,
}));

vi.mock("@nextlyhq/plugin-sdk", async importOriginal => ({
  ...(await importOriginal<typeof import("@nextlyhq/plugin-sdk")>()),
  getCachedNextly: async () => ({
    findSingle: async ({ slug }: { slug: string }) => {
      asked.push(slug);
      return stored.document;
    },
  }),
}));

import {
  readSeoRules,
  readSiteIdentity,
  rememberSettingsSingle,
} from "../rules";

/**
 * A plugin context with `name`, its own Singles' registered names, and the
 * production addresses core names for the deploy.
 */
const contextOf = (
  name: string,
  singles: Record<string, string>,
  productionAddresses: readonly string[] = []
) =>
  ({
    self: { name, singles, collections: {} },
    services: { media: { findById: async () => undefined } },
    site: siteView({ productionAddresses }),
  }) as unknown as PluginContext;

describe("which Single the settings are read from", () => {
  it("is the one the host renamed, read from another plugin's context too", async () => {
    rememberSettingsSingle(
      contextOf("@nextlyhq/plugin-seo", { "seo-settings": "site-seo" })
    );
    asked.length = 0;

    await readSeoRules(contextOf("@acme/brand-card", {}));
    await readSeoRules(
      contextOf("@nextlyhq/plugin-seo", { "seo-settings": "site-seo" })
    );

    expect(asked).toEqual(["site-seo", "site-seo"]);
  });
});

describe("the site's production addresses", () => {
  const seo = (addresses: readonly string[] = []) =>
    contextOf(
      "@nextlyhq/plugin-seo",
      { "seo-settings": "site-seo" },
      addresses
    );

  it("are core's for the deploy where it names any, over the saved ones", async () => {
    stored.document = {
      siteName: "Acme",
      productionAddresses: ["https://saved.example"],
    };
    const deploy = ["https://acme.example", "https://acme.de"];

    expect((await readSeoRules(seo(deploy))).productionAddresses).toEqual(
      deploy
    );
    expect((await readSiteIdentity(seo(deploy))).origin).toBe(
      "https://acme.example"
    );
  });

  it("are the saved ones where core names none", async () => {
    stored.document = {
      siteName: "Acme",
      productionAddresses: ["https://saved.example"],
    };

    expect((await readSeoRules(seo())).productionAddresses).toEqual([
      "https://saved.example",
    ]);
    expect((await readSiteIdentity(seo())).origin).toBe(
      "https://saved.example"
    );
  });
});
