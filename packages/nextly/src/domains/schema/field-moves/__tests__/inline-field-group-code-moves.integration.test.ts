/**
 * A field moved into, out of or between the groups of a code-defined field group, with
 * `nextly migrate:create --accept-moves`, where the field group is placed inside a group or a
 * repeater. Those placements hold the field group's values in the container's JSON, which the
 * statements written for the field group's own table never reach, so `migrate:create` refuses the
 * move, naming who holds the field group, and writes no file. Placed at the collection's top level,
 * its values are that table's rows: the move is carried, and the value read at its new place.
 *
 * Each run owns its database, reached by the commands through `DATABASE_URL` as an app's would: a
 * file on SQLite, a scratch database on the servers.
 */
import { mkdirSync, mkdtempSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import type { DrizzleAdapter } from "@nextlyhq/adapter-drizzle";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { createScratchDatabase } from "../../../../__tests__/helpers/fresh-database";
import { perLanguageStorageSuite } from "../../../../__tests__/storage-layout";
import { runMigrate } from "../../../../cli/commands/migrate";
import { runMigrateCreate } from "../../../../cli/commands/migrate-create";
import type { CommandContext } from "../../../../cli/program";
import { createLogger } from "../../../../cli/utils/logger";
import {
  defineCollection,
  defineConfig,
  defineFieldGroup,
  defineSingle,
  fieldGroup,
  group,
  number,
  repeater,
} from "../../../../config";
import { createAdapter } from "../../../../database/factory";
import { clearServices, shutdownServices } from "../../../../di/register";
import {
  createTestNextly,
  getConfiguredTestDialects,
  type TestDialect,
  type TestNextly,
} from "../../../../plugins/test-nextly";
import { _resetEnvCache } from "../../../../shared/lib/env";
import { setNonInteractive } from "../../migrate/can-prompt";

perLanguageStorageSuite();

/** The configuration the commands load, set by each step before it runs them. */
const loaded = vi.hoisted(() => ({ config: undefined as unknown }));
vi.mock("../../../../cli/utils/config-loader", async importOriginal => ({
  ...(await importOriginal<
    typeof import("../../../../cli/utils/config-loader")
  >()),
  loadConfig: async () => ({ config: loaded.config, dependencies: [] }),
}));

const CARD = "ifc_card";
const POSTS = "ifc_posts";
const HOME = "ifc_home";

type Values = Record<string, unknown>;
/** Where the card's `views` is: on its row, or in its group `meta` or `stats`. */
type At = "row" | "meta" | "stats";
type Where =
  | "collection's top level"
  | "collection's group"
  | "collection's repeater"
  | "Single's group";

function definitions(where: Where, at: At) {
  const views = number({ name: "views" });
  const card = fieldGroup({ name: "card", component: CARD });
  return {
    fieldGroups: [
      defineFieldGroup({
        slug: CARD,
        fields: [
          number({ name: "total" }),
          ...(at === "row" ? [views] : []),
          group({
            name: "meta",
            fields: [
              number({ name: "rank" }),
              ...(at === "meta" ? [views] : []),
            ],
          }),
          group({
            name: "stats",
            fields: [
              number({ name: "low" }),
              ...(at === "stats" ? [views] : []),
            ],
          }),
        ],
      }),
    ],
    collections: [
      defineCollection({
        slug: POSTS,
        fields: [
          where === "collection's group"
            ? group({ name: "box", fields: [card] })
            : where === "collection's repeater"
              ? repeater({ name: "box", fields: [card] })
              : where === "Single's group"
                ? number({ name: "plain" })
                : card,
        ],
      }),
    ],
    ...(where === "Single's group"
      ? {
          singles: [
            defineSingle({
              slug: HOME,
              fields: [group({ name: "box", fields: [card] })],
            }),
          ],
        }
      : {}),
  };
}

let dir: string;
let closers: Array<() => Promise<void>> = [];

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "nextly-inline-code-moves-"));
  mkdirSync(join(dir, "migrations"));
});

afterEach(async () => {
  await shutdownServices().catch(() => {});
  for (const close of closers.splice(0)) await close();
  vi.unstubAllEnvs();
  _resetEnvCache();
  setNonInteractive(false);
  rmSync(dir, { recursive: true, force: true });
});

/** A database of this test's own, which the commands reach through `DATABASE_URL`. */
async function openDatabase(dialect: TestDialect): Promise<string> {
  let url = `file:${join(dir, "app.db")}`;
  if (dialect !== "sqlite") {
    const scratch = await createScratchDatabase(dialect, "nextly_ifc_moves");
    url = scratch.url;
    closers.push(() => scratch.drop());
  }
  vi.stubEnv("DB_DIALECT", dialect);
  vi.stubEnv("DATABASE_URL", url);
  _resetEnvCache();
  return url;
}

/** Start the app over the database at `url` with the config the commands last loaded. */
async function start(
  dialect: TestDialect,
  url: string,
  config: ReturnType<typeof definitions>
): Promise<TestNextly> {
  await shutdownServices().catch(() => {});
  clearServices();
  const adapter = (await createAdapter({
    type: dialect,
    url,
  } as Parameters<typeof createAdapter>[0])) as unknown as DrizzleAdapter;
  closers.unshift(() => adapter.disconnect().catch(() => {}));
  return createTestNextly({ adapter: adapter as never, ...config } as never);
}

/** Runs a command over `config`: whether it ended well, and everything it said. */
async function running(
  config: ReturnType<typeof definitions>,
  run: (context: CommandContext) => Promise<void>
): Promise<{ ok: boolean; said: string }> {
  loaded.config = defineConfig({
    ...config,
    db: { migrationsDir: "./migrations" },
  } as never);
  setNonInteractive(true);
  const said: string[] = [];
  const capture = (message: unknown) => {
    said.push(String(message));
    return true;
  };
  const spies = [
    vi.spyOn(process.stderr, "write").mockImplementation(capture),
    vi.spyOn(console, "error").mockImplementation(capture),
    vi.spyOn(process, "exit").mockImplementation(code => {
      throw new Error(`exit ${String(code)}`);
    }),
  ];
  try {
    await run({
      logger: {
        ...createLogger({ quiet: true }),
        info: capture,
        warn: capture,
        success: capture,
        error: capture,
      },
      options: {},
      cwd: dir,
    } as unknown as CommandContext);
    return { ok: true, said: said.join("\n") };
  } catch (error) {
    said.push(
      String(error),
      JSON.stringify((error as { publicData?: unknown }).publicData ?? null)
    );
    return { ok: false, said: said.join("\n") };
  } finally {
    for (const spy of spies) spy.mockRestore();
  }
}

const create = (name: string, config: ReturnType<typeof definitions>) =>
  running(config, context =>
    runMigrateCreate(
      name,
      { cwd: dir, acceptDataLoss: true, acceptMoves: true },
      context
    )
  );
const migrate = (config: ReturnType<typeof definitions>) =>
  running(config, context =>
    runMigrate({ cwd: dir, acceptDataLoss: true }, context)
  );
const files = () => readdirSync(join(dir, "migrations")).sort();

const pathOf = (at: At): string[] => (at === "row" ? ["views"] : [at, "views"]);

const MOVES = [
  { way: "into a group", from: "row", to: "meta" },
  { way: "out of a group", from: "meta", to: "row" },
  { way: "from one group to another", from: "meta", to: "stats" },
] as const;

/** A card holding 7 at `at`. */
const cardAt = (at: At): Values => ({
  total: 2,
  ...(at === "row" ? { views: 7 } : {}),
  meta: { rank: 1, ...(at === "meta" ? { views: 7 } : {}) },
  stats: { low: 3, ...(at === "stats" ? { views: 7 } : {}) },
});

/** Creates the tables `before` declares through the commands, as a project's first migration. */
async function firstMigration(
  before: ReturnType<typeof definitions>
): Promise<void> {
  const made = await create("init", before);
  expect(made.ok, made.said).toBe(true);
  const built = await migrate(before);
  expect(built.ok, built.said).toBe(true);
}

describe.each(getConfiguredTestDialects())(
  "a code-defined field group's field moved with nextly migrate:create (%s)",
  dialect => {
    it.each(MOVES)(
      "$way, the field group at a collection's top level: the value is read at its new place",
      async ({ from, to }) => {
        const where = "collection's top level";
        const url = await openDatabase(dialect);
        const before = definitions(where, from);
        await firstMigration(before);
        const first = await start(dialect, url, before);
        await first.nextly.create({
          collection: POSTS as never,
          data: { title: "One", slug: "one", card: cardAt(from) } as never,
        });

        const after = definitions(where, to);
        const moved = await create("move", after);
        expect(moved.ok, moved.said).toBe(true);
        const applied = await migrate(after);
        expect(applied.ok, applied.said).toBe(true);

        const second = await start(dialect, url, after);
        const { items } = await second.nextly.find({
          collection: POSTS as never,
          limit: 5,
        } as never);
        expect(items).toEqual([
          expect.objectContaining({
            card: expect.objectContaining(
              to === "row"
                ? { views: 7 }
                : { [to]: expect.objectContaining({ views: 7 }) }
            ),
          }),
        ]);
      }
    );

    it.each(
      (
        [
          ["collection's group", `the collection ${POSTS}`],
          ["collection's repeater", `the collection ${POSTS}`],
          ["Single's group", `the Single ${HOME}`],
        ] as const
      ).flatMap(([where, named]) =>
        MOVES.map(move => ({ where, named, ...move }))
      )
    )(
      "$way, the field group in a $where: refused naming it, no file written",
      async ({ where, named, from, to }) => {
        await openDatabase(dialect);
        await firstMigration(definitions(where, from));
        const written = files();

        const moved = await create("move", definitions(where, to));

        expect(moved.ok, moved.said).toBe(false);
        expect(moved.said).toContain(
          `${pathOf(to).join(".")}: views cannot be moved: the field group ${CARD} is placed inside a group or repeater in ${named}, whose stored values this move would not carry. This is not available yet. To write it as a delete at the old place`
        );
        expect(files()).toEqual(written);
      }
    );
  }
);
