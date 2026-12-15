/**
 * The package's declaration, the `nextly` key of its package.json, against
 * the plugin's own definition and the entry `nextly plugins add` places it
 * from, so the two cannot be published disagreeing. The catalogue and
 * `nextly plugins search` read the declaration to say whether the plugin
 * fits a site, before any of its code runs.
 */
import { readFileSync } from "node:fs";

import { checkPluginPackageDeclaration } from "@nextlyhq/plugin-sdk";
import { describe, expect, it } from "vitest";

import * as entry from "./index";
import { formBuilder } from "./index";

const manifest = JSON.parse(
  readFileSync(new URL("../package.json", import.meta.url), "utf8")
) as { nextly?: Record<string, unknown> };

// Both bot checks given their secrets, so the definition reaches every host
// the plugin can call: a site reaches a provider's host only once it sets
// that provider's secret, and the declaration lists what the plugin may reach.
const withBotChecks = () =>
  formBuilder({
    spamProtection: {
      recaptcha: { enabled: true, secretKey: "secret", siteKey: "site" },
      turnstile: { enabled: true, secretKey: "secret", siteKey: "site" },
    },
  }).plugin;

/** The manifest with the declaration's outbound hosts taken out. */
function withoutOutbound(): unknown {
  const access = (manifest.nextly?.access ?? {}) as Record<string, unknown>;
  const { outbound: _outbound, ...rest } = access;
  return { ...manifest, nextly: { ...manifest.nextly, access: rest } };
}

describe("the package's declaration", () => {
  it("agrees with the plugin's definition, every bot check on", () => {
    // The suites run on each configured database and the plugin's queries
    // read each dialect's storage, so the declaration names all three.
    expect(
      checkPluginPackageDeclaration(manifest, withBotChecks(), {
        databases: ["postgresql", "mysql", "sqlite"],
      })
    ).toEqual([]);
  });

  it("places the entry's formBuilderPlugin, which reaches no host until a bot check is set", () => {
    // `formBuilderPlugin` is the plugin with no options, so it differs from
    // the declaration only by the bot-check hosts it does not reach yet.
    expect(
      checkPluginPackageDeclaration(
        withoutOutbound(),
        entry.formBuilderPlugin,
        {
          exports: entry,
        }
      )
    ).toEqual([]);
  });

  it("is held to the definition: a bot-check host it leaves out is named", () => {
    // The control: the declaration without its hosts, against the plugin
    // with both bot checks on, names them, so the passes above are the
    // check's verdict.
    expect(
      checkPluginPackageDeclaration(withoutOutbound(), withBotChecks())
    ).toEqual([expect.stringContaining('"challenges.cloudflare.com"')]);
  });
});
