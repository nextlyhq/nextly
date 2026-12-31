/**
 * Which plugins a database records, read in one order (`recordedPlugins`): its lifecycle record
 * first, then an active owner row, then a registry row recorded for it; and which of them the
 * configuration no longer lists (`pluginsRemovedFromCode`).
 *
 * What separates the rule from a plausible broken one: a lifecycle record other than installed
 * decides the question even where owner or registry rows name the plugin, so an uninstalled or
 * already-recorded plugin is never recorded again.
 */
import { describe, expect, it } from "vitest";

import type { OwnerRecord } from "../owner-registry";
import type { PluginLifecycleRecord } from "../plugin-lifecycle-state";
import {
  departedPlugins,
  pluginsRemovedFromCode,
  recordedPlugins,
  type RecordedPluginSources,
} from "../recorded-plugins";

function owner(
  ownerId: string,
  state: OwnerRecord["state"] = "active",
  ownerKind: OwnerRecord["ownerKind"] = "plugin"
): Pick<OwnerRecord, "ownerKind" | "ownerId" | "state"> {
  return { ownerKind, ownerId, state };
}

function sources(
  over: Partial<RecordedPluginSources> & {
    states?: Record<string, PluginLifecycleRecord>;
  }
): RecordedPluginSources {
  return {
    lifecycle: new Map(Object.entries(over.states ?? {})),
    owners: over.owners ?? [],
    registrySources: over.registrySources ?? [],
  };
}

describe("recordedPlugins", () => {
  it("reads a plugin from each record, in order, naming the first that says so", () => {
    expect(
      recordedPlugins(
        sources({
          states: { "@a/installed": { state: "installed" } },
          owners: [owner("@a/installed"), owner("@a/tables")],
          registrySources: [
            "plugin:@a/installed",
            "plugin:@a/tables",
            "plugin:@a/entities",
          ],
        })
      )
    ).toEqual(
      new Map([
        ["@a/installed", "lifecycle"],
        ["@a/tables", "owner-rows"],
        ["@a/entities", "registry-rows"],
      ])
    );
  });

  it("takes any lifecycle record but installed as deciding, whatever the other records say", () => {
    const states: Record<string, PluginLifecycleRecord> = {
      "@a/uninstalled": { state: "uninstalled" },
      "@a/orphaned": { state: "orphaned" },
      "@a/stopped": { state: "uninstalling", keepData: true },
      "@a/removed": { state: "removed-from-code" },
    };
    const names = Object.keys(states);
    expect(
      recordedPlugins(
        sources({
          states,
          owners: names.map(name => owner(name)),
          registrySources: names.map(name => `plugin:${name}`),
        })
      )
    ).toEqual(new Map());
  });

  it("reads no plugin from an owner row that is not a plugin's or not active, or a registry row of the app's", () => {
    expect(
      recordedPlugins(
        sources({
          owners: [
            owner("@a/kept", "orphaned"),
            owner("posts", "active", "collection"),
            owner("app", "active", "app"),
          ],
          registrySources: ["code", "ui", "builder", null, 7, "plugin:"],
        })
      )
    ).toEqual(new Map());
  });
});

describe("pluginsRemovedFromCode", () => {
  it("names each recorded plugin the configuration no longer lists, in order", () => {
    const recorded = recordedPlugins(
      sources({
        states: { "@z/gone": { state: "installed" } },
        registrySources: ["plugin:@a/gone", "plugin:@b/kept"],
      })
    );
    expect(pluginsRemovedFromCode(recorded, new Set(["@b/kept"]))).toEqual([
      "@a/gone",
      "@z/gone",
    ]);
  });
});

describe("departedPlugins", () => {
  it("names each plugin recorded removed from code, and each recorded one no longer listed, never an uninstalled one", () => {
    const departed = departedPlugins(
      sources({
        states: {
          "@a/recorded": { state: "removed-from-code" },
          "@a/back": { state: "removed-from-code" },
          "@a/uninstalled": { state: "uninstalled" },
          "@a/orphaned": { state: "orphaned" },
        },
        owners: [owner("@a/uninstalled")],
        registrySources: [
          "plugin:@a/not-yet",
          "plugin:@a/orphaned",
          "plugin:@a/listed",
        ],
      }),
      new Set(["@a/back", "@a/listed"])
    );
    expect([...departed].sort()).toEqual(["@a/not-yet", "@a/recorded"]);
  });
});
