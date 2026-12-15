/**
 * What `db:sync` says of the entities a plugin contributed that the configuration no longer holds:
 * each named with its plugin, and, for each of their plugins, the one way to remove its data, a
 * choice of its own (`nextly plugins remove <name> --data export-drop` or `--data drop`). Never a
 * migration and never `nextly prune`: taking a plugin out of the config drops nothing, and no
 * other command removes its data as a side effect.
 */
import { describe, expect, it } from "vitest";

import { reportKeptPluginEntities } from "../kept-plugin-entities";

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
  it("are named with their plugin, then each plugin's commands that remove its data, once each", () => {
    expect(said("single", ROWS, ["kept"])).toEqual([
      "3 single(s) kept, contributed by a plugin and no longer in your config:",
      "shop (@acme/shop)",
      "orders (@acme/shop)",
      "forms (@acme/forms)",
      "--remove-orphaned leaves them as they are, and no other command removes them. To remove a plugin's data, export it first, or drop it:",
      '"nextly plugins remove @acme/forms --data export-drop", or "nextly plugins remove @acme/forms --data drop"',
      '"nextly plugins remove @acme/shop --data export-drop", or "nextly plugins remove @acme/shop --data drop"',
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
      expect(lines, kind).toContain("--data export-drop");
      expect(lines, kind).not.toContain("migrate:create");
      expect(lines, kind).not.toContain("prune");
    }
  });
});
