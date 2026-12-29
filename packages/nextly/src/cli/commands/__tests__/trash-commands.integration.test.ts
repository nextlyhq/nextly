/**
 * `nextly trash list`, `restore` and `empty`, run as the CLI runs them: each
 * starts the application from the project's configuration on the database
 * its environment names, and stops it when done. Each acts as the person the
 * command line's gate settles at its first connection (the local owner),
 * held to the checks REST makes, never as trusted code.
 *
 * - `list` names the deleted entry, its collection and when it leaves, 20 at
 *   a time unless `--limit` says otherwise, with the next page's command
 *   (`--after <cursor>`) where there is one.
 * - `restore` brings it back; where its slug was taken since, it writes
 *   nothing, names the slug, says to free it, and exits 1; once the slug is
 *   free it restores.
 * - `empty` removes it for good, without asking, on this machine.
 * - A person who may read one collection lists only its entries; one who
 *   holds no `restore-<slug>` or `empty-<slug>` is refused naming it, with
 *   exit 2 and nothing changed; an entry of a collection they may not read
 *   is answered as not in the trash.
 * - From code that isn't the database's: `list` changes no table; `restore`
 *   and `empty` refuse with exit 2, naming the fields, only where a collection they
 *   would change differs, one whose entry the deletion took with it included, or a field group
 *   such a collection uses, and never write a definition. Each acts on the very records it
 *   compared: what is deleted after that comparison stays in the trash.
 *
 * @module cli/commands/__tests__/trash-commands.integration.test
 */
process.env.NEXTLY_SECRET =
  process.env.NEXTLY_SECRET ??
  "test-secret-must-be-at-least-32-characters-long!!";

import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  onTestFinished,
  vi,
} from "vitest";

/**
 * What the config file says, as `loadConfig` returns it: `appConfig` as the
 * app wrote it, and `config` with the plugins' collections already folded in.
 */
const loaded = vi.hoisted(() => ({
  config: undefined as unknown,
  appConfig: undefined as unknown,
  projectRoot: "",
}));
vi.mock("../../utils/config-loader", async importOriginal => ({
  ...(await importOriginal<typeof import("../../utils/config-loader")>()),
  // As the loader answers: `appConfig` as the app wrote it, which a command
  // starting the runtime boots from, and the folded `config`.
  loadConfig: async () => ({
    config: loaded.config,
    appConfig: loaded.appConfig,
    pluginConsent: NO_PLUGIN_CONSENT,
    configPath: "/virtual/nextly.config.ts",
    projectRoot: loaded.projectRoot,
    dependencies: [],
  }),
}));

/** The record of who the command line acts as, in a folder of the test's own. */
const record = vi.hoisted(() => ({ folder: "" }));
vi.mock("../../local-owner/choice-store", async importOriginal => ({
  ...(await importOriginal<typeof import("../../local-owner/choice-store")>()),
  localOwnersFolder: () => record.folder,
}));

/**
 * The run's database, as its line reads it from the environment, on this
 * machine: the test's databases are, and a run with no line read would not be
 * held by the gate at all.
 */
vi.mock("../../environment", async importOriginal => {
  const actual = await importOriginal<typeof import("../../environment")>();
  const { databaseIn } = await import("../../local-owner/choice-store");
  return {
    ...actual,
    runDatabaseTarget: () => ({
      ...databaseIn(process.cwd()),
      place: "local" as const,
    }),
  };
});

/** What happens on the site right after a command compared its collections with the code. */
const afterComparing = vi.hoisted(() => ({
  run: undefined as (() => Promise<void>) | undefined,
}));
vi.mock("../media-reindex-definitions", async importOriginal => {
  const actual =
    await importOriginal<typeof import("../media-reindex-definitions")>();
  return {
    ...actual,
    assertCodeDescribesCollections: async (
      ...args: Parameters<typeof actual.assertCodeDescribesCollections>
    ) => {
      await actual.assertCodeDescribesCollections(...args);
      await afterComparing.run?.();
    },
  };
});

import { createScratchDatabase } from "../../../__tests__/helpers/fresh-database";
import type { FieldConfig } from "../../../collections/fields/types";
import {
  defineCollection,
  defineConfig,
  defineFieldGroup,
  fieldGroup,
  text,
} from "../../../config";
import { getService } from "../../../di/service-access";
import { Nextly } from "../../../direct-api/nextly";
import {
  giveRole,
  role,
} from "../../../domains/workflows/__tests__/helpers/step-harness";
import { getNextly } from "../../../init";
import { NO_PLUGIN_CONSENT } from "../../../plugins/plugin-consent";
import { definePlugin } from "../../../plugins/plugin-context";
import { describeEachDialect } from "../../../plugins/__tests__/helpers/dialect-matrix";
import type { TestNextly } from "../../../plugins/test-nextly";
import type {
  DeletedWithMember,
  TrashedEntry,
} from "../../../schemas/trash/types";
import { TRASH_TABLE } from "../../../schemas/trash/table-name";
import { _resetEnvCache } from "../../../shared/lib/env";
import { commandAt } from "../../__tests__/helpers/answer-only-invocations";
import {
  account,
  makeSuperAdmin,
  minute,
} from "../../__tests__/helpers/local-people";
import type { CommandContext } from "../../context";
import {
  databaseIn,
  LOCAL_OWNERS_FOLDER,
  ownerKey,
  writeOwnerChoice,
} from "../../local-owner/choice-store";
import { beginLocalOwnerRun } from "../../local-owner/setup-only";
import { createProgram } from "../../program";
import type { Logger } from "../../utils/logger";
import { createLogger } from "../../utils/logger";
import { runDbSync } from "../db-sync";
import {
  runTrashEmptyCommand,
  runTrashListCommand,
  runTrashRestoreCommand,
  trashEmptyAction,
  trashListAction,
  trashRestoreAction,
} from "../trash";

import { changedTables, wholeDatabase } from "./helpers/whole-database";

const POSTS = "clitrash_posts";
const NOTES = "clitrash_plugin_notes";

const notesCollection = defineCollection({
  slug: NOTES,
  fields: [text({ name: "title" })],
});

/**
 * A plugin contributing a collection: booting from a config that already
 * holds it would fold it a second time and refuse the slug as a duplicate.
 */
const notesPlugin = definePlugin({
  name: "clitrash-notes",
  version: "1.0.0",
  nextly: ">=0.0.1",
  contributes: { collections: [notesCollection] },
});

/** The pages hold the first field group, which holds the second; no collection holds the third. */
const PAGES = "clitrash_pages";
const SEO = "clitrash_seo";
const CARD = "clitrash_card";
const UNUSED = "clitrash_unused";

const POST_FIELDS = [
  text({ name: "title" }),
  text({ name: "slug", unique: true }),
];

/**
 * The project's code: the posts with `posts`, and each field group named in
 * `extra` with one more field than the site's.
 */
function projectWith(posts: FieldConfig[], extra: readonly string[] = []) {
  const more = (slug: string) =>
    extra.includes(slug) ? [text({ name: "laptop_only" })] : [];
  return defineConfig({
    plugins: [notesPlugin],
    collections: [
      defineCollection({ slug: POSTS, fields: posts }),
      defineCollection({
        slug: PAGES,
        fields: [
          text({ name: "title" }),
          fieldGroup({ name: "seo", component: SEO }),
        ],
      }),
    ],
    fieldGroups: [
      defineFieldGroup({
        slug: SEO,
        fields: [
          text({ name: "summary" }),
          fieldGroup({ name: "card", component: CARD }),
          ...more(SEO),
        ],
      }),
      defineFieldGroup({
        slug: CARD,
        fields: [text({ name: "headline" }), ...more(CARD)],
      }),
      defineFieldGroup({
        slug: UNUSED,
        fields: [text({ name: "headline" }), ...more(UNUSED)],
      }),
    ],
  });
}

const config = projectWith(POST_FIELDS);

/** A context whose logger keeps every line, by kind. */
function contextKeeping(said: string[]): CommandContext {
  const keep =
    (kind: string) =>
    (message: string): void => {
      said.push(`${kind}: ${message}`);
    };
  const logger = {
    debug: () => {},
    info: keep("info"),
    warn: keep("warn"),
    error: keep("error"),
    success: keep("success"),
    newline: () => {},
    divider: () => {},
    header: keep("header"),
    item: keep("item"),
    keyValue: () => {},
    table: (_headers: string[], rows: (string | number | boolean)[][]) => {
      for (const row of rows) said.push(`row: ${row.join(" | ")}`);
    },
    spinner: () => ({ stop: () => {} }),
    setOptions: () => {},
    getOptions: () => ({}),
  } as unknown as Logger;
  return { logger, options: {}, cwd: process.cwd() };
}

/** The rows a list printed. */
const rowsOf = (said: readonly string[]) =>
  said.filter(line => line.startsWith("row: "));

/**
 * Run `work` on the application, then stop it: through the Direct API as
 * trusted code, as the test's own setup and checks are, never as a person.
 */
async function onTheSite<T>(work: (nextly: Nextly) => Promise<T>): Promise<T> {
  const started = await getNextly({ config } as never);
  try {
    return await work(new Nextly({ overrideAccess: true }));
  } finally {
    await (started as unknown as { shutdown: () => Promise<void> }).shutdown();
  }
}

/**
 * The application as the people helpers take it: its adapter and its Direct
 * API, while it is started.
 */
function harnessOf(nextly: Nextly): TestNextly {
  return { adapter: getService("adapter"), nextly } as unknown as TestNextly;
}

/** Begins the run of `nextly trash <verb>` as the program begins each run. */
function begin(verb: "list" | "restore" | "empty") {
  const command = commandAt(createProgram(), ["trash", verb]);
  beginLocalOwnerRun(command, {});
  return command;
}

/** An entry of `collection`, made then deleted by trusted code; its id. */
async function trashed(collection: string, title: string): Promise<string> {
  return onTheSite(async nextly => {
    const made = await nextly.create({ collection, data: { title } });
    const id = String(made.item.id);
    await nextly.delete({ collection, id });
    return id;
  });
}

/** `process.exit`, stopped: the test's run ends where the command's would. */
class Exited extends Error {
  constructor(readonly code: number | undefined) {
    super(`process.exit(${String(code)})`);
  }
}

/** How a command's action ended: its exit code and what it printed. */
async function ending(
  action: () => Promise<void>
): Promise<{ code: number | undefined; printed: string }> {
  const printed: string[] = [];
  const keep = (...args: unknown[]) => {
    printed.push(args.map(String).join(" "));
  };
  const spies = [
    vi.spyOn(console, "error").mockImplementation(keep),
    vi.spyOn(console, "log").mockImplementation(keep),
    vi.spyOn(process, "exit").mockImplementation(code => {
      throw new Exited(typeof code === "number" ? code : undefined);
    }),
  ];
  try {
    await action();
    return { code: undefined, printed: printed.join("\n") };
  } catch (error) {
    if (!(error instanceof Exited)) throw error;
    return { code: error.code, printed: printed.join("\n") };
  } finally {
    for (const spy of spies) spy.mockRestore();
  }
}

describeEachDialect("nextly trash list, restore and empty", dialect => {
  let dir: string;
  let drop: () => Promise<void>;

  beforeEach(async () => {
    dir = mkdtempSync(join(tmpdir(), "nextly-trash-cli-"));
    record.folder = join(dir, "settings", LOCAL_OWNERS_FOLDER);
    let url = `file:${join(dir, "test.db")}`;
    drop = async () => {};
    if (dialect !== "sqlite") {
      const scratch = await createScratchDatabase(dialect, "nextly_trash_cli");
      url = scratch.url;
      drop = scratch.drop;
    }
    vi.stubEnv("DB_DIALECT", dialect);
    vi.stubEnv("DATABASE_URL", url);
    _resetEnvCache();
    vi.spyOn(process, "cwd").mockReturnValue(dir);
    loaded.appConfig = config;
    loaded.projectRoot = dir;
    // As the loader folds it: the plugin's collection already among the
    // collections, which a boot must not fold a second time.
    loaded.config = {
      ...config,
      collections: [...(config.collections ?? []), notesCollection],
    };
    // The collection's table, as `nextly db:sync` makes it on a development
    // database, before the application starts on it: its own run, as the
    // program begins one, so no earlier test's run is held at its connection.
    beginLocalOwnerRun(commandAt(createProgram(), ["db:sync"]), {});
    await runDbSync(
      { cwd: dir, autoSync: true } as Parameters<typeof runDbSync>[0],
      {
        logger: createLogger({ quiet: true }),
        options: {},
        cwd: dir,
      } as CommandContext
    );
    // The first administrator, whom the command line acts as unless another
    // person is chosen for this project and database.
    await onTheSite(async nextly => {
      const t = harnessOf(nextly);
      await account(t, "ada", "Ada", minute(1));
      await makeSuperAdmin(t, "ada");
    });
  }, 120_000);

  afterEach(async () => {
    vi.restoreAllMocks();
    try {
      await drop();
    } finally {
      vi.unstubAllEnvs();
      _resetEnvCache();
      process.exitCode = undefined;
      rmSync(dir, { recursive: true, force: true });
    }
  }, 60_000);

  it("lists, restores (refusing a taken slug until it is free) and empties", async () => {
    let other = "";
    const id = await onTheSite(async nextly => {
      const made = await nextly.create({
        collection: POSTS,
        data: { title: "From the CLI", slug: "cli" },
      });
      const madeId = String(made.item.id);
      await nextly.delete({ collection: POSTS, id: madeId });
      // Another entry takes its slug while it is in the trash.
      const took = await nextly.create({
        collection: POSTS,
        data: { title: "Took the slug", slug: "cli" },
      });
      return { madeId, tookId: String(took.item.id) };
    }).then(({ madeId, tookId }) => {
      other = tookId;
      return madeId;
    });

    const listed: string[] = [];
    begin("list");
    await runTrashListCommand({}, contextKeeping(listed));
    expect(listed.find(line => line.startsWith("row: "))).toContain(
      `${id} | ${POSTS} | From the CLI`
    );

    // Nothing is written, the slug is named with how to free it, exit 1.
    const refused: string[] = [];
    begin("restore");
    await runTrashRestoreCommand(id, {}, contextKeeping(refused));
    expect(process.exitCode).toBe(1);
    expect(refused).toContain('warn: slug: "cli" is taken by another entry');
    expect(refused.join("\n")).toContain("Free each value named");
    process.exitCode = undefined;

    // The slug is freed on the entry that took it.
    await onTheSite(nextly =>
      nextly.update({
        collection: POSTS,
        id: other,
        data: { slug: "cli-taken", _overwrite: true },
      } as never)
    );
    const restored: string[] = [];
    begin("restore");
    await runTrashRestoreCommand(id, {}, contextKeeping(restored));
    expect(process.exitCode).toBeUndefined();
    expect(restored.some(line => line.startsWith("success: Restored"))).toBe(
      true
    );
    const back = await onTheSite(nextly =>
      nextly.findByID({ collection: POSTS, id })
    );
    expect(back).toMatchObject({ title: "From the CLI", slug: "cli" });

    await onTheSite(nextly => nextly.delete({ collection: POSTS, id }));
    // A dry run names what it would do, and does nothing.
    const wouldRestore: string[] = [];
    begin("restore");
    await runTrashRestoreCommand(
      id,
      { dryRun: true },
      contextKeeping(wouldRestore)
    );
    expect(wouldRestore).toContain(
      `info: Would restore ${POSTS} entry ${id} "From the CLI"`
    );
    const wouldEmpty: string[] = [];
    begin("empty");
    await runTrashEmptyCommand({ dryRun: true }, contextKeeping(wouldEmpty));
    expect(wouldEmpty).toContain(
      `info: Would remove ${POSTS} entry ${id} "From the CLI" for good`
    );
    const stillThere: string[] = [];
    begin("list");
    await runTrashListCommand({}, contextKeeping(stillThere));
    expect(stillThere.find(line => line.startsWith("row: "))).toContain(id);

    const emptied: string[] = [];
    begin("empty");
    await runTrashEmptyCommand({}, contextKeeping(emptied));
    expect(emptied).toContain("success: Removed 1 entry for good.");
    const after: string[] = [];
    begin("list");
    await runTrashListCommand({}, contextKeeping(after));
    expect(after).toContain("info: The trash is empty.");
  }, 120_000);

  it("pages the list after the cursor the page before gave", async () => {
    const ids = [
      await trashed(POSTS, "First"),
      await trashed(POSTS, "Second"),
      await trashed(POSTS, "Third"),
    ];

    const first: string[] = [];
    begin("list");
    await runTrashListCommand({ limit: "2" }, contextKeeping(first));
    expect(rowsOf(first)).toHaveLength(2);
    const next = first.join("\n").match(/--after (\S+?)`/)?.[1];
    expect(first.join("\n")).toContain(
      `2 of 3. Next page: \`nextly trash list --limit 2 --after ${String(next)}\``
    );

    const second: string[] = [];
    begin("list");
    await runTrashListCommand(
      { limit: "2", after: next },
      contextKeeping(second)
    );
    expect(rowsOf(second)).toHaveLength(1);
    expect(second.join("\n")).not.toContain("Next page");

    // The two pages are the whole list, in its own order: every entry once,
    // none repeated or skipped. Entries trashed in the same millisecond are
    // ordered by id, so the order is the list's, not the order of deletion.
    const whole: string[] = [];
    begin("list");
    await runTrashListCommand({}, contextKeeping(whole));
    const idsOf = (rows: readonly string[]) =>
      rows.map(row => row.slice("row: ".length).split(" | ")[0]);
    expect(idsOf(rowsOf(whole))).toHaveLength(3);
    expect(idsOf([...rowsOf(first), ...rowsOf(second)])).toEqual(
      idsOf(rowsOf(whole))
    );
    expect(idsOf(rowsOf(whole)).sort()).toEqual([...ids].sort());
  }, 120_000);

  it("holds a person to what REST would let them see, restore and empty", async () => {
    const post = await trashed(POSTS, "Ed may read this");
    const note = await trashed(NOTES, "Ed may not read this");
    // Ed may read the posts, and nothing else: no `restore-` or `empty-`.
    await onTheSite(async nextly => {
      const t = harnessOf(nextly);
      await account(t, "ed", "Ed", minute(2));
      await giveRole(t, "ed", await role(t, "posts-reader", [["read", POSTS]]));
    });
    // The command line acts as Ed on this project and database.
    await writeOwnerChoice(
      record.folder,
      await ownerKey(dir, databaseIn(dir)),
      {
        userId: "ed",
        email: "ed@example.test",
      }
    );

    // The list shows only the collection Ed may read.
    const listed: string[] = [];
    begin("list");
    await runTrashListCommand({}, contextKeeping(listed));
    expect(rowsOf(listed)).toHaveLength(1);
    expect(rowsOf(listed)[0]).toContain(`${post} | ${POSTS}`);
    expect(listed.join("\n")).not.toContain(note);

    // A restore reads the record, then asks `restore-<slug>`: refused naming
    // it, exit 2, and nothing written.
    const restore = await ending(() =>
      trashRestoreAction(post, {}, begin("restore"))
    );
    expect(restore.code).toBe(2);
    expect(restore.printed).toContain("ACTING_PERSON_NOT_PERMITTED");
    expect(restore.printed).toContain(`\`restore-${POSTS}\``);

    // An entry of a collection Ed may not read is not in the trash, for Ed.
    const unseen = await ending(() =>
      trashRestoreAction(note, {}, begin("restore"))
    );
    expect(unseen.code).toBe(1);
    expect(unseen.printed).toContain(
      "The trash holds no deleted entry by that id"
    );

    // Emptying the posts needs `empty-<slug>`.
    const empty = await ending(() =>
      trashEmptyAction({ collection: POSTS }, begin("empty"))
    );
    expect(empty.code).toBe(2);
    expect(empty.printed).toContain(`\`empty-${POSTS}\``);

    // A dry run answers what the real run would: the same refusals, naming
    // the same permission, with exit 2.
    const wouldRestore = await ending(() =>
      trashRestoreAction(post, { dryRun: true }, begin("restore"))
    );
    expect(wouldRestore.code).toBe(2);
    expect(wouldRestore.printed).toContain(`\`restore-${POSTS}\``);
    expect(wouldRestore.printed).not.toContain("Would restore");
    const wouldEmptyPosts = await ending(() =>
      trashEmptyAction({ collection: POSTS, dryRun: true }, begin("empty"))
    );
    expect(wouldEmptyPosts.code).toBe(2);
    expect(wouldEmptyPosts.printed).toContain(`\`empty-${POSTS}\``);
    // With no collection named, the real run empties none Ed may not empty,
    // so its dry run names nothing.
    const wouldEmpty: string[] = [];
    begin("empty");
    await runTrashEmptyCommand({ dryRun: true }, contextKeeping(wouldEmpty));
    expect(wouldEmpty.join("\n")).not.toContain("Would remove");
    expect(wouldEmpty).toContain("info: Nothing would change.");

    // Both entries are still in the trash, and the post is not back.
    const still = await onTheSite(nextly => nextly.trash.list());
    expect(still.items.map(item => item.itemId).sort()).toEqual(
      [post, note].sort()
    );
    const live = await onTheSite(nextly =>
      nextly
        .find({ collection: POSTS })
        .then(found => found.items.map(item => String(item.id)))
    );
    expect(live).not.toContain(post);
  }, 120_000);

  it("dry-runs an emptying of several collections as exactly what the real run removes", async () => {
    const post = await trashed(POSTS, "Flo may empty this");
    const note = await trashed(NOTES, "Flo may only read this");
    // Flo reads both collections and may empty the posts alone.
    await onTheSite(async nextly => {
      const t = harnessOf(nextly);
      await account(t, "flo", "Flo", minute(2));
      await giveRole(
        t,
        "flo",
        await role(t, "posts-emptier", [
          ["read", POSTS],
          ["read", NOTES],
          ["empty", POSTS],
        ])
      );
    });
    await writeOwnerChoice(
      record.folder,
      await ownerKey(dir, databaseIn(dir)),
      { userId: "flo", email: "flo@example.test" }
    );

    // Flo sees both entries in the list.
    const listed: string[] = [];
    begin("list");
    await runTrashListCommand({}, contextKeeping(listed));
    expect(rowsOf(listed)).toHaveLength(2);

    // The dry run names the post alone, as the real run removes it alone.
    const wouldEmpty: string[] = [];
    begin("empty");
    await runTrashEmptyCommand({ dryRun: true }, contextKeeping(wouldEmpty));
    const would = wouldEmpty.filter(line => line.includes("Would remove"));
    expect(would).toEqual([
      `info: Would remove ${POSTS} entry ${post} "Flo may empty this" for good`,
    ]);
    const emptied: string[] = [];
    begin("empty");
    await runTrashEmptyCommand({}, contextKeeping(emptied));
    expect(emptied).toContain("success: Removed 1 entry for good.");
    const still = await onTheSite(nextly => nextly.trash.list());
    expect(still.items.map(item => item.itemId)).toEqual([note]);
  }, 120_000);

  describe("from code that isn't the database's", () => {
    /** The tables that hold the site's definitions. */
    const DEFINITIONS = /^dynamic_/;

    /** The posts' fields in the other code: one the site doesn't have, unless a row says else. */
    const LAPTOP = [
      text({ name: "title" }),
      text({ name: "slug", unique: true }),
      text({ name: "laptop_only" }),
    ];

    /** From now on the project's code is `other`. */
    function onOtherCode(other: typeof config): void {
      loaded.appConfig = other;
      loaded.config = {
        ...other,
        collections: [...(other.collections ?? []), notesCollection],
      };
    }

    /** How `action` ended and which tables it changed, from the other code. */
    async function run(
      action: () => Promise<void>,
      fields = LAPTOP,
      groups: readonly string[] = []
    ) {
      onOtherCode(projectWith(fields, groups));
      const before = await wholeDatabase(dialect);
      const { code, printed } = await ending(action);
      return {
        code,
        printed,
        changed: changedTables(before, await wholeDatabase(dialect)),
      };
    }

    const REFUSAL = `collection \`${POSTS}\`: only in the code: \`laptop_only\``;

    it("lists, and changes no table", async () => {
      const id = await trashed(POSTS, "Deleted on the site");
      const listed = await run(() => trashListAction({}, begin("list")));
      expect(listed.code, listed.printed).toBeUndefined();
      expect(listed.printed).toContain(id);
      expect(listed.changed).toEqual([]);
    }, 120_000);

    it.each([
      ["restore", {}],
      ["restore", { dryRun: true }],
      ["empty", {}],
      ["empty", { dryRun: true }],
    ] as const)(
      "refuses to %s %o entries of a collection that differs, and changes nothing",
      async (verb, options) => {
        const id = await trashed(POSTS, "Deleted on the site");
        const refused = await run(() =>
          verb === "restore"
            ? trashRestoreAction(id, options, begin(verb))
            : trashEmptyAction(options, begin(verb))
        );
        expect(refused.code).toBe(2);
        expect(refused.printed).toContain("(CODE_DIFFERS_FROM_DATABASE)");
        expect(refused.printed).toContain(REFUSAL);
        expect(refused.printed).toContain(
          "Run it from the code this database was deployed from."
        );
        expect(refused.changed).toEqual([]);
      },
      120_000
    );

    it.each([
      ["restore", {}, "uses", SEO],
      ["restore", {}, "uses through another", CARD],
      ["restore", { dryRun: true }, "uses", SEO],
      ["empty", {}, "uses", SEO],
      ["empty", {}, "uses through another", CARD],
      ["empty", { dryRun: true }, "uses", SEO],
    ] as const)(
      "refuses to %s %o entries of a collection that %s a field group that differs, and changes nothing",
      async (verb, options, _how, group) => {
        const id = await trashed(PAGES, "Deleted on the site");
        const refused = await run(
          () =>
            verb === "restore"
              ? trashRestoreAction(id, options, begin(verb))
              : trashEmptyAction(options, begin(verb)),
          POST_FIELDS,
          [group]
        );
        expect(refused.code, refused.printed).toBe(2);
        expect(refused.printed).toContain("(CODE_DIFFERS_FROM_DATABASE)");
        expect(refused.printed).toContain(
          `field group \`${group}\`: only in the code: \`laptop_only\``
        );
        expect(refused.changed).toEqual([]);
      },
      120_000
    );

    it.each(["restore", "empty"] as const)(
      "lets %s run where only a field group the collection does not use differs",
      async verb => {
        const id = await trashed(PAGES, "Deleted on the site");
        const ran = await run(
          () =>
            verb === "restore"
              ? trashRestoreAction(id, {}, begin(verb))
              : trashEmptyAction({}, begin(verb)),
          POST_FIELDS,
          [UNUSED]
        );
        expect(ran.code, ran.printed).toBeUndefined();
        expect(ran.printed).toContain(
          verb === "restore" ? "Restored" : "Removed 1 entry for good."
        );
      },
      120_000
    );

    /**
     * A deleted note whose deletion took a post with it, as a relation that deletes its entry
     * with its target leaves the two: one record, the post kept whole in the note's.
     */
    async function noteWithItsPost(): Promise<string> {
      const note = await trashed(NOTES, "Took a post with it");
      const post = await trashed(POSTS, "Taken with the note");
      await onTheSite(async () => {
        const db = getService("adapter");
        const recordOf = async (itemId: string) => {
          const [row] = await db.select<{ id: string; stored: unknown }>(
            TRASH_TABLE,
            {
              columns: ["id", "stored"],
              where: { and: [{ column: "itemId", op: "=", value: itemId }] },
            }
          );
          if (row === undefined) throw new Error(`no record of ${itemId}`);
          const text = typeof row.stored === "string";
          const stored = (
            text ? JSON.parse(row.stored as string) : row.stored
          ) as TrashedEntry;
          return { id: row.id, text, stored };
        };
        const kept = await recordOf(note);
        const taken = await recordOf(post);
        const { tables, links, languageRevisions, incoming, collectionId } =
          taken.stored;
        const member: DeletedWithMember = {
          collection: POSTS,
          ...(collectionId === undefined ? {} : { collectionId }),
          tableName: `dc_${POSTS}`,
          entryId: post,
          stored: {
            tables,
            links,
            incoming,
            ...(languageRevisions === undefined ? {} : { languageRevisions }),
          },
        };
        const stored: TrashedEntry = { ...kept.stored, deletedWith: [member] };
        const by = (id: string) => ({
          and: [{ column: "id", op: "=" as const, value: id }],
        });
        await db.update(
          TRASH_TABLE,
          { stored: kept.text ? JSON.stringify(stored) : stored },
          by(kept.id)
        );
        await db.delete(TRASH_TABLE, by(taken.id));
      });
      return note;
    }

    it.each([
      ["restore", {}],
      ["restore", { dryRun: true }],
      ["empty", {}],
      ["empty", { dryRun: true }],
    ] as const)(
      "refuses to %s %o an entry whose deletion took one of a collection that differs, and changes nothing",
      async (verb, options) => {
        const note = await noteWithItsPost();
        const refused = await run(() =>
          verb === "restore"
            ? trashRestoreAction(note, options, begin(verb))
            : trashEmptyAction(options, begin(verb))
        );
        expect(refused.code, refused.printed).toBe(2);
        expect(refused.printed).toContain(REFUSAL);
        expect(refused.changed).toEqual([]);
      },
      120_000
    );

    it("leaves an entry of a collection that differs in the trash when it is deleted while the trash is emptied", async () => {
      const emptied = await trashed(NOTES, "Goes for good");
      const late = await onTheSite(async nextly =>
        String(
          (
            await nextly.create({
              collection: POSTS,
              data: { title: "Deleted meanwhile" },
            })
          ).item.id
        )
      );
      afterComparing.run = () =>
        new Nextly({ overrideAccess: true })
          .delete({ collection: POSTS, id: late })
          .then(() => undefined);
      onTestFinished(() => {
        afterComparing.run = undefined;
      });
      // Code without the posts' `slug`, so the posts differ, and can still be deleted here.
      const gone = await run(
        () => trashEmptyAction({}, begin("empty")),
        [text({ name: "title" })]
      );
      expect(gone.code, gone.printed).toBeUndefined();
      expect(gone.printed).toContain("Removed 1 entry for good.");
      const left = await onTheSite(async nextly =>
        (await nextly.trash.list()).items.map(item => item.itemId)
      );
      expect(left).toEqual([late]);
      expect(left).not.toContain(emptied);
    }, 120_000);

    it("restores the entry it compared, never one of a collection that differs trashed under its id meanwhile", async () => {
      const id = await trashed(NOTES, "Compared");
      // A post under the same id, still on the site.
      await onTheSite(async nextly => {
        const made = await nextly.create({
          collection: POSTS,
          data: { title: "Deleted meanwhile" },
        });
        await getService("adapter").update(
          `dc_${POSTS}`,
          { id },
          {
            and: [{ column: "id", op: "=", value: String(made.item.id) }],
          }
        );
      });
      afterComparing.run = async () => {
        const site = new Nextly({ overrideAccess: true });
        await site.trash.restore({ id, collection: NOTES });
        await site.delete({ collection: POSTS, id });
      };
      onTestFinished(() => {
        afterComparing.run = undefined;
      });
      const restored = await run(
        () => trashRestoreAction(id, {}, begin("restore")),
        [text({ name: "title" })]
      );
      expect(restored.code, restored.printed).toBe(1);
      expect(restored.printed).not.toContain("Restored");
      const left = await onTheSite(async nextly =>
        (await nextly.trash.list()).items.map(item => [
          item.scopeSlug,
          item.itemId,
        ])
      );
      expect(left).toEqual([[POSTS, id]]);
    }, 120_000);

    it("restores and empties a collection that does not differ, and writes no definition", async () => {
      const restored = await trashed(NOTES, "Comes back");
      const emptied = await trashed(NOTES, "Goes for good");
      const back = await run(() =>
        trashRestoreAction(restored, {}, begin("restore"))
      );
      expect(back.code, back.printed).toBeUndefined();
      expect(back.printed).toContain("Restored");
      const gone = await run(() =>
        trashEmptyAction({ collection: NOTES }, begin("empty"))
      );
      expect(gone.code, gone.printed).toBeUndefined();
      expect(gone.printed).toContain("Removed 1 entry for good.");
      for (const { changed } of [back, gone]) {
        expect(changed).not.toEqual([]);
        expect(changed.filter(name => DEFINITIONS.test(name))).toEqual([]);
      }

      const left = await onTheSite(async nextly => ({
        trash: (await nextly.trash.list()).items.map(item => item.itemId),
        notes: (await nextly.find({ collection: NOTES })).items.map(item =>
          String(item.id)
        ),
      }));
      expect(left).toEqual({ trash: [], notes: [restored] });
      expect(left.notes).not.toContain(emptied);
    }, 120_000);
  });
});
