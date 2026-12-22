/**
 * The judgement `refuseRemovingOthersElements` makes from what it reads, with each source stubbed
 * as a database would answer it:
 *
 * - an index is judged by the columns the database's index stands on, not by what its owner now
 *   declares under the same name, and one the database no longer has stands on nothing;
 * - a foreign key pointing at several removed columns is its owner's own to remove only where every
 *   one of them is its owner's;
 * - names are compared as the databases compare them: ASCII letters folded, nothing else;
 * - a key on a table whose plugin no configuration names any more is that plugin's, by the table's
 *   recorded owner;
 * - a table a statement writes lower-cased is judged as the database's own spelling of it.
 *
 * The roads that run it, on SQLite, PostgreSQL and MySQL, are the integration tests beside this.
 */
import { describe, expect, it } from "vitest";

import { NextlyError } from "../../../../errors/nextly-error";
import type { Deletion } from "../../migrate/data-loss-consent";
import type {
  ElementOnTable,
  ExtensionSchemaRecord,
} from "../dependent-elements";
import {
  indexesGoingWithRemoval,
  indexesLeftStanding,
  refuseRemovingOthersElements,
  withIndexesGoingWith,
  type GoingWithColumn,
  type KeyInto,
  type RemovedElementsSources,
} from "../removed-elements";

const TABLE = "dc_posts";
const PLUGIN = { kind: "plugin", id: "@t/indexer" } as const;

/** Sources answering as a database holding exactly `live` answers. */
function sources(live: {
  recorded?: ElementOnTable[];
  indexColumns?: Record<string, string[]>;
  indexNames?: string[];
  /** The indexes the database holds unique. */
  uniqueIndexes?: string[];
  keysInto?: KeyInto[];
  /** The table `keysInto` points at; the change's table unless given. */
  keysIntoTable?: string;
  /** Tables a plugin's owner row names, whether or not a configuration still names the plugin. */
  tableOwners?: Record<string, { kind: "plugin"; id: string }>;
  /** A table's live spellings, where the database spells it other than the change does. */
  liveNames?: Record<string, string[]>;
  schema?: ExtensionSchemaRecord | null;
  /**
   * The plugins the configuration lists: the test's plugin unless given, `null` where the caller
   * does not know them.
   */
  configured?: readonly string[] | null;
}): RemovedElementsSources {
  return {
    extensionSchema: () => Promise.resolve(live.schema ?? null),
    configuredPlugins: () =>
      Promise.resolve(
        live.configured === null
          ? undefined
          : new Set(live.configured ?? [PLUGIN.id])
      ),
    // Matched by folded name, as the owner rows a push has read are (`removedElementsSourcesOn`).
    recordedElements: tables =>
      Promise.resolve(
        (live.recorded ?? []).filter(element =>
          tables.some(
            table => table.toLowerCase() === element.table.toLowerCase()
          )
        )
      ),
    indexColumns: () =>
      Promise.resolve(new Map(Object.entries(live.indexColumns ?? {}))),
    indexNames: () =>
      Promise.resolve(
        new Set([
          ...Object.keys(live.indexColumns ?? {}),
          ...(live.indexNames ?? []),
        ])
      ),
    uniqueIndexNames: () => Promise.resolve(new Set(live.uniqueIndexes ?? [])),
    foreignKeyColumns: () => Promise.resolve(new Map()),
    keysInto: table =>
      Promise.resolve(
        table === (live.keysIntoTable ?? TABLE)
          ? (live.keysInto ?? [])
          : ([] as KeyInto[])
      ),
    tableOwners: tables =>
      Promise.resolve(
        new Map(
          Object.entries(live.tableOwners ?? {}).filter(([table]) =>
            tables.some(each => each.toLowerCase() === table.toLowerCase())
          )
        )
      ),
    liveNames: table => Promise.resolve(live.liveNames?.[table] ?? [table]),
  };
}

/** Columns the change drops outright. */
const columns = (...names: string[]): Deletion[] =>
  names.map(column => ({
    kind: "column",
    table: TABLE,
    column,
    dropped: true,
  }));
/** Columns whose values a type change rewrites, the columns staying. */
const converted = (...names: string[]): Deletion[] =>
  names.map(column => ({ kind: "column", table: TABLE, column }));

/** What the check refused with, or undefined where it let the change through. */
async function judged(
  deletions: Deletion[],
  from: RemovedElementsSources,
  /** Names as the database has them, as a push gives them; a file's are read lower-cased. */
  exactNames = false
): Promise<NextlyError | undefined> {
  try {
    await refuseRemovingOthersElements({
      deletions,
      exactNames,
      sources: from,
      dialect: "postgresql",
      entity: "Collection 'posts'",
    });
    return undefined;
  } catch (error) {
    if (NextlyError.is(error)) return error;
    throw error;
  }
}

/** A compiled schema declaring nothing. */
const DECLARING_NOTHING = {
  specs: [],
  owners: new Map(),
  entityColumns: new Map(),
  entityIndexes: new Map(),
  elementOwners: new Map(),
} as unknown as ExtensionSchemaRecord;

const recordedIndex: ElementOnTable = {
  owner: PLUGIN,
  kind: "index",
  name: "idx_code",
  table: TABLE,
};

describe("an index is judged by what the database's index stands on", () => {
  it("refuses removing the column the live index stands on, whatever its owner now declares", async () => {
    // The owner now declares an index of the same name on `note`; the database's is on `code`.
    const schema = {
      specs: [],
      owners: new Map(),
      entityColumns: new Map(),
      entityIndexes: new Map([
        [
          TABLE,
          [{ columns: ["note"], name: "idx_code", contributedBy: PLUGIN }],
        ],
      ]),
      elementOwners: new Map(),
    } as unknown as ExtensionSchemaRecord;

    const refused = await judged(
      columns("code"),
      sources({
        schema,
        recorded: [recordedIndex],
        indexColumns: { idx_code: ["code"] },
      })
    );

    expect(refused?.publicMessage).toContain('index "idx_code"');
  });

  it("lets a column go once the index on it is gone from the database, though its record stays", async () => {
    const refused = await judged(
      columns("code"),
      sources({ recorded: [recordedIndex] })
    );

    expect(refused).toBeUndefined();
  });

  it("refuses where the database has the index but cannot say which columns it stands on", async () => {
    const refused = await judged(
      columns("code"),
      sources({ recorded: [recordedIndex], indexNames: ["idx_code"] })
    );

    expect(refused?.publicMessage).toContain("cannot be told");
  });
});

describe("two indexes whose names differ only in letter case", () => {
  it("judges the recorded one by its own columns, not its sibling's", async () => {
    const refused = await judged(
      columns("code"),
      sources({
        recorded: [{ ...recordedIndex, name: "IDX_CODE" }],
        indexColumns: { idx_code: ["note"], IDX_CODE: ["code"] },
      })
    );

    expect(refused?.publicMessage).toContain('index "IDX_CODE"');
  });

  it("lets the column only its sibling stands on go", async () => {
    const refused = await judged(
      columns("note"),
      sources({
        recorded: [{ ...recordedIndex, name: "IDX_CODE" }],
        indexColumns: { idx_code: ["note"], IDX_CODE: ["code"] },
      })
    );

    expect(refused).toBeUndefined();
  });
});

describe("a key pointing at several removed columns", () => {
  /** The plugin's key into `code` and `extra`, with `extra` the plugin's own column. */
  const key: KeyInto = {
    table: "plugin_refs",
    name: "fk_refs",
    columns: ["code_ref", "extra_ref"],
    referencesColumns: ["extra", "code"],
  };
  const ownKey: ElementOnTable = {
    owner: PLUGIN,
    kind: "fk",
    name: "fk_refs",
    table: "plugin_refs",
  };
  const ownColumn: ElementOnTable = {
    owner: PLUGIN,
    kind: "column",
    name: "extra",
    table: TABLE,
  };

  it("is refused where one of them is another owner's, whichever comes first", async () => {
    for (const referencesColumns of [
      ["extra", "code"],
      ["code", "extra"],
    ]) {
      const refused = await judged(
        columns("extra", "code"),
        sources({
          recorded: [ownKey, ownColumn],
          keysInto: [{ ...key, referencesColumns }],
        })
      );

      expect(refused?.publicMessage, referencesColumns.join()).toContain(
        'fk "fk_refs"'
      );
    }
  });

  it("goes with them where every one is its owner's, a plugin still configured, a schema compiled or none", async () => {
    for (const schema of [DECLARING_NOTHING, null]) {
      const refused = await judged(
        columns("extra"),
        sources({
          schema,
          configured: [PLUGIN.id],
          recorded: [ownKey, ownColumn],
          keysInto: [{ ...key, referencesColumns: ["extra"] }],
        })
      );

      expect(refused).toBeUndefined();
    }
  });

  it("is refused where its owner is no longer configured: an app's change removes nothing of a plugin's", async () => {
    for (const schema of [DECLARING_NOTHING, null]) {
      const refused = await judged(
        columns("extra"),
        sources({
          schema,
          configured: [],
          recorded: [ownKey, ownColumn],
          keysInto: [{ ...key, referencesColumns: ["extra"] }],
        })
      );

      expect(refused?.publicMessage).toContain('fk "fk_refs"');
      expect(refused?.publicMessage).toContain(PLUGIN.id);
    }
  });
});

describe("a change that drops an entity's table whole", () => {
  const recordedColumn: ElementOnTable = {
    owner: PLUGIN,
    kind: "column",
    name: "plugin_note",
    table: TABLE,
  };
  const dropped: Deletion[] = [{ kind: "table", table: TABLE }];

  it("takes with it what a configured plugin added there and no longer declares", async () => {
    expect(
      await judged(
        dropped,
        sources({
          schema: DECLARING_NOTHING,
          configured: [PLUGIN.id],
          recorded: [recordedColumn],
        })
      )
    ).toBeUndefined();
  });

  it("is refused over what a plugin no longer configured added there", async () => {
    const refused = await judged(
      dropped,
      sources({
        schema: DECLARING_NOTHING,
        configured: [],
        recorded: [recordedColumn],
      })
    );
    expect(refused?.publicMessage).toContain(PLUGIN.id);
    expect(refused?.publicMessage).toContain("plugin_note");
  });

  it("is refused over what a configured plugin still declares there", async () => {
    const declaring = {
      ...DECLARING_NOTHING,
      entityColumns: new Map([
        [
          TABLE,
          [
            {
              name: "plugin_note",
              kind: "shortText",
              nullable: true,
              contributedBy: PLUGIN,
            },
          ],
        ],
      ]),
    } as unknown as ExtensionSchemaRecord;
    const refused = await judged(
      dropped,
      sources({
        schema: declaring,
        configured: [PLUGIN.id],
        recorded: [recordedColumn],
      })
    );
    expect(refused?.publicMessage).toContain(PLUGIN.id);
  });
});

describe("names compared as the databases compare them", () => {
  const unrecorded = (referencesColumns: string[]): KeyInto => ({
    table: "elsewhere",
    name: "fk_elsewhere",
    columns: ["ref"],
    referencesColumns,
  });

  it("matches a key spelling the removed column in other ASCII letter cases", async () => {
    const refused = await judged(
      columns("code"),
      sources({ keysInto: [unrecorded(["CODE"])] })
    );

    expect(refused?.publicMessage).toContain('fk "fk_elsewhere"');
  });

  it("keeps two names apart that differ only in a letter outside ASCII", async () => {
    const refused = await judged(
      columns("ä"),
      sources({ keysInto: [unrecorded(["Ä"])] })
    );

    expect(refused).toBeUndefined();
  });
});

describe("a key on a table a plugin owns that no configuration names any more", () => {
  const key: KeyInto = {
    table: "plugin_notes",
    name: "fk_notes",
    columns: ["link_ref"],
    referencesColumns: ["id"],
  };
  const gone = { kind: "plugin", id: "@t/gone" } as const;
  const removingTheTable: Deletion[] = [
    { kind: "table", table: "dc_posts__tags" },
  ];

  it("is refused into a removed table, by the table's recorded owner", async () => {
    const refused = await judged(
      removingTheTable,
      sources({
        keysInto: [key],
        keysIntoTable: "dc_posts__tags",
        tableOwners: { plugin_notes: gone },
      })
    );

    expect(refused?.publicMessage).toContain('fk "fk_notes"');
    expect(refused?.publicMessage).toContain("@t/gone");
  });

  it("leaves a key no record names, a relationship of Nextly's own, to go with the table", async () => {
    const refused = await judged(
      removingTheTable,
      sources({ keysInto: [key], keysIntoTable: "dc_posts__tags" })
    );

    expect(refused).toBeUndefined();
  });
});

describe("a table the change spells otherwise than the database", () => {
  it("is judged by the database's own spelling of it, whatever case the statement wrote", async () => {
    const refused = await judged(
      columns("code"),
      sources({
        liveNames: { [TABLE]: ["Dc_Posts"] },
        recorded: [{ ...recordedIndex, table: "Dc_Posts" }],
        indexColumns: { idx_code: ["code"] },
      })
    );

    expect(refused?.publicMessage).toContain('index "idx_code"');
  });
});

describe("two tables whose names differ only in letter case", () => {
  const onTheOther: ElementOnTable = { ...recordedIndex, table: "Dc_Posts" };

  it("keeps an element on the one the change leaves, removing from the other", async () => {
    const refused = await judged(
      columns("code"),
      sources({
        liveNames: { [TABLE]: [TABLE, "Dc_Posts"] },
        recorded: [onTheOther],
        indexColumns: { idx_code: ["code"] },
      }),
      true
    );

    expect(refused).toBeUndefined();
  });

  it("refuses an element on the one the change removes from", async () => {
    const refused = await judged(
      columns("code"),
      sources({
        liveNames: { [TABLE]: [TABLE, "Dc_Posts"] },
        recorded: [recordedIndex, onTheOther],
        indexColumns: { idx_code: ["code"] },
      }),
      true
    );

    expect(refused?.publicMessage).toContain(`on ${TABLE}`);
    expect(refused?.publicMessage).not.toContain("on Dc_Posts");
  });

  it("refuses what stands on each, where the change removes both", async () => {
    const refused = await judged(
      [
        { kind: "table", table: TABLE },
        { kind: "table", table: "Dc_Posts" },
      ],
      sources({
        // Not configured: what it added to a table dropped whole is refused (a configured plugin
        // declaring none of it would have it go with the table).
        configured: [],
        liveNames: {
          [TABLE]: [TABLE, "Dc_Posts"],
          Dc_Posts: [TABLE, "Dc_Posts"],
        },
        recorded: [recordedIndex, onTheOther],
        indexColumns: { idx_code: ["code"] },
      }),
      true
    );

    expect(refused?.publicMessage).toContain(`on ${TABLE}`);
    expect(refused?.publicMessage).toContain("on Dc_Posts");
  });

  it("refuses what stands on either, where a file names the table: its names are read lower-cased", async () => {
    const refused = await judged(
      columns("code"),
      sources({
        liveNames: { [TABLE]: [TABLE, "Dc_Posts"] },
        recorded: [onTheOther],
        indexColumns: { idx_code: ["code"] },
      })
    );

    expect(refused?.publicMessage).toContain("on Dc_Posts");
  });

  it("judges a table the change spells in a case of its own by the one the database has", async () => {
    const refused = await judged(
      columns("code"),
      sources({
        liveNames: { [TABLE]: ["Dc_Posts"] },
        recorded: [{ ...recordedIndex, table: "DC_POSTS" }],
        indexColumns: { idx_code: ["code"] },
      })
    );

    expect(refused?.publicMessage).toContain('index "idx_code"');
  });
});

describe("an index of a plugin no longer in the configuration, on a column the app's change removes", () => {
  /** What the check let go with the removed columns, or the refusal. */
  async function goingOrRefused(
    deletions: Deletion[],
    from: RemovedElementsSources
  ): Promise<GoingWithColumn[] | NextlyError> {
    try {
      return await refuseRemovingOthersElements({
        deletions,
        sources: from,
        dialect: "postgresql",
        entity: "Collection 'posts'",
      });
    } catch (error) {
      if (NextlyError.is(error)) return error;
      throw error;
    }
  }

  it("goes with the column where it stands on it alone, and is returned to be named, unique or not", async () => {
    for (const unique of [false, true]) {
      const result = await goingOrRefused(
        columns("code"),
        sources({
          configured: [],
          recorded: [recordedIndex],
          indexColumns: { idx_code: ["code"] },
          uniqueIndexes: unique ? ["idx_code"] : [],
        })
      );

      expect(result).toEqual([
        {
          table: TABLE,
          name: "idx_code",
          plugin: PLUGIN.id,
          columns: ["code"],
          unique,
        },
      ]);
    }
  });

  it("is refused where its column only changes type, staying on the table", async () => {
    const result = await goingOrRefused(
      converted("code"),
      sources({
        configured: [],
        recorded: [recordedIndex],
        indexColumns: { idx_code: ["code"] },
        uniqueIndexes: ["idx_code"],
      })
    );

    expect(result).toBeInstanceOf(NextlyError);
    expect((result as NextlyError).publicMessage).toContain('index "idx_code"');
  });

  it("is refused where it stands on several columns, even where the change removes all of them", async () => {
    const result = await goingOrRefused(
      columns("code", "note"),
      sources({
        configured: [],
        recorded: [recordedIndex],
        indexColumns: { idx_code: ["code", "note"] },
      })
    );

    expect(result).toBeInstanceOf(NextlyError);
    expect((result as NextlyError).publicMessage).toContain('index "idx_code"');
  });

  it("is refused where it also stands on a column the change keeps", async () => {
    const result = await goingOrRefused(
      columns("code"),
      sources({
        configured: [],
        recorded: [recordedIndex],
        indexColumns: { idx_code: ["code", "note"] },
      })
    );

    expect(result).toBeInstanceOf(NextlyError);
    const said = (result as NextlyError).publicMessage;
    expect(said).toContain('index "idx_code"');
    expect(said).toContain(
      `The plugin "${PLUGIN.id}" is no longer in the configuration, so it cannot remove it first.`
    );
  });

  it("is refused where the column is the plugin's own", async () => {
    const result = await goingOrRefused(
      columns("plugin_note"),
      sources({
        configured: [],
        recorded: [
          recordedIndex,
          { owner: PLUGIN, kind: "column", name: "plugin_note", table: TABLE },
        ],
        indexColumns: { idx_code: ["plugin_note"] },
      })
    );

    expect(result).toBeInstanceOf(NextlyError);
  });

  it("is refused where the plugin is still configured, or the configuration's plugins are not known", async () => {
    for (const configured of [[PLUGIN.id], null]) {
      const result = await goingOrRefused(
        columns("code"),
        sources({
          configured,
          recorded: [recordedIndex],
          indexColumns: { idx_code: ["code"] },
        })
      );

      expect(result, String(configured)).toBeInstanceOf(NextlyError);
    }
  });

  it("does not let a key from the plugin's own table go, and says the key is on that table", async () => {
    const result = await goingOrRefused(
      columns("code"),
      sources({
        configured: [],
        recorded: [
          recordedIndex,
          { owner: PLUGIN, kind: "fk", name: "fk_links_code", table: "links" },
        ],
        indexColumns: { idx_code: ["code"] },
        tableOwners: { links: PLUGIN },
        keysInto: [
          {
            table: "links",
            name: "fk_links_code",
            columns: ["post_code"],
            referencesColumns: ["code"],
          },
        ],
      })
    );

    expect(result).toBeInstanceOf(NextlyError);
    const said = (result as NextlyError).publicMessage;
    expect(said).toContain('fk "fk_links_code"');
    expect(said).toContain(
      `The key is on the plugin "${PLUGIN.id}"'s own table, which is no longer in the configuration, so it cannot go with the app's change.`
    );
  });

  it("is answered for the consent even where another element of the change is taken, which the check alone refuses", async () => {
    // A configured plugin's index on `note`, which a module of its own may remove before the file.
    const live = sources({
      configured: ["@t/other"],
      recorded: [
        recordedIndex,
        {
          owner: { kind: "plugin", id: "@t/other" },
          kind: "index",
          name: "idx_note",
          table: TABLE,
        },
      ],
      indexColumns: { idx_code: ["code"], idx_note: ["note"] },
    });
    const check = {
      deletions: columns("code", "note"),
      sources: live,
      dialect: "postgresql" as const,
      entity: "Migration remove_code",
    };

    expect(await indexesGoingWithRemoval(check)).toEqual([
      {
        table: TABLE,
        name: "idx_code",
        plugin: PLUGIN.id,
        columns: ["code"],
        unique: false,
      },
    ]);
    await expect(refuseRemovingOthersElements(check)).rejects.toThrow(
      /idx_note/
    );
  });

  it("is named in the consent beside the column it goes with, once", () => {
    const going: GoingWithColumn[] = [
      {
        table: TABLE,
        name: "idx_code",
        plugin: PLUGIN.id,
        columns: ["code"],
        unique: false,
      },
    ];

    const named = withIndexesGoingWith(
      [...columns("code"), ...columns("code"), ...columns("note")],
      going
    );

    expect(
      named.map(deletion =>
        "reason" in deletion ? deletion.reason : undefined
      )
    ).toEqual([
      `also removes the index "idx_code" that the plugin "${PLUGIN.id}" added to ${TABLE}, whose plugin is no longer in the configuration`,
      undefined,
      undefined,
    ]);
  });
});

describe("indexesLeftStanding: a SQLite run that drops a going index's column", () => {
  const going: GoingWithColumn[] = [
    {
      table: TABLE,
      name: "idx_code",
      plugin: PLUGIN.id,
      columns: ["code"],
      unique: false,
    },
  ];
  const dropColumn = `ALTER TABLE "${TABLE}" DROP COLUMN "code"`;
  const dropIndex = 'DROP INDEX IF EXISTS "idx_code"';
  const standing = (
    statements: string[],
    earlier: string[] = [],
    dialect: "sqlite" | "postgresql" = "sqlite"
  ) =>
    indexesLeftStanding({ dialect, earlier, statements, going }).map(
      index => index.name
    );

  it("leaves none where the index is dropped before its column, in the file or an earlier one", () => {
    expect(standing([dropIndex, dropColumn])).toEqual([]);
    expect(standing([dropColumn], [dropIndex])).toEqual([]);
  });

  it("leaves the index where its drop comes after its column's, or nowhere", () => {
    expect(standing([dropColumn, dropIndex])).toEqual(["idx_code"]);
    expect(standing([dropColumn])).toEqual(["idx_code"]);
  });

  it("reads drops and creates in order: an index dropped and made again stands, one made and then dropped does not", () => {
    const createIndex = `CREATE INDEX "idx_code" ON "${TABLE}" ("code")`;
    expect(standing([dropColumn], [dropIndex, createIndex])).toEqual([
      "idx_code",
    ]);
    expect(standing([dropColumn], [createIndex, dropIndex])).toEqual([]);
    expect(standing([dropIndex, createIndex, dropColumn])).toEqual([
      "idx_code",
    ]);
  });

  it("reads a statement past a comment before it: a late drop is still late, an early one still early", () => {
    expect(
      standing([`/* remove obsolete column */ ${dropColumn}`, dropIndex])
    ).toEqual(["idx_code"]);
    expect(
      standing([`-- remove obsolete column\n${dropColumn}`, dropIndex])
    ).toEqual(["idx_code"]);
    expect(
      standing([`/* the plugin is gone */ ${dropIndex}`, dropColumn])
    ).toEqual([]);
    expect(
      standing(
        [dropColumn],
        [
          `/* made again */ CREATE INDEX "idx_code" ON "${TABLE}" ("code")`,
          dropIndex,
        ]
      )
    ).toEqual([]);
  });

  it("leaves none on PostgreSQL, which drops the index with its column", () => {
    expect(standing([dropColumn], [], "postgresql")).toEqual([]);
  });
});
