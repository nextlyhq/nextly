/**
 * The `site` view core hands a plugin (`ctx.site`), for a unit test's own
 * context: a site in an environment, held or not, whose deploy names its
 * production addresses. A production site that isn't held and names none,
 * unless the test says otherwise, as a site behaved before core held the
 * environment.
 */
import type { PluginContext, SiteEnvironment } from "@nextlyhq/plugin-sdk";

/** What the site is, as a test states it. */
export interface SiteViewOptions {
  environment?: SiteEnvironment;
  held?: boolean;
  productionAddresses?: readonly string[];
  ownHosts?: readonly string[];
}

/** The read-only site view of a site `options` describe. */
export function siteView(options: SiteViewOptions = {}): PluginContext["site"] {
  const reading = Object.freeze({
    environment: options.environment ?? "production",
    held: options.held ?? false,
  });
  return Object.freeze({
    read: async () => reading,
    // Nothing is declared or held through a test's own context: these
    // answer as a site that sends now.
    bulkSends: Object.freeze({
      handle: () => undefined,
      declare: async () => ({ held: false as const }),
    }),
    declareHeld: () => undefined,
    productionAddresses: Object.freeze([
      ...(options.productionAddresses ?? []),
    ]),
    // The hostnames the site is served from; none unless the test names them.
    ownHosts: Object.freeze([...(options.ownHosts ?? [])]),
  });
}
