/**
 * A plugin's run kinds folded into the site's registry at boot: each named in
 * its plugin's namespace, each name taken once, and each recorded as its
 * plugin's.
 *
 * What separates a correct fold from a plausible broken one: a kind named in
 * another plugin's namespace accepted, a plugin's kind replacing core's (or
 * another plugin's) under the same name rather than refusing the boot, and a
 * kind registered with no owner, which no plugin could then start.
 */
import { describe, expect, it } from "vitest";

import {
  defineRunKind,
  RunKindRegistry,
} from "../../../domains/data/runs/run-kinds";
import type { PluginDefinition } from "../../plugin-context";
import { registerPluginRunKinds } from "../collect-run-kinds";

const kind = (name: string) =>
  defineRunKind({
    kind: name,
    start: async () => ({ position: {}, stage: "s", counts: {} }),
    step: async () => ({
      position: {},
      stage: "s",
      counts: {},
      finished: { result: {} },
    }),
  });

function plugin(
  name: string,
  kinds: string[],
  extra: Partial<PluginDefinition> = {}
): PluginDefinition {
  return {
    name,
    version: "1.0.0",
    nextly: ">=0.0.0",
    contributes: { runKinds: kinds.map(kind) },
    ...extra,
  } as PluginDefinition;
}

function coreRegistry(): RunKindRegistry {
  const registry = new RunKindRegistry();
  registry.register(kind("approvals.run"));
  return registry;
}

describe("a plugin's run kinds at boot", () => {
  it("registers each kind in its plugin's namespace as that plugin's", () => {
    const registry = coreRegistry();
    registerPluginRunKinds(registry, [
      plugin("@acme/billing", ["acme-billing.export", "acme-billing.import"]),
      plugin("@acme/other", ["acme-other.sync"]),
    ]);
    expect(registry.pluginOf("acme-billing.export")).toBe("@acme/billing");
    expect(registry.kindsOf("@acme/billing").sort()).toEqual([
      "acme-billing.export",
      "acme-billing.import",
    ]);
    expect(registry.kindsOf("@acme/other")).toEqual(["acme-other.sync"]);
    // Core's own kind belongs to no plugin.
    expect(registry.pluginOf("approvals.run")).toBeUndefined();
  });

  it("refuses a kind outside its plugin's namespace, naming the plugin", () => {
    for (const name of ["export", "acme-other.export", "acme-billingexport"]) {
      expect(() =>
        registerPluginRunKinds(coreRegistry(), [
          plugin("@acme/billing", [name]),
        ])
      ).toThrow(
        /"@acme\/billing" declares the run kind .* outside its namespace/
      );
    }
  });

  it("refuses a name already taken, by core or by another plugin, rather than replacing it", () => {
    const registry = new RunKindRegistry();
    // A core kind that happens to sit in a plugin's namespace.
    registry.register(kind("approvals.run"));
    expect(() =>
      registerPluginRunKinds(registry, [plugin("approvals", ["approvals.run"])])
    ).toThrow(/already taken by Nextly/);
    expect(registry.pluginOf("approvals.run")).toBeUndefined();

    const twice = coreRegistry();
    expect(() =>
      registerPluginRunKinds(twice, [
        plugin("@acme/billing", ["acme-billing.export"]),
        plugin("@acme/billing", ["acme-billing.export"]),
      ])
    ).toThrow(/already taken by the plugin "@acme\/billing"/);
  });

  it("registers nothing of a plugin turned off", () => {
    const registry = coreRegistry();
    registerPluginRunKinds(registry, [
      plugin("@acme/billing", ["acme-billing.export"], { enabled: false }),
    ]);
    expect(registry.get("acme-billing.export")).toBeUndefined();
  });
});
