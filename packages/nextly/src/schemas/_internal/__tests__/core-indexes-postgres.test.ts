/**
 * The PostgreSQL builder of the core indexes builds a hash index with its
 * method, and refuses one PostgreSQL could not build (unique, or over more
 * than one column) by the same rule the DDL renderer refuses it, rather than
 * building it without its uniqueness.
 */
import { getTableConfig, pgTable, text } from "drizzle-orm/pg-core";
import { describe, expect, it } from "vitest";

import type { CoreIndex } from "../core-indexes";
import { pgIndexes } from "../core-indexes-postgres";

const columns = { image: text("image"), email: text("email") };

/** A table whose indexes `pgIndexes` builds from `declared`, built in full. */
const tableWith = (
  name: string,
  declared: readonly CoreIndex<keyof typeof columns>[]
) => getTableConfig(pgTable(name, columns, t => pgIndexes(declared, t)));

/** The path of the refusal `build` throws, or "built". */
function refusal(build: () => unknown): string | undefined {
  try {
    build();
  } catch (error) {
    return (error as { publicData?: { errors?: { path?: string }[] } })
      .publicData?.errors?.[0]?.path;
  }
  return "built";
}

describe("the PostgreSQL core index builder", () => {
  it("builds a hash index with its method, and a plain one as a B-tree", () => {
    const table = pgTable("hash_core", columns, t =>
      pgIndexes(
        [
          { name: "hash_core_image_idx", columns: ["image"], method: "hash" },
          { name: "hash_core_email_idx", columns: ["email"] },
        ],
        t
      )
    );
    const methods = getTableConfig(table).indexes.map(i => [
      i.config.name,
      i.config.method,
    ]);
    expect(methods).toEqual([
      ["hash_core_image_idx", "hash"],
      ["hash_core_email_idx", "btree"],
    ]);
  });

  it("refuses a unique hash index rather than build it without its uniqueness", () => {
    expect(
      refusal(() =>
        tableWith("hash_core_unique", [
          {
            name: "hash_core_image_uidx",
            columns: ["image"],
            unique: true,
            method: "hash",
          },
        ])
      )
    ).toBe("indexes.hash_core_image_uidx.method");
  });

  it("refuses a hash index over more than one column", () => {
    expect(
      refusal(() =>
        tableWith("hash_core_pair", [
          {
            name: "hash_core_pair_idx",
            columns: ["image", "email"],
            method: "hash",
          },
        ])
      )
    ).toBe("indexes.hash_core_pair_idx.method");
  });
});
