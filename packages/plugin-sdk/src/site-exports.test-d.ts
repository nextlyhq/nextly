/**
 * The site view a plugin reads, as the SDK types it.
 *
 * What these pin: the environment is exactly the three environments, the
 * reading is the environment and the held flag and nothing a plugin can change
 * (both read-only), the production addresses are a read-only list of strings
 * the view holds beside the read, and the view offers nothing that sets. Each
 * is an assertion the checker evaluates, so an environment widened to a
 * string, a writable field or list, or a setter added to the view fails here.
 */
import { expectTypeOf } from "vitest";

import type {
  PluginContext,
  PluginSiteReading,
  PluginSiteView,
  SiteEnvironment,
} from "@nextlyhq/plugin-sdk";

// The whole surface in one comparison: the context's `site` is the SDK's
// named view, the view offers `read` and its production addresses and
// nothing that sets, the reading is the environment and the held flag, both
// read-only, and the environment is exactly the three environments. Any of
// those changing makes the two types differ.
expectTypeOf<{
  site: PluginContext["site"];
  view: PluginSiteView;
  reading: PluginSiteReading;
  environment: SiteEnvironment;
}>().toEqualTypeOf<{
  site: {
    read(): Promise<PluginSiteReading>;
    readonly productionAddresses: readonly string[];
  };
  view: {
    read(): Promise<PluginSiteReading>;
    readonly productionAddresses: readonly string[];
  };
  reading: {
    readonly environment: "local" | "staging" | "production";
    readonly held: boolean;
  };
  environment: "local" | "staging" | "production";
}>();
