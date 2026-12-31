/**
 * A field moved into, out of or between the groups of a field group's own definition, where the
 * field group is placed inside a group or a repeater. Placed at an entity's top level, a field
 * group's values are rows of its own table, which the move's statements rewrite: the value is read
 * at its new place. Placed inside a group or a repeater, they are held in that container's JSON, on
 * the row of whoever holds the container, where no statement of the field group's table reaches
 * them, so the save and its review are refused, naming who holds the field group, with nothing
 * changed. Let through, the value would stay where the definition no longer looks.
 *
 * The moved field is a number, kept once for every language, so each language's text plays no part.
 */
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import type { DrizzleAdapter } from "@nextlyhq/adapter-drizzle";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { perLanguageStorageSuite } from "../../../../__tests__/storage-layout";
import { dispatchComponents } from "../../../../dispatcher/handlers/component-dispatcher";
import { dispatchSingles } from "../../../../dispatcher/handlers/single-dispatcher";
import { NextlyError } from "../../../../errors/nextly-error";
import {
  createTestNextly,
  getConfiguredTestDialects,
  type TestDialect,
  type TestNextly,
} from "../../../../plugins/test-nextly";
import type { CollectionService } from "../../../collections/services/collection-service";
import { clearRegistryRowCache } from "../../../dynamic-collections/services/collection-row-cache";
import { MIGRATION_TARGET } from "../../../field-groups/migration/target";

import { databaseState } from "./refused-moves-state";

perLanguageStorageSuite();

const DB = { migrationsDir: "./migrations", uiSchemaFile: "./ui-schema.json" };
const LOCALIZATION = { locales: ["en", "es"], defaultLocale: "en" };
/** The field group whose field moves, one that may hold it, and the entities holding either. */
const CARD = "ifm_card";
const FRAME = "ifm_frame";
const POSTS = "ifm_posts";
const HOME = "ifm_home";
/** Every table this suite owns, and each language table beside one, starts with one of these. */
const TABLE_PREFIXES = ["dc_ifm_", "single_ifm_", "fg_ifm_"];

type Field = Record<string, unknown>;
type Values = Record<string, unknown>;

const number = (name: string): Field => ({ name, type: "number" });
const holder = (
  type: "group" | "repeater",
  name: string,
  fields: Field[]
): Field => ({ name, type, fields });
const placing = (name: string, component: string): Field => ({
  name,
  type: "component",
  component,
});

const VIEWS = number("views");
/** The card's fields with `views` on its row, in its group `meta`, or in its group `stats`. */
const ROW: Field[] = [
  VIEWS,
  holder("group", "meta", [number("rank")]),
  holder("group", "stats", [number("total")]),
];
const META: Field[] = [
  holder("group", "meta", [number("rank"), VIEWS]),
  holder("group", "stats", [number("total")]),
];
const STATS: Field[] = [
  holder("group", "meta", [number("rank")]),
  holder("group", "stats", [number("total"), VIEWS]),
];

/** A card's values with its `views` at `path`. */
function card(path: readonly string[], views: number): Values {
  const [outer] = path;
  return {
    ...(path.length === 1 ? { views } : {}),
    meta: {
      rank: 1,
      ...(path.length === 2 && outer === "meta" ? { views } : {}),
    },
    stats: {
      total: 2,
      ...(path.length === 2 && outer === "stats" ? { views } : {}),
    },
  };
}

const MOVES = [
  {
    way: "into a group",
    before: ROW,
    after: META,
    from: ["views"],
    to: ["meta", "views"],
  },
  {
    way: "out of a group",
    before: META,
    after: ROW,
    from: ["meta", "views"],
    to: ["views"],
  },
  {
    way: "from one group to another",
    before: META,
    after: STATS,
    from: ["meta", "views"],
    to: ["stats", "views"],
  },
];

interface Placement {
  where: string;
  /** The fields of the field group that holds the card, where one does. */
  frame?: Field[];
  /** Which entity holds the card or the frame: a collection unless said. */
  host?: "single";
  /** Whether the card and the collection holding it are translated. */
  localized?: true;
  /** That entity's fields. */
  fields: Field[];
  /** An entry holding `cards`, and the cards an entry read back holds. */
  data: (cards: Values[]) => Values;
  cardsOf: (entry: Values) => unknown[];
  /** The entry's cards: several where its container repeats. */
  views: number[];
}

/** A placement that holds the card's values in a container's JSON, as a refusal names it. */
interface Held extends Placement {
  named: string;
}

const inside = (value: unknown, ...path: string[]): unknown =>
  path.reduce<unknown>(
    (at, key) => (at as Values | null | undefined)?.[key],
    value
  );

const HELD: Held[] = [
  {
    where: "inside a collection's group",
    fields: [holder("group", "box", [placing("card", CARD)])],
    data: ([only]) => ({ box: { card: only } }),
    cardsOf: entry => [inside(entry, "box", "card")],
    views: [7],
    named: `the collection ${POSTS}`,
  },
  {
    where: "inside a Single's group",
    host: "single",
    fields: [holder("group", "box", [placing("card", CARD)])],
    data: ([only]) => ({ box: { card: only } }),
    cardsOf: entry => [inside(entry, "box", "card")],
    views: [7],
    named: `the Single ${HOME}`,
  },
  {
    where: "inside a collection's repeater",
    fields: [holder("repeater", "box", [placing("card", CARD)])],
    data: cards => ({ box: cards.map(each => ({ card: each })) }),
    cardsOf: entry =>
      ((entry.box ?? []) as unknown[]).map(row => inside(row, "card")),
    views: [7, 8],
    named: `the collection ${POSTS}`,
  },
  {
    where: "inside a used field group's group",
    frame: [holder("group", "box", [placing("card", CARD)])],
    fields: [placing("frame", FRAME)],
    data: ([only]) => ({ frame: { box: { card: only } } }),
    cardsOf: entry => [inside(entry, "frame", "box", "card")],
    views: [7],
    named: `the field group ${FRAME}`,
  },
  {
    where: "in a field group held in a group",
    frame: [placing("card", CARD)],
    fields: [holder("group", "box", [placing("frame", FRAME)])],
    data: ([only]) => ({ box: { frame: { card: only } } }),
    cardsOf: entry => [inside(entry, "box", "frame", "card")],
    views: [7],
    named: `the collection ${POSTS} (through ${FRAME})`,
  },
];

/** The card in its own table, whose values the move carries: what every other placement is beside. */
const TOP_LEVEL: Placement = {
  where: "at a collection's top level",
  fields: [placing("card", CARD)],
  data: ([only]) => ({ card: only }),
  cardsOf: entry => [entry.card],
  views: [7],
};

let instance: TestNextly | undefined;
let basePath: string;

beforeEach(async () => {
  basePath = await mkdtemp(join(tmpdir(), "nextly-inline-group-moves-"));
  // The schema dialogs apply their change, and write their migration, in development only.
  vi.stubEnv("NODE_ENV", "development");
});

afterEach(async () => {
  try {
    await instance?.destroy();
  } finally {
    instance = undefined;
    vi.unstubAllEnvs();
    await rm(basePath, { recursive: true, force: true });
  }
});

/** A database holding the card as `fields`, placed as `placement` says, and one entry. */
async function seeded(
  dialect: TestDialect,
  placement: Placement,
  fields: Field[],
  from: readonly string[]
): Promise<TestNextly> {
  const t = await createTestNextly({
    dialect,
    basePath,
    db: DB,
    localization: LOCALIZATION,
  });
  instance = t;
  const create = (slug: string, made: Field[]) =>
    dispatchComponents(
      "createComponent",
      {},
      {
        slug,
        label: slug,
        fields: made,
        ...(placement.localized === undefined ? {} : { localized: true }),
      }
    );
  await create(CARD, fields);
  if (placement.frame !== undefined) await create(FRAME, placement.frame);
  const data = placement.data(placement.views.map(views => card(from, views)));
  if (placement.host === "single") {
    await dispatchSingles(
      "createSingle",
      {},
      { slug: HOME, label: "Home", fields: placement.fields }
    );
    await t.nextly.updateSingle({
      slug: HOME as never,
      data: { ...data, _overwrite: true },
      overrideAccess: true,
    });
    return t;
  }
  await t.getService("collectionService").createCollection(
    {
      name: POSTS,
      label: "Post",
      fields: placement.fields,
      ...(placement.localized === undefined ? {} : { localized: true }),
    } as Parameters<CollectionService["createCollection"]>[0],
    {}
  );
  await t.nextly.create({
    collection: POSTS as never,
    data: { title: "One", slug: "one", ...data } as never,
  });
  return t;
}

type Move = { from: string[]; to: string[] };

/**
 * The card's schema dialog save of `fields` with the move it makes, if any, or its review: what it
 * was refused with, or nothing where it went ahead.
 */
async function send(
  t: TestNextly,
  to: "applyComponentSchemaChanges" | "previewComponentSchemaChanges",
  fields: Field[],
  move?: Move
): Promise<unknown> {
  const { schemaVersion } = await t
    .getService("fieldGroupRegistryService")
    .getComponent(CARD);
  try {
    await dispatchComponents(
      to,
      { slug: CARD },
      {
        fields,
        confirmed: true,
        schemaVersion,
        ...(move === undefined ? {} : { hints: { moves: [move] } }),
      }
    );
    return undefined;
  } catch (error) {
    return error;
  } finally {
    clearRegistryRowCache();
  }
}

/** The refusal of `move` while `named` holds the card, whole. */
const refusalNaming = (named: string, move: Move): unknown => ({
  errors: [
    {
      path: move.to.join("."),
      code: "FIELD_MOVE_REFUSED",
      message: `views cannot be moved: the field group ${CARD} is placed inside a group or repeater in ${named}, whose stored values this move would not carry. This is not available yet.`,
    },
  ],
});

const publicDataOf = (error: unknown): unknown =>
  NextlyError.is(error) ? error.publicData : error;

/** Each card's `views` at `path`, as the app reads the entry; null where it reads none. */
async function viewsAt(
  t: TestNextly,
  placement: Placement,
  path: readonly string[]
): Promise<unknown[]> {
  const read = async (): Promise<Values> => {
    if (placement.host === "single") {
      return (await t.nextly.findSingle({
        slug: HOME as never,
        overrideAccess: true,
      })) as Values;
    }
    const { items } = await t.nextly.find({
      collection: POSTS as never,
      limit: 10,
    } as never);
    expect(items).toHaveLength(1);
    return items[0] as Values;
  };
  return placement
    .cardsOf(await read())
    .map(each => inside(each, ...path) ?? null);
}

const run = <T>(t: TestNextly, statement: string) =>
  (t.adapter as unknown as DrizzleAdapter).executeQuery(
    statement
  ) as unknown as Promise<T[]>;

/** Everything a refused save leaves as it was: tables, rows, registry rows and migrations. */
const stateOf = (t: TestNextly, dialect: TestDialect) =>
  databaseState({
    run: <T>(statement: string) => run<T>(t, statement),
    dialect,
    tablePrefixes: TABLE_PREFIXES,
    registries: [
      { table: "dynamic_collections", slugs: [POSTS] },
      { table: "dynamic_singles", slugs: [HOME] },
      { table: MIGRATION_TARGET.registryTable, slugs: [CARD, FRAME] },
    ],
    migrations: join(basePath, "migrations"),
    definitionFile: join(basePath, "ui-schema.json"),
  });

/** The values archived as a field leaves translation; none before the archive's table is made. */
async function archivedValues(t: TestNextly): Promise<number> {
  try {
    const [row] = await run<{ count: number | string }>(
      t,
      "SELECT COUNT(*) AS count FROM nextly_i18n_archive"
    );
    return Number(row?.count ?? 0);
  } catch {
    return 0;
  }
}

const CASES = HELD.flatMap(placement =>
  MOVES.map(move => ({ ...move, placement, where: placement.where }))
);

describe.each(getConfiguredTestDialects())(
  "a field moved within a field group's own definition (%s)",
  dialect => {
    it.each(MOVES)(
      "$way, the field group at a collection's top level: the value is read at its new place",
      async ({ before, after, from, to }) => {
        const t = await seeded(dialect, TOP_LEVEL, before, from);
        expect(await viewsAt(t, TOP_LEVEL, from)).toEqual(TOP_LEVEL.views);

        expect(
          await send(t, "applyComponentSchemaChanges", after, { from, to })
        ).toBeUndefined();

        expect(await viewsAt(t, TOP_LEVEL, to)).toEqual(TOP_LEVEL.views);
      }
    );

    it.each(CASES)(
      "$way, the field group $where: refused in the review and the save, nothing changed",
      async ({ before, after, from, to, placement }) => {
        const t = await seeded(dialect, placement, before, from);
        // Stored inside the container's JSON, and read from there, before the save.
        expect(await viewsAt(t, placement, from)).toEqual(placement.views);
        const start = await stateOf(t, dialect);
        const refusal = refusalNaming(placement.named, { from, to });

        expect(
          publicDataOf(
            await send(t, "previewComponentSchemaChanges", after, { from, to })
          )
        ).toEqual(refusal);
        expect(
          publicDataOf(
            await send(t, "applyComponentSchemaChanges", after, { from, to })
          )
        ).toEqual(refusal);

        expect(await stateOf(t, dialect)).toEqual(start);
        expect(await viewsAt(t, placement, from)).toEqual(placement.views);
      }
    );

    it("into a group with no name, the field group inside a collection's group: saved, the value read where it was", async () => {
      const [placement] = HELD;
      const t = await seeded(dialect, placement, ROW, ["views"]);
      const laidOut: Field[] = [
        { type: "group", fields: [VIEWS] },
        ...ROW.slice(1),
      ];
      const kept: Move = { from: ["views"], to: ["views"] };

      expect(
        await send(t, "previewComponentSchemaChanges", laidOut, kept)
      ).toBeUndefined();
      expect(
        await send(t, "applyComponentSchemaChanges", laidOut, kept)
      ).toBeUndefined();

      expect(await viewsAt(t, placement, ["views"])).toEqual(placement.views);
    });

    // One column of the field group's own table, but two keys of the container's JSON.
    it("from a group to the same group spelled another way, inside a collection's group: refused", async () => {
      const [placement] = HELD;
      const spelled = (name: string): Field[] => [
        holder("group", name, [VIEWS]),
        number("rank"),
      ];
      const t = await seeded(
        dialect,
        {
          ...placement,
          data: () => ({ box: { card: { seoMeta: { views: 7 } } } }),
        },
        spelled("seoMeta"),
        ["seoMeta", "views"]
      );
      const move: Move = {
        from: ["seoMeta", "views"],
        to: ["seo_meta", "views"],
      };
      const start = await stateOf(t, dialect);

      expect(
        publicDataOf(
          await send(
            t,
            "applyComponentSchemaChanges",
            spelled("seo_meta"),
            move
          )
        )
      ).toEqual(refusalNaming(placement.named, move));
      expect(await stateOf(t, dialect)).toEqual(start);
    });

    it("beside a text leaving translation, whose values the save would archive: refused before any is", async () => {
      const [placement] = HELD;
      const label = (localized: boolean): Field => ({
        name: "label",
        type: "text",
        localized,
      });
      // Placed at the top level too, so the field group's own table holds a text to archive: the
      // other language's, as the default one becomes the shared value.
      const both: Placement = {
        ...placement,
        localized: true,
        fields: [...placement.fields, placing("own", CARD)],
        data: cards => ({
          ...placement.data(cards),
          own: { ...cards[0], label: "Hello" },
        }),
      };
      const t = await seeded(dialect, both, [label(true), ...ROW], ["views"]);
      const { items } = await t.nextly.find({
        collection: POSTS as never,
        limit: 1,
      } as never);
      await t.nextly.update({
        collection: POSTS as never,
        id: String((items[0] as Values).id),
        locale: "es",
        data: { own: { label: "Hola" }, _overwrite: true },
      } as never);
      const start = await stateOf(t, dialect);
      const archived = await archivedValues(t);
      const move: Move = { from: ["views"], to: ["meta", "views"] };

      expect(
        publicDataOf(
          await send(
            t,
            "applyComponentSchemaChanges",
            [label(false), ...META],
            move
          )
        )
      ).toEqual(refusalNaming(placement.named, move));

      expect(await archivedValues(t)).toBe(archived);
      expect(await stateOf(t, dialect)).toEqual(start);
    });

    // What an earlier release's save of such a move left: the definition names the new place, and
    // the container's JSON still holds the value at the old one.
    it("reads a value left at the old place again once the field is deleted and added back there", async () => {
      const [placement] = HELD;
      const t = await seeded(dialect, placement, META, ["meta", "views"]);
      const left = JSON.stringify(placement.data([card(["views"], 7)]).box);
      await run(t, `UPDATE dc_${POSTS} SET box = '${left}'`);
      expect(await viewsAt(t, placement, ["meta", "views"])).toEqual([null]);

      expect(await send(t, "applyComponentSchemaChanges", ROW)).toBeUndefined();

      expect(await viewsAt(t, placement, ["views"])).toEqual([7]);
      const { fields } = await t
        .getService("fieldGroupRegistryService")
        .getComponent(CARD);
      expect(fields).toEqual(ROW);
    });
  }
);
