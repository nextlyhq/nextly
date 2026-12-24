/**
 * What a development push keeps of a removed plugin's elements on other
 * owners' tables, what it records, and what it refuses to change.
 */
import { describe, expect, it } from "vitest";

import type {
  NextlySchemaSnapshot,
  Operation,
  TableSpec,
} from "../../pipeline/diff/types";
import {
  assertNoContributedOwnerChange,
  configuredOwners,
  contributedElements,
  keptElements,
  keptThroughRenames,
  ownerRowsToRecord,
  refuseChangesToKeptElements,
  refuseRebuildsLosingKeptElements,
  withGoingIndexDrops,
  withKeptElements,
  type KeptElement,
} from "../kept-elements";
import type { OwnerRecord } from "../owner-registry";

const POSTS = "dc_posts";

/** An element row for `ownerId`, carried by `migratedBy`. */
function row(
  ownerId: string,
  elementKind: NonNullable<OwnerRecord["elementKind"]>,
  elementName: string,
  tableName = POSTS,
  ownerKind: OwnerRecord["ownerKind"] = "plugin"
): OwnerRecord {
  return {
    tableName,
    elementKind,
    elementName,
    ownerKind,
    ownerId,
    migratedBy: ownerKind === "plugin" ? `plugin:${ownerId}` : ownerKind,
    ownerVersion: null,
    schemaVersion: null,
    state: "active",
  };
}

const headline = { name: "headline", type: "text", nullable: false };
const stamp = { name: "stamp", type: "text", nullable: true };
const stampIndex = {
  name: "idx_dc_posts_stamp",
  columns: ["stamp"],
  unique: false,
};
const ownIndex = {
  name: "idx_dc_posts_headline",
  columns: ["headline"],
  unique: false,
};

/** The posts table as the database has it: the removed plugin's column and index on it. */
const liveTable: TableSpec = {
  name: POSTS,
  columns: [headline, stamp],
  indexes: [ownIndex, stampIndex],
};
const live: NextlySchemaSnapshot = { tables: [liveTable] };

/** The posts table as the configuration describes it, without the plugin. */
const desired: NextlySchemaSnapshot = {
  tables: [{ name: POSTS, columns: [headline], indexes: [ownIndex] }],
};

describe("contributedElements", () => {
  it("reads both records: element owners and an entity table's hidden columns, enum checks and indexes", () => {
    const schema = {
      owners: new Map(),
      elementOwners: new Map([
        [
          "kh__items",
          [
            {
              elementKind: "fk" as const,
              elementName: "fk_kh__items_mark_id",
              owner: { kind: "plugin" as const, id: "ka" },
            },
          ],
        ],
      ]),
      entityColumns: new Map([
        [
          POSTS,
          [
            {
              key: "tone",
              name: "tone",
              kind: "enum" as const,
              nullable: true,
              enumValues: ["a", "b"],
              hidden: true,
              contributedBy: { kind: "plugin" as const, id: "seo" },
            },
          ],
        ],
      ]),
      entityIndexes: new Map([
        [
          POSTS,
          [
            {
              columns: ["tone"],
              unique: false,
              contributedBy: { kind: "app" as const },
            },
          ],
        ],
      ]),
    } as unknown as Parameters<typeof contributedElements>[0];
    const got = contributedElements(schema, "postgresql").map(
      e =>
        `${e.table}:${e.elementKind}:${e.owner.kind === "plugin" ? e.owner.id : "app"}`
    );
    expect(got).toEqual([
      "kh__items:fk:ka",
      `${POSTS}:column:seo`,
      `${POSTS}:check:seo`,
      `${POSTS}:index:app`,
    ]);
  });
});

describe("configuredOwners", () => {
  it("is the app and every plugin the configuration lists, one declaring nothing included", () => {
    expect([...configuredOwners(new Set(["seo", "quiet"]))].sort()).toEqual([
      "app",
      "quiet",
      "seo",
    ]);
    expect([...configuredOwners(new Set())]).toEqual(["app"]);
  });
});

describe("ownerRowsToRecord", () => {
  const elements = [
    {
      table: POSTS,
      elementKind: "column" as const,
      elementName: "stamp",
      owner: { kind: "plugin" as const, id: "seo" },
    },
    {
      table: "kh__items",
      elementKind: "index" as const,
      elementName: "idx_kh__items_x",
      owner: { kind: "plugin" as const, id: "seo" },
    },
  ];

  it("names the app's stream for an entity table and the contributor's for an extension table", () => {
    const rows = ownerRowsToRecord(elements, new Set(["kh__items"]), []);
    expect(rows.map(r => `${r.tableName}:${r.migratedBy}`)).toEqual([
      `${POSTS}:app`,
      "kh__items:plugin:seo",
    ]);
  });

  it("writes only the rows not recorded yet, so a migration's versions stay", () => {
    const rows = ownerRowsToRecord(elements, new Set(["kh__items"]), [
      row("seo", "column", "stamp"),
    ]);
    expect(rows.map(r => r.elementName)).toEqual(["idx_kh__items_x"]);
  });
});

describe("keptElements", () => {
  const rows = [
    row("gone", "column", "stamp"),
    row("gone", "index", stampIndex.name),
  ];

  it("keeps what a plugin no longer declaring anything added, where the configuration leaves it out", () => {
    expect(
      keptElements({ rows, declaring: new Set(["app"]), live, desired })
    ).toEqual([
      { table: POSTS, kind: "column", name: "stamp", ownerId: "gone" },
      { table: POSTS, kind: "index", name: stampIndex.name, ownerId: "gone" },
    ]);
  });

  it("keeps nothing of a plugin still declaring schema: its removal of an element is its own", () => {
    expect(
      keptElements({ rows, declaring: new Set(["app", "gone"]), live, desired })
    ).toEqual([]);
  });

  it("keeps nothing of the app's, nor what the database no longer has, nor an untracked dimension", () => {
    expect(
      keptElements({
        rows: [row("app", "column", "stamp", POSTS, "app")],
        declaring: new Set(["app"]),
        live,
        desired,
      })
    ).toEqual([]);
    expect(
      keptElements({
        rows: [row("gone", "column", "vanished")],
        declaring: new Set(["app"]),
        live,
        desired,
      })
    ).toEqual([]);
    expect(
      keptElements({
        rows: [row("gone", "index", stampIndex.name)],
        declaring: new Set(["app"]),
        live,
        desired: { tables: [{ name: POSTS, columns: [headline] }] },
      })
    ).toEqual([]);
  });
});

describe("withKeptElements", () => {
  it("adds each kept element as the database has it", () => {
    const kept: KeptElement[] = [
      { table: POSTS, kind: "column", name: "stamp", ownerId: "gone" },
      { table: POSTS, kind: "index", name: stampIndex.name, ownerId: "gone" },
    ];
    expect(withKeptElements(desired, live, kept).tables[0]).toEqual({
      name: POSTS,
      columns: [headline, stamp],
      indexes: [ownIndex, stampIndex],
    });
  });
});

describe("refuseChangesToKeptElements", () => {
  const rows = [row("gone", "column", "stamp")];
  const retype: Operation = {
    type: "change_column_type",
    tableName: POSTS,
    columnName: "stamp",
    fromType: "text",
    toType: "integer",
  };

  it("refuses a change another owner's declaration plans for a removed plugin's column, naming both", () => {
    expect(() =>
      refuseChangesToKeptElements({
        operations: [retype],
        rows,
        declaring: new Set(["app"]),
        kept: [],
        live,
      })
    ).toThrow(
      expect.objectContaining({
        publicData: {
          errors: [
            expect.objectContaining({
              message: expect.stringMatching(
                /change the column "stamp" that the plugin "gone" added to the table "dc_posts"/
              ),
            }),
          ],
        },
      })
    );
  });

  it("lets the same change through while the plugin still declares schema", () => {
    expect(() =>
      refuseChangesToKeptElements({
        operations: [retype],
        rows,
        declaring: new Set(["app", "gone"]),
        kept: [],
        live,
      })
    ).not.toThrow();
  });

  const dropHeadline: Operation = {
    type: "drop_column",
    tableName: POSTS,
    columnName: "headline",
    columnType: "text",
  };
  const keptIndex: KeptElement = {
    table: POSTS,
    kind: "index",
    name: "idx_dc_posts_headline",
    ownerId: "gone",
  };

  it("refuses a kept index over a column this push drops, which the database would drop with it", () => {
    expect(() =>
      refuseChangesToKeptElements({
        operations: [dropHeadline],
        rows: [row("gone", "index", "idx_dc_posts_headline")],
        declaring: new Set(["app"]),
        kept: [keptIndex],
        live,
      })
    ).toThrow(
      expect.objectContaining({
        publicData: {
          errors: [
            expect.objectContaining({
              message: expect.stringContaining(
                'along with the column "headline"'
              ),
            }),
          ],
        },
      })
    );
  });

  it("leaves a kept index alone when no operation this push runs drops its column", () => {
    // A UI save leaves out the operations on tables it does not own, so a
    // column the configuration omits there is not one this push drops.
    expect(() =>
      refuseChangesToKeptElements({
        operations: [],
        rows: [row("gone", "index", "idx_dc_posts_headline")],
        declaring: new Set(["app"]),
        kept: [keptIndex],
        live,
      })
    ).not.toThrow();
  });

  it("refuses a kept check that names a column this push drops", () => {
    // PostgreSQL drops a check with a column it names, and nothing would put
    // the kept check back.
    const withCheck: NextlySchemaSnapshot = {
      tables: [
        {
          ...liveTable,
          checks: [
            { name: "ck_dc_posts_short", sql: 'length("headline") < 20' },
          ],
        },
      ],
    };
    const keptCheck: KeptElement = {
      table: POSTS,
      kind: "check",
      name: "ck_dc_posts_short",
      ownerId: "gone",
    };
    const refuse = (operations: Operation[]) =>
      refuseChangesToKeptElements({
        operations,
        rows: [row("gone", "check", "ck_dc_posts_short")],
        declaring: new Set(["app"]),
        kept: [keptCheck],
        live: withCheck,
      });
    expect(() => refuse([dropHeadline])).toThrow();
    expect(() =>
      refuse([{ ...dropHeadline, columnName: "headline_old" }])
    ).not.toThrow();
  });
});

describe("refuseRebuildsLosingKeptElements", () => {
  it("refuses a rebuild of a table holding a kept column, and allows one holding only a kept index", () => {
    const column: KeptElement = {
      table: POSTS,
      kind: "column",
      name: "stamp",
      ownerId: "gone",
    };
    const index: KeptElement = { ...column, kind: "index", name: "i" };
    expect(() =>
      refuseRebuildsLosingKeptElements([POSTS], [column, index])
    ).toThrow();
    expect(() =>
      refuseRebuildsLosingKeptElements([POSTS], [index])
    ).not.toThrow();
    expect(() =>
      refuseRebuildsLosingKeptElements(["dc_other"], [column])
    ).not.toThrow();
    // A rebuild the apply discards (a locked table's, on a UI save) loses
    // nothing, so it refuses nothing.
    expect(() =>
      refuseRebuildsLosingKeptElements([POSTS], [column], new Set([POSTS]))
    ).not.toThrow();
  });
});

describe("assertNoContributedOwnerChange", () => {
  const shared = (id: string) => ({
    table: POSTS,
    elementKind: "index" as const,
    elementName: "idx_dc_posts_stamp",
    owner: { kind: "plugin" as const, id },
  });

  it("accepts an element two plugins contribute alike, recorded for either", () => {
    // The compiler accepts identical contributions and makes one index; the
    // row names the first contributor, and the second is not a takeover.
    expect(() =>
      assertNoContributedOwnerChange(
        [shared("a"), shared("b")],
        [row("a", "index", "idx_dc_posts_stamp")]
      )
    ).not.toThrow();
  });

  it("refuses an element recorded for a plugin that no longer contributes it", () => {
    expect(() =>
      assertNoContributedOwnerChange(
        [shared("b")],
        [row("a", "index", "idx_dc_posts_stamp")]
      )
    ).toThrow(/recorded as belonging to "a"/);
  });
});

describe("refuseChangesToKeptElements, by operation", () => {
  const rows = [
    row("gone", "column", "stamp"),
    row("gone", "index", "idx_dc_posts_stamp"),
    row("gone", "check", "ck_dc_posts_stamp"),
    row("gone", "fk", "fk_dc_posts_stamp"),
  ];
  const fk = {
    name: "fk_dc_posts_stamp",
    columns: ["stamp"],
    referencesTable: "dc_other",
    referencesColumns: ["id"],
    onDelete: "set null" as const,
    onUpdate: "no action" as const,
  };
  const t = { tableName: POSTS };

  it.each<[string, Operation]>([
    [
      "drop",
      { type: "drop_column", ...t, columnName: "stamp", columnType: "text" },
    ],
    [
      "rename",
      {
        type: "rename_column",
        ...t,
        fromColumn: "stamp",
        toColumn: "s",
        fromType: "text",
        toType: "text",
      },
    ],
    [
      "change",
      {
        type: "change_column_nullable",
        ...t,
        columnName: "stamp",
        fromNullable: true,
        toNullable: false,
      },
    ],
    [
      "change",
      {
        type: "change_column_default",
        ...t,
        columnName: "stamp",
        fromDefault: undefined,
        toDefault: "'x'",
      },
    ],
    [
      "drop",
      {
        type: "drop_index",
        ...t,
        index: {
          name: "idx_dc_posts_stamp",
          columns: ["stamp"],
          unique: false,
        },
      },
    ],
    [
      "drop",
      {
        type: "drop_check",
        ...t,
        check: { name: "ck_dc_posts_stamp", sql: "stamp <> ''" },
      },
    ],
    ["drop", { type: "drop_foreign_key", ...t, foreignKey: fk }],
    [
      "change",
      {
        type: "change_foreign_key_action",
        ...t,
        constraintName: "fk_dc_posts_stamp",
        columnName: "stamp",
        referencesTable: "dc_other",
        referencesColumn: "id",
        fromOnDelete: "SET NULL",
        fromOnUpdate: "NO ACTION",
        toOnDelete: "CASCADE",
        toOnUpdate: "NO ACTION",
      },
    ],
  ])("refuses to %s a removed plugin's element (%#)", (act, op) => {
    expect(() =>
      refuseChangesToKeptElements({
        operations: [op],
        rows,
        declaring: new Set(["app"]),
        kept: [],
        live,
      })
    ).toThrow(
      expect.objectContaining({
        publicData: {
          errors: [
            expect.objectContaining({
              message: expect.stringMatching(
                new RegExp(`would ${act} the .* that the plugin "gone" added`)
              ),
            }),
          ],
        },
      })
    );
  });

  it("passes an operation that names no element of a removed plugin", () => {
    expect(() =>
      refuseChangesToKeptElements({
        operations: [
          { type: "add_column", tableName: POSTS, column: headline },
          {
            type: "drop_column",
            tableName: POSTS,
            columnName: "other",
            columnType: "text",
          },
        ],
        rows,
        declaring: new Set(["app"]),
        kept: [],
        live,
      })
    ).not.toThrow();
  });
});

describe("withGoingIndexDrops", () => {
  // A removed plugin's index on the app's `code` alone, under a name of the plugin's own, which the
  // diff never drops itself; the push drops `code`.
  const code = { name: "code", type: "integer", nullable: true };
  const lookup = {
    name: "plugin_code_lookup",
    columns: ["code"],
    unique: false,
  };
  const liveWithLookup: NextlySchemaSnapshot = {
    tables: [{ name: POSTS, columns: [headline, code], indexes: [lookup] }],
  };
  const dropCode = {
    type: "drop_column",
    tableName: POSTS,
    columnName: "code",
  } as Operation;
  const addColumn = {
    type: "add_column",
    tableName: POSTS,
    column: { name: "extra", type: "text", nullable: true },
  } as Operation;
  const gone = {
    rows: [row("@t/gone", "index", lookup.name)],
    declaring: new Set(["app"]),
  };

  it("drops the index just before its table's first column drop, where the diff planned none", () => {
    const operations = withGoingIndexDrops({
      operations: [addColumn, dropCode],
      owners: gone,
      live: liveWithLookup,
    });

    expect(operations).toEqual([
      addColumn,
      { type: "drop_index", tableName: POSTS, index: lookup },
      dropCode,
    ]);
  });

  it("adds nothing where the diff drops it already, the column stays, the plugin is still configured, or no record was read", () => {
    const planned = [
      { type: "drop_index", tableName: POSTS, index: lookup } as Operation,
      dropCode,
    ];
    expect(
      withGoingIndexDrops({
        operations: planned,
        owners: gone,
        live: liveWithLookup,
      })
    ).toEqual(planned);
    expect(
      withGoingIndexDrops({
        operations: [addColumn],
        owners: gone,
        live: liveWithLookup,
      })
    ).toEqual([addColumn]);
    expect(
      withGoingIndexDrops({
        operations: [dropCode],
        owners: { ...gone, declaring: new Set(["app", "@t/gone"]) },
        live: liveWithLookup,
      })
    ).toEqual([dropCode]);
    expect(
      withGoingIndexDrops({
        operations: [dropCode],
        owners: undefined,
        live: liveWithLookup,
      })
    ).toEqual([dropCode]);
  });

  it("adds nothing for an index that also stands on a column the push keeps", () => {
    const wide = { ...lookup, columns: ["code", "headline"] };
    expect(
      withGoingIndexDrops({
        operations: [dropCode],
        owners: gone,
        live: {
          tables: [{ name: POSTS, columns: [headline, code], indexes: [wide] }],
        },
      })
    ).toEqual([dropCode]);
  });
});

describe("keptThroughRenames", () => {
  // A removed plugin's index on the app's `code`, which the change takes out of the configuration.
  const code = { name: "code", type: "integer", nullable: true };
  const codeIndex = { name: "idx_code", columns: ["code"], unique: true };
  const liveWithCode: NextlySchemaSnapshot = {
    tables: [{ name: POSTS, columns: [headline, code], indexes: [codeIndex] }],
  };
  const renamedTo: NextlySchemaSnapshot = {
    tables: [
      {
        name: POSTS,
        columns: [headline, { ...code, name: "renamed" }],
        indexes: [],
      },
    ],
  };
  const rows = [row("@t/gone", "index", "idx_code")];
  const dropIndex: Operation = {
    type: "drop_index",
    tableName: POSTS,
    index: codeIndex,
  };
  /** The answer that `code` was renamed to `renamed`, from one type to another. */
  const renameCode = (fromType: string, toType: string): Operation => ({
    type: "rename_column",
    tableName: POSTS,
    fromColumn: "code",
    toColumn: "renamed",
    fromType,
    toType,
  });
  /** The refusal `work` throws, or none. */
  const refusalOf = (work: () => unknown): string | undefined => {
    try {
      work();
    } catch (error) {
      return (
        (
          error as {
            publicData?: { errors?: { message: string }[] };
          }
        ).publicData?.errors?.[0]?.message ?? String(error)
      );
    }
    return undefined;
  };

  it("keeps the index, on the column's new name, where the answers renamed its column", () => {
    const renamed = keptThroughRenames({
      operations: [dropIndex, renameCode("integer", "integer")],
      desired: renamedTo,
      owners: { rows, declaring: new Set(["app"]) },
      live: liveWithCode,
    });

    expect(renamed.operations.map(op => op.type)).toEqual(["rename_column"]);
    expect(renamed.desired.tables[0].indexes).toEqual([
      { ...codeIndex, columns: ["renamed"] },
    ]);
  });

  it("lets the index go where the answered plan still drops its column", () => {
    const operations: Operation[] = [
      dropIndex,
      {
        type: "drop_column",
        tableName: POSTS,
        columnName: "code",
      } as Operation,
    ];

    const kept = keptThroughRenames({
      operations,
      desired: renamedTo,
      owners: { rows, declaring: new Set(["app"]) },
      live: liveWithCode,
    });

    expect(kept.operations).toEqual(operations);
    expect(kept.desired).toBe(renamedTo);
  });

  it("refuses a rename that also changes the column's type, as a type change of a column the index stands on", () => {
    const said = refusalOf(() =>
      keptThroughRenames({
        operations: [dropIndex, renameCode("text", "jsonb")],
        desired: renamedTo,
        owners: { rows, declaring: new Set(["app"]) },
        live: liveWithCode,
      })
    );

    expect(said).toContain(
      `change the index "idx_code" that the plugin "@t/gone" added to the table "${POSTS}" by changing the type of the column "code"`
    );
    expect(said).toContain('renames to "renamed"');
  });

  it("does not take a spelling of the same type for a type change", () => {
    const renamed = keptThroughRenames({
      operations: [dropIndex, renameCode("varchar(255)", "VARCHAR(100)")],
      desired: renamedTo,
      owners: { rows, declaring: new Set(["app"]) },
      live: liveWithCode,
    });

    expect(renamed.desired.tables[0].indexes).toEqual([
      { ...codeIndex, columns: ["renamed"] },
    ]);
  });

  it("refuses carrying a partial index through the rename of the column its condition names, rather than keep the old name in it", () => {
    const partial = { ...codeIndex, where: '"code" IS NOT NULL' };
    const said = refusalOf(() =>
      keptThroughRenames({
        operations: [
          { ...dropIndex, index: partial } as Operation,
          renameCode("integer", "integer"),
        ],
        desired: renamedTo,
        owners: { rows, declaring: new Set(["app"]) },
        live: {
          tables: [
            { name: POSTS, columns: [headline, code], indexes: [partial] },
          ],
        },
      })
    );

    expect(said).toContain(
      'by renaming the column "code" its condition names, which Nextly does not rewrite'
    );
    expect(said).toContain(
      'Drop the index by hand first, or answer that "code" was dropped and "renamed" added'
    );
  });

  it("leaves a still-configured plugin's drop as planned", () => {
    const operations: Operation[] = [dropIndex];

    const kept = keptThroughRenames({
      operations,
      desired: renamedTo,
      owners: { rows, declaring: new Set(["app", "@t/gone"]) },
      live: liveWithCode,
    });

    expect(kept.operations).toEqual(operations);
  });
});
