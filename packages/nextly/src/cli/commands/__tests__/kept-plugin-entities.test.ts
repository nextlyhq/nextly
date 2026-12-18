/**
 * What `db:sync` says of the entities a plugin contributed that the configuration no longer holds:
 * each named with its plugin, and, for each of their plugins, the one way to remove its data today,
 * a choice of its own: add the plugin back to the config, then `nextly plugins uninstall <name>`.
 * Never a migration and never `nextly prune`: taking a plugin out of the config drops nothing, and
 * no other command removes its data as a side effect.
 */
import { describe, expect, it } from "vitest";

import {
  reportKeptPluginEntities,
  reportPruneKeptCollections,
} from "../kept-plugin-entities";

function said(
  kind: Parameters<typeof reportKeptPluginEntities>[0],
  rows: Parameters<typeof reportKeptPluginEntities>[1],
  declared: string[] = []
): string[] {
  const lines: string[] = [];
  const say = (line: string) => {
    lines.push(line);
  };
  reportKeptPluginEntities(
    kind,
    rows,
    declared.map(slug => ({ slug })),
    { logger: { newline: () => {}, info: say, item: say } }
  );
  return lines;
}

const ROWS = [
  { slug: "shop", source: "plugin:@acme/shop" },
  { slug: "orders", source: "plugin:@acme/shop" },
  { slug: "kept", source: "plugin:@acme/kept" },
  { slug: "forms", source: "plugin:@acme/forms" },
  { slug: "app", source: "code" },
  { slug: "built", source: "ui" },
  { slug: "unknown" },
];

const KINDS = ["collection", "single", "component"] as const;

describe("the entities a departed plugin leaves", () => {
  it("are named with their plugin, then each plugin's uninstall that removes its data, once each", () => {
    expect(said("single", ROWS, ["kept"])).toEqual([
      "3 single(s) kept, contributed by a plugin and no longer in your config:",
      "shop (@acme/shop)",
      "orders (@acme/shop)",
      "forms (@acme/forms)",
      "--remove-orphaned leaves them as they are, and no other command removes them. To remove a plugin's data, add the plugin back to your config, then run:",
      '"nextly plugins uninstall @acme/forms"',
      '"nextly plugins uninstall @acme/shop"',
    ]);
  });

  it("say nothing where none is left", () => {
    expect(said("single", ROWS, ["shop", "orders", "kept", "forms"])).toEqual(
      []
    );
  });

  it("never name a migration or nextly prune, for any kind", () => {
    for (const kind of KINDS) {
      const lines = said(kind, ROWS, ["kept"]).join(" ");
      expect(lines, kind).toContain("nextly plugins uninstall");
      expect(lines, kind).not.toContain("plugins remove");
      expect(lines, kind).not.toContain("migrate:create");
      expect(lines, kind).not.toContain("prune");
    }
  });
});

/** What `nextly prune` says of `kept`, with the configuration declaring `declared`. */
function pruneSaid(
  kept: Parameters<typeof reportPruneKeptCollections>[0],
  declared: string[] = []
): string[] {
  const lines: string[] = [];
  const say = (line: string) => {
    lines.push(line);
  };
  reportPruneKeptCollections(
    kept,
    declared.map(slug => ({ slug })),
    { newline: () => {}, info: say, item: say }
  );
  return lines;
}

describe("the collections nextly prune keeps for a plugin no longer in the config", () => {
  it("names one whose plugin is already uninstalled as staying until its data is dropped, with no uninstall to run", () => {
    const lines = pruneSaid([
      { slug: "events", plugin: "@acme/events", uninstalled: true },
    ]);

    expect(lines).toEqual([
      "1 collection(s) kept, contributed by a plugin already uninstalled and no longer in your config:",
      "events (@acme/events)",
      "A full plugin uninstall leaves them in place, since the app's migrations made them, and the migration history still carries them. Removing a departed plugin's data is a step of its own, which `nextly plugins remove --data` will take once it ships; until then they stay.",
    ]);
    expect(lines.join(" ")).not.toContain("nextly plugins uninstall");
    expect(lines.join(" ")).not.toContain("add the plugin back");
  });

  it("names the add-back-then-uninstall way for one whose plugin is not uninstalled, and that alone", () => {
    const lines = pruneSaid(
      [
        { slug: "forms", plugin: "@acme/forms", uninstalled: false },
        { slug: "events", plugin: "@acme/events", uninstalled: true },
        { slug: "declared", plugin: "@acme/gone", uninstalled: true },
      ],
      ["declared"]
    );

    expect(lines.slice(0, 4)).toEqual([
      "1 collection(s) kept, contributed by a plugin and no longer in your config:",
      "forms (@acme/forms)",
      "nextly prune leaves them as they are, and no other command removes them. To remove a plugin's data, add the plugin back to your config, then run:",
      '"nextly plugins uninstall @acme/forms"',
    ]);
    // The uninstalled plugin is named once, in its own lines, and never with an uninstall to run.
    expect(lines.slice(4)).toEqual([
      "1 collection(s) kept, contributed by a plugin already uninstalled and no longer in your config:",
      "events (@acme/events)",
      expect.stringContaining("`nextly plugins remove --data`"),
    ]);
    expect(lines.join(" ")).not.toContain(
      "nextly plugins uninstall @acme/events"
    );
  });

  it("say nothing where none is kept", () => {
    expect(pruneSaid([])).toEqual([]);
  });
});
