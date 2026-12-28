/**
 * The schema preview shows a departed plugin's index going with a dropped column only once a
 * configuration is published: before, which plugins are gone is not known, and the apply refuses.
 */
import { afterEach, describe, expect, it, vi } from "vitest";

import { setActiveConfiguredPlugins } from "../../extension/active-schema";
import type { NextlySchemaSnapshot } from "../diff/types";
import { previewDesiredSchema } from "../preview";

const TABLE = "dc_places";
const INDEX = "p_code_idx";

vi.mock("../../ownership/kept-elements", async importOriginal => {
  const real =
    await importOriginal<typeof import("../../ownership/kept-elements")>();
  return {
    ...real,
    // The owner record, as the database holds it: the index is a plugin's.
    pushElementOwners: (input: { configuredPlugins: ReadonlySet<string> }) =>
      Promise.resolve({
        rows: [
          {
            tableName: "dc_places",
            elementKind: "index",
            elementName: "p_code_idx",
            ownerKind: "plugin",
            ownerId: "@t/indexer",
            migratedBy: "app",
            state: "active",
          },
        ],
        declaring: real.configuredOwners(input.configuredPlugins),
        write: () => Promise.resolve(),
      }),
  };
});

const column = (name: string) => ({ name, type: "text", nullable: true });
const live: NextlySchemaSnapshot = {
  tables: [
    {
      name: TABLE,
      columns: [column("id"), column("title"), column("code")],
      indexes: [{ name: INDEX, columns: ["code"], unique: false }],
    },
  ],
};

/** The indexes the preview shows as dropped. */
async function dropped(): Promise<string[]> {
  const result = await previewDesiredSchema(
    {
      desired: {
        collections: {
          places: {
            slug: "places",
            tableName: TABLE,
            fields: [{ name: "title", type: "text" }] as never,
          },
        },
        singles: {},
        components: {},
      },
      // Asked for what the plan does not show, such as a unique held inline: none here.
      db: { all: () => [] },
      dialect: "sqlite",
    },
    {
      renameDetector: { detect: vi.fn().mockReturnValue([]) },
      classifier: {
        classify: vi.fn().mockResolvedValue({ level: "safe", events: [] }),
      },
      introspect: vi.fn().mockResolvedValue(live),
    }
  );
  // The premise: the column goes either way.
  expect(result.operations).toContainEqual(
    expect.objectContaining({ type: "drop_column", tableName: TABLE })
  );
  return result.operations.flatMap(op =>
    op.type === "drop_index" ? [op.index.name] : []
  );
}

afterEach(() => {
  setActiveConfiguredPlugins(undefined);
});

describe("previewDesiredSchema: an index of a plugin on a column the change drops", () => {
  it("goes with the column where the published configuration no longer lists the plugin", async () => {
    setActiveConfiguredPlugins(new Set());
    expect(await dropped()).toEqual([INDEX]);
  });

  it("is not shown as going where the plugin is still listed, or no configuration is published", async () => {
    setActiveConfiguredPlugins(new Set(["@t/indexer"]));
    expect(await dropped()).toEqual([]);
    setActiveConfiguredPlugins(undefined);
    expect(await dropped()).toEqual([]);
  });
});
