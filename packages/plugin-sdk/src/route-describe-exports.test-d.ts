/**
 * Type-level test: a plugin route's experimental `describe`, re-exported from the SDK boundary
 * with its type, is optional, so a route that leaves it out is declared as before, and holds a
 * summary and two JSON Schema objects, each optional. Checked by `tsc --noEmit` (check-types),
 * through assertions the checker evaluates.
 */
import type { PluginRoute, PluginRouteDescription } from "@nextlyhq/plugin-sdk";
import { expectTypeOf } from "vitest";

// Optional on the route: leaving it out declares a route as before.
expectTypeOf<PluginRoute["describe"]>().toEqualTypeOf<
  PluginRouteDescription | undefined
>();

// A summary and two JSON Schema objects, each optional, and nothing else.
expectTypeOf<PluginRouteDescription>().toEqualTypeOf<{
  summary?: string;
  body?: Readonly<Record<string, unknown>>;
  response?: Readonly<Record<string, unknown>>;
}>();
