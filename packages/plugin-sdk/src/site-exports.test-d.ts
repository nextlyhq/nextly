/**
 * The site view a plugin reads, as the SDK types it.
 *
 * What these pin: the role is exactly the four roles, the reading is the role
 * and the held flag and nothing a plugin can change (both read-only), and
 * the view offers a read and nothing that sets. Each is an assertion the
 * checker evaluates, so a role widened to a string, a writable field, or a
 * setter added to the view fails here.
 */
import { expectTypeOf } from "vitest";

import type {
  PluginContext,
  PluginSiteReading,
  PluginSiteView,
  SiteRole,
} from "@nextlyhq/plugin-sdk";

// The whole surface in one comparison: the context's `site` is the SDK's
// named view, the view offers `read` and nothing that sets, the reading is
// the role and the held flag, both read-only, and the role is exactly the
// four roles. Any of those changing makes the two types differ.
expectTypeOf<{
  site: PluginContext["site"];
  view: PluginSiteView;
  reading: PluginSiteReading;
  role: SiteRole;
}>().toEqualTypeOf<{
  site: { read(): Promise<PluginSiteReading> };
  view: { read(): Promise<PluginSiteReading> };
  reading: {
    readonly role: "local" | "preview" | "staging" | "production";
    readonly held: boolean;
  };
  role: "local" | "preview" | "staging" | "production";
}>();
