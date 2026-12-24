/**
 * The commands that act as the person on a database on this machine, run as a shell runs them
 * through the program, on every configured dialect, with an editor chosen with `whoami --set`:
 * - `workflow:stranded` lists only the parts of the collections the editor may read;
 * - `workflow:move-stranded` is refused, exit 2, moving nothing, where the editor may not update a
 *   collection in its scope, and where `--as` names someone else;
 * - a consent to delete data is refused, exit 2, deleting nothing, from anyone but a super-admin,
 *   whether given by `--accept-data-loss` or by a yes at the terminal, which is never asked, and
 *   whether the command judges it before it connects or after;
 * - `i18n:restore` is refused, exit 2, restoring nothing, where its archive holds a language the
 *   editor's rule does not allow, though the site no longer configures it, rows an older archive
 *   holds of no recorded kind among them, where the restore gives them to the collection.
 *
 * Each is run through its command action, the gate included, so a check left out of the action is
 * found here. The configuration the commands load is the test's own; the database is the harness's.
 */
import { randomUUID } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { defineConfig } from "../../collections/config/define-config";
import { defineCollection, text } from "../../config";
import { createAdapter } from "../../database/factory";
import { ensureI18nArchive } from "../../domains/i18n/migration/ensure-archive";
import { companionHasColumn } from "../../domains/i18n/runtime/companion-io";
import { ACCEPT_DATA_LOSS_ENV } from "../../domains/schema/migrate/data-loss-consent";
import { buildEnvelope } from "../../domains/webhooks/envelope";
import { recordEvent } from "../../domains/webhooks/record-event";
import { defineWorkflow } from "../../domains/workflows/define-workflow";
import { workflowDefinitionHash } from "../../domains/workflows/hash";
import {
  entry,
  giveRole,
  partOf,
  role,
  seedState,
  stateOf,
} from "../../domains/workflows/__tests__/helpers/step-harness";
import {
  createTestNextly,
  getConfiguredTestDialects,
  type TestDialect,
  type TestNextly,
} from "../../plugins/test-nextly";
import { nextlyI18nArchiveTables } from "../../schemas/nextly-i18n-archive";
import { UNKNOWN_ARCHIVE_KIND } from "../../schemas/nextly-i18n-archive/ddl";
import { _resetEnvCache } from "../../shared/lib/env";
import { loadCliEnvironment } from "../environment";
import {
  databaseIn,
  ownerKey,
  writeOwnerChoice,
} from "../local-owner/choice-store";
import { createProgram } from "../program";

import {
  account,
  adapterOf,
  makeSuperAdmin,
  minute,
} from "./helpers/local-people";

/** The configuration the commands load, set by each test before it runs them. */
const loaded = vi.hoisted(() => ({ config: undefined as unknown }));
const record = vi.hoisted(() => ({ folder: "" }));

// The loader's own cache is what the gate reads the loaded configuration from; both answer with
// the test's configuration, as a real load would.
vi.mock("../utils/config-loader", async importOriginal => ({
  ...(await importOriginal<typeof import("../utils/config-loader")>()),
  loadConfig: async () => ({
    config: loaded.config,
    configPath: null,
    dependencies: [],
  }),
  getCachedConfig: () => ({ config: loaded.config }),
}));

/** Whether the run has a terminal to ask at, and what was asked there. */
const terminal = vi.hoisted(() => ({ present: false, asked: [] as string[] }));

vi.mock("../../domains/schema/migrate/can-prompt", async importOriginal => ({
  ...(await importOriginal<
    typeof import("../../domains/schema/migrate/can-prompt")
  >()),
  canPrompt: () => terminal.present,
}));

// A question at the terminal is answered yes, and kept, so a test can say none was asked.
vi.mock("@clack/prompts", async importOriginal => ({
  ...(await importOriginal<typeof import("@clack/prompts")>()),
  confirm: async ({ message }: { message: string }) => {
    terminal.asked.push(message);
    return true;
  },
}));

vi.mock("../local-owner/choice-store", async importOriginal => ({
  ...(await importOriginal<typeof import("../local-owner/choice-store")>()),
  localOwnersFolder: () => record.folder,
}));

// A run reaches the program's telemetry hook; nothing here is reported. The run's defaults read
// agent detection from the same module; every run here is a person's.
vi.mock("@nextlyhq/telemetry", () => ({
  init: async () => {},
  capture: () => {},
  shutdown: async () => {},
  classifyError: () => "other",
  detectAgent: () => ({ run_by: "person" }),
}));

const desk = defineWorkflow({
  slug: "desk",
  label: "Desk",
  stages: [
    { name: "draft", label: "Draft" },
    { name: "approved", label: "Approved", allowsPublish: true },
  ],
  steps: [
    {
      name: "approve",
      label: "Approve",
      kind: "approve",
      from: "draft",
      to: "approved",
      primary: true,
    },
  ],
});
const HASH = workflowDefinitionHash(desk);
const TABLE_PREFIX = "loc_";
const drafts = { status: true, versions: { drafts: true } } as const;

const WORKFLOW_COLLECTIONS = ["posts", "pages"].map(slug =>
  defineCollection({
    slug,
    dbName: `${TABLE_PREFIX}${slug}`,
    ...drafts,
    workflow: desk,
    fields: [text({ name: "title" })],
  })
);

/** A localized collection whose rule lets an editor update English alone. */
const ENGLISH_ONLY_POSTS = defineCollection({
  slug: "posts",
  dbName: `${TABLE_PREFIX}lposts`,
  localized: true,
  access: { update: ({ locales }) => locales.every(code => code === "en") },
  fields: [text({ name: "title", localized: true })],
});

/** Posts with a summary; the next configuration leaves it out, so a sync drops its column. */
const WITH_SUMMARY = defineCollection({
  slug: "posts",
  dbName: `${TABLE_PREFIX}dlposts`,
  fields: [text({ name: "title" }), text({ name: "summary" })],
});
const WITHOUT_SUMMARY = defineCollection({
  slug: "posts",
  dbName: `${TABLE_PREFIX}dlposts`,
  fields: [text({ name: "title" })],
});

/** A localized collection whose rule lets an editor update any language but French. */
const NO_FRENCH_POSTS = defineCollection({
  slug: "posts",
  dbName: `${TABLE_PREFIX}nfposts`,
  localized: true,
  access: { update: ({ locales }) => !locales.includes("fr") },
  fields: [text({ name: "title", localized: true })],
});

/** `process.exit`, stopped: the test's run ends where the command's would. */
class Exited extends Error {
  constructor(readonly code: number | undefined) {
    super(`process.exit(${String(code)})`);
  }
}

let t: TestNextly | undefined;
let home = "";
let previousUrl: string | undefined;
let previousDialect: string | undefined;
let previousConsent: string | undefined;

beforeEach(() => {
  terminal.present = false;
  terminal.asked = [];
  home = mkdtempSync(join(tmpdir(), "nextly-local-owner-commands-"));
  record.folder = join(home, "settings", "local-owners");
  previousUrl = process.env.DATABASE_URL;
  previousDialect = process.env.DB_DIALECT;
  // `db:sync --accept-data-loss` hands its consent on as NEXTLY_ACCEPT_DATA_LOSS for the rest of
  // the process, which in a shell ends with the command. Each test here is a run of its own, so
  // neither a consent an earlier test gave nor one set where the tests were started covers it.
  previousConsent = process.env[ACCEPT_DATA_LOSS_ENV];
  delete process.env[ACCEPT_DATA_LOSS_ENV];
});

afterEach(async () => {
  vi.restoreAllMocks();
  await t?.destroy();
  t = undefined;
  if (previousUrl === undefined) delete process.env.DATABASE_URL;
  else process.env.DATABASE_URL = previousUrl;
  if (previousDialect === undefined) delete process.env.DB_DIALECT;
  else process.env.DB_DIALECT = previousDialect;
  if (previousConsent === undefined) delete process.env[ACCEPT_DATA_LOSS_ENV];
  else process.env[ACCEPT_DATA_LOSS_ENV] = previousConsent;
  _resetEnvCache();
  rmSync(home, { recursive: true, force: true });
});

/** Boots the site on a database the commands' own connections reach. */
async function boot(
  dialect: TestDialect,
  options: Parameters<typeof createTestNextly>[0]
): Promise<TestNextly> {
  if (dialect === "sqlite") {
    const url = `file:${join(home, "site.db")}`;
    process.env.DB_DIALECT = "sqlite";
    process.env.DATABASE_URL = url;
    _resetEnvCache();
    t = await createTestNextly({
      ...options,
      adapter: await createAdapter({ type: "sqlite", url } as Parameters<
        typeof createAdapter
      >[0]),
    });
  } else {
    // Points DATABASE_URL at a database of its own for this test.
    t = await createTestNextly({ ...options, dialect });
  }
  return t;
}

/** Ada, an administrator made first; Ed, holding `grants`, chosen for the project. */
async function people(
  n: TestNextly,
  grants: Parameters<typeof role>[2]
): Promise<void> {
  await account(n, "ada", "Ada", minute(1));
  await makeSuperAdmin(n, "ada");
  await account(n, "ed", "Ed", minute(2));
  await giveRole(n, "ed", await role(n, "editor", grants));
  // Chosen for the folder the commands connect from, as `whoami --set` keeps it.
  const folder = process.cwd();
  await writeOwnerChoice(
    record.folder,
    await ownerKey(folder, databaseIn(folder)),
    {
      userId: "ed",
      email: "ed@example.test",
    }
  );
}

/** `nextly <args>` through the program: its exit code and everything it printed. */
async function nextly(args: string[]): Promise<{ code: number; out: string }> {
  const printed: string[] = [];
  const keep = (...parts: unknown[]) => {
    printed.push(parts.map(String).join(" "));
  };
  vi.spyOn(console, "log").mockImplementation(keep);
  vi.spyOn(console, "error").mockImplementation(keep);
  vi.spyOn(console, "warn").mockImplementation(keep);
  // Each write calls back as the stream would: a command built from the operation list ends once
  // what it wrote to standard output has been handed on, which it learns from that callback.
  const written =
    () =>
    (chunk: unknown, ...rest: unknown[]): boolean => {
      keep(chunk);
      const done = rest.find(each => typeof each === "function");
      if (typeof done === "function") (done as () => void)();
      return true;
    };
  vi.spyOn(process.stdout, "write").mockImplementation(written());
  vi.spyOn(process.stderr, "write").mockImplementation(written());
  // The first exit ends a real process, whatever a command's own catch would do with the throw
  // that stands in for it here.
  const exits: (number | undefined)[] = [];
  vi.spyOn(process, "exit").mockImplementation(code => {
    exits.push(typeof code === "number" ? code : undefined);
    throw new Exited(typeof code === "number" ? code : undefined);
  });
  const program = createProgram({
    beforeAction: () => loadCliEnvironment(undefined, home),
  });
  program.exitOverride();
  let code = 0;
  try {
    await program.parseAsync(["node", "nextly", ...args]);
    code = typeof process.exitCode === "number" ? process.exitCode : 0;
  } catch (error) {
    if (!(error instanceof Exited)) throw error;
    code = exits[0] ?? 0;
  } finally {
    process.exitCode = undefined;
    vi.restoreAllMocks();
  }
  return { code, out: printed.join("\n") };
}

describe.each(getConfiguredTestDialects())(
  "commands acting as a chosen editor (%s)",
  (dialect: TestDialect) => {
    /**
     * The site booted with posts' summary, Ada and Ed in it, `chosen` acted as, and the
     * configuration the commands load leaving the summary out: a sync drops its column.
     */
    async function summaryDropped(chosen: "ada" | "ed"): Promise<TestNextly> {
      const n = await boot(dialect, { collections: [WITH_SUMMARY] });
      await people(n, [
        ["read", "posts"],
        ["update", "posts"],
      ]);
      if (chosen === "ada") {
        const folder = process.cwd();
        await writeOwnerChoice(
          record.folder,
          await ownerKey(folder, databaseIn(folder)),
          { userId: "ada", email: "ada@example.test" }
        );
      }
      loaded.config = defineConfig({ collections: [WITHOUT_SUMMARY] });
      return n;
    }

    const summaryStands = (n: TestNextly) =>
      companionHasColumn(adapterOf(n), `dc_${TABLE_PREFIX}dlposts`, "summary");

    it("db:sync --accept-data-loss is refused for the editor, deleting nothing", async () => {
      const n = await summaryDropped("ed");

      const refused = await nextly(["db:sync", "--accept-data-loss"]);

      expect(refused.code, refused.out).toBe(2);
      expect(refused.out).toContain("LOCAL_OWNER_NOT_SUPER_ADMIN");
      expect(await summaryStands(n)).toBe(true);
    });

    it("a yes at the terminal is never asked of the editor, and nothing is deleted", async () => {
      const n = await summaryDropped("ed");
      terminal.present = true;

      const refused = await nextly(["db:sync"]);

      expect(refused.code, refused.out).toBe(2);
      expect(refused.out).toContain("LOCAL_OWNER_NOT_SUPER_ADMIN");
      expect(terminal.asked).toEqual([]);
      expect(await summaryStands(n)).toBe(true);
    });

    it("i18n:restore --purge --accept-data-loss is refused for an editor who may update the posts, deleting nothing", async () => {
      // Judged before the command connects, so the refusal comes at its first connection.
      const localization = { locales: ["en", "fr", "de"], defaultLocale: "en" };
      loaded.config = defineConfig({
        collections: [NO_FRENCH_POSTS],
        localization,
      });
      const n = await boot(dialect, {
        collections: [NO_FRENCH_POSTS],
        localization,
      });
      await people(n, [
        ["read", "posts"],
        ["update", "posts"],
      ]);
      const post = await entry(n, "posts");
      const adapter = adapterOf(n);
      const { dialect: own } = adapter.getCapabilities();
      await ensureI18nArchive(adapter, own);
      const { nextlyI18nArchive } = nextlyI18nArchiveTables(own);
      const db = adapter.getDrizzle() as {
        insert(table: unknown): { values(rows: unknown[]): Promise<unknown> };
        select(): { from(table: unknown): Promise<unknown[]> };
      };
      await db.insert(nextlyI18nArchive).values([
        {
          collection: "posts",
          entityKind: "collection",
          entryId: post,
          locale: "de",
          field: "title",
          value: "Hallo",
        },
      ]);

      const refused = await nextly([
        "i18n:restore",
        "--collection",
        "posts",
        "--purge",
        "--accept-data-loss",
      ]);

      expect(refused.code, refused.out).toBe(2);
      expect(refused.out).toContain("LOCAL_OWNER_NOT_SUPER_ADMIN");
      expect(await db.select().from(nextlyI18nArchive)).toHaveLength(1);
    });

    /** A database with an enabled endpoint and one event fanned out long ago, which a pass removes. */
    async function agedEvent(n: TestNextly): Promise<() => Promise<number>> {
      await n.adapter.insert("nextly_webhooks", {
        id: "wh-retention",
        name: "endpoint",
        url: "https://example.test/hook",
        enabled: true,
        event_types: ["entry.updated"],
        secret_hash: [],
        secret_prefix: "whsec_r",
      });
      const id = randomUUID();
      const envelope = buildEnvelope({
        id,
        type: "entry.updated",
        timestamp: new Date(),
        resource: { kind: "entry", collection: "posts", id: "p1" },
        data: { id: "p1", title: "Hello" },
      });
      await n.adapter.transaction(async tx => recordEvent(tx, { envelope }));
      const longAgo = new Date(Date.now() - 400 * 24 * 60 * 60 * 1000);
      await n.adapter.update(
        "nextly_events",
        { created_at: longAgo, fanned_out_at: longAgo },
        { and: [{ column: "id", op: "=", value: id }] }
      );
      return async () => (await n.adapter.select("nextly_events", {})).length;
    }

    it("webhooks prune --accept-data-loss is refused for an editor who may update webhooks, deleting nothing", async () => {
      loaded.config = defineConfig({ collections: [] });
      const n = await boot(dialect, { collections: [] });
      await people(n, [["update", "webhooks"]]);
      const events = await agedEvent(n);
      expect(await events()).toBe(1);

      const refused = await nextly(["webhooks", "prune", "--accept-data-loss"]);

      expect(refused.code, refused.out).toBe(2);
      expect(refused.out).toContain("LOCAL_OWNER_NOT_SUPER_ADMIN");
      expect(await events()).toBe(1);
    });

    it("webhooks prune holds the person to the grant the admin's drain asks, update-webhooks, deleting nothing without it", async () => {
      loaded.config = defineConfig({ collections: [] });
      const n = await boot(dialect, { collections: [] });
      // May delete webhooks, which is not the drain's grant.
      await people(n, [["delete", "webhooks"]]);
      const events = await agedEvent(n);

      const refused = await nextly(["webhooks", "prune"]);

      expect(refused.code, refused.out).toBe(2);
      expect(refused.out).toContain("it needs `update-webhooks`");
      expect(await events()).toBe(1);
    });

    it("webhooks prune runs for an editor who may update webhooks, deleting under this release's grace with no one to ask (control)", async () => {
      loaded.config = defineConfig({ collections: [] });
      const n = await boot(dialect, { collections: [] });
      await people(n, [["update", "webhooks"]]);
      const events = await agedEvent(n);

      const ran = await nextly(["webhooks", "prune"]);

      expect(ran.code, ran.out).toBe(0);
      expect(ran.out).toContain("Removed 1 webhook event(s)");
      expect(await events()).toBe(0);
    });

    it("db:sync --accept-data-loss drops the column for a super-admin", async () => {
      const n = await summaryDropped("ada");

      const synced = await nextly(["db:sync", "--accept-data-loss"]);

      expect(synced.code, synced.out).toBe(0);
      expect(await summaryStands(n)).toBe(false);
    });

    it("workflow:stranded lists only the collections the editor may read", async () => {
      loaded.config = defineConfig({ collections: WORKFLOW_COLLECTIONS });
      const n = await boot(dialect, { collections: WORKFLOW_COLLECTIONS });
      await people(n, [["read", "posts"]]);
      const post = await entry(n, "posts");
      const page = await entry(n, "pages");
      for (const [slug, id] of [
        ["posts", post],
        ["pages", page],
      ] as const) {
        await seedState(n, partOf(slug, id, null), "archive", {
          definitionHash: HASH,
        });
      }

      const listed = await nextly(["workflow:stranded"]);
      expect(listed.code, listed.out).toBe(0);
      expect(listed.out).toContain(post);
      expect(listed.out).not.toContain(page);
    });

    it("workflow:move-stranded is refused, moving nothing, where the editor may not update", async () => {
      loaded.config = defineConfig({ collections: WORKFLOW_COLLECTIONS });
      const n = await boot(dialect, { collections: WORKFLOW_COLLECTIONS });
      await people(n, [["read", "posts"]]);
      const post = await entry(n, "posts");
      await seedState(n, partOf("posts", post, null), "archive", {
        definitionHash: HASH,
      });

      const refused = await nextly([
        "workflow:move-stranded",
        "--to",
        "draft",
        "--comment",
        "retired",
        "--collection",
        "posts",
      ]);
      expect(refused.code, refused.out).toBe(2);
      expect(refused.out).toContain("ACTING_PERSON_NOT_PERMITTED");
      expect(await stateOf(n, partOf("posts", post, null))).toMatchObject({
        stage: "archive",
      });

      const someoneElse = await nextly([
        "workflow:move-stranded",
        "--to",
        "draft",
        "--comment",
        "retired",
        "--as",
        "ada@example.test",
      ]);
      expect(someoneElse.code, someoneElse.out).toBe(2);
      expect(someoneElse.out).toContain("MOVER_NOT_LOCAL_OWNER");
    });

    it("i18n:restore is refused, restoring nothing, where its archive holds a language the editor may not write", async () => {
      const localization = { locales: ["en"], defaultLocale: "en" };
      loaded.config = defineConfig({
        collections: [ENGLISH_ONLY_POSTS],
        localization,
      });
      const n = await boot(dialect, {
        collections: [ENGLISH_ONLY_POSTS],
        localization,
      });
      await people(n, [
        ["read", "posts"],
        ["update", "posts"],
      ]);
      const post = await entry(n, "posts");
      const adapter = adapterOf(n);
      const { dialect: own } = adapter.getCapabilities();
      await ensureI18nArchive(adapter, own);
      // French, archived when the site stopped configuring it.
      await (
        adapter.getDrizzle() as {
          insert(table: unknown): { values(rows: unknown[]): Promise<unknown> };
        }
      )
        .insert(nextlyI18nArchiveTables(own).nextlyI18nArchive)
        .values([
          {
            collection: "posts",
            entityKind: "collection",
            entryId: post,
            locale: "fr",
            field: "title",
            value: "Bonjour",
          },
        ]);

      const refused = await nextly(["i18n:restore", "--collection", "posts"]);
      expect(refused.code, refused.out).toBe(2);
      expect(refused.out).toContain("ACTING_PERSON_NOT_PERMITTED");
      expect(refused.out).not.toContain("Restored");
      // Its dry run names the same refusal, judged on the same languages.
      const preview = await nextly([
        "i18n:restore",
        "--collection",
        "posts",
        "--dry-run",
      ]);
      expect(preview.out).toContain(
        "Ed may not run `nextly i18n:restore` here: it needs `update-posts`."
      );
    });

    it.each([
      { archive: "from before the kind column", withoutKind: true },
      { archive: "whose row is of no recorded kind", withoutKind: false },
    ])(
      "i18n:restore judges the editor on an older archive's rows the restore gives the collection, $archive",
      async ({ withoutKind }) => {
        const localization = { locales: ["en"], defaultLocale: "en" };
        loaded.config = defineConfig({
          collections: [ENGLISH_ONLY_POSTS],
          localization,
        });
        const n = await boot(dialect, {
          collections: [ENGLISH_ONLY_POSTS],
          localization,
        });
        await people(n, [
          ["read", "posts"],
          ["update", "posts"],
        ]);
        const post = await entry(n, "posts");
        const adapter = adapterOf(n);
        const { dialect: own } = adapter.getCapabilities();
        await ensureI18nArchive(adapter, own);
        const q = (name: string) =>
          dialect === "mysql" ? `\`${name}\`` : `"${name}"`;
        const run = (statement: string) =>
          (
            adapter as unknown as {
              executeQuery(sql: string): Promise<unknown>;
            }
          ).executeQuery(statement);
        // The collection created long before its French was archived, so the restore's labelling
        // gives that row to it.
        await run(
          `UPDATE ${q("dynamic_collections")} SET ${q("created_at")} = ${
            dialect === "sqlite" ? "915148800" : "'1999-01-01 00:00:00'"
          } WHERE ${q("slug")} = 'posts'`
        );
        const columns = ["collection", "entry_id", "locale", "field", "value"];
        const values = ["'posts'", `'${post}'`, "'fr'", "'title'", "'Bonjour'"];
        if (withoutKind) {
          await run(
            `ALTER TABLE ${q("nextly_i18n_archive")} DROP COLUMN ${q("entity_kind")}`
          );
        } else {
          columns.push("entity_kind");
          values.push(`'${UNKNOWN_ARCHIVE_KIND}'`);
        }
        await run(
          `INSERT INTO ${q("nextly_i18n_archive")} (${columns.map(q).join(", ")}) VALUES (${values.join(", ")})`
        );

        // Its dry run names the refusal, read from the archive as the restore would label it.
        const preview = await nextly([
          "i18n:restore",
          "--collection",
          "posts",
          "--dry-run",
        ]);
        expect(preview.out).toContain(
          "Ed may not run `nextly i18n:restore` here: it needs `update-posts`."
        );
        const refused = await nextly(["i18n:restore", "--collection", "posts"]);
        expect(refused.code, refused.out).toBe(2);
        expect(refused.out).toContain("ACTING_PERSON_NOT_PERMITTED");
        expect(refused.out).not.toContain("Restored");
      }
    );

    it("i18n:restore goes on where every language its archive holds is one the editor may write", async () => {
      // The site has French too, which the editor's rule refuses; the archive holds German alone,
      // which it allows.
      const localization = { locales: ["en", "fr", "de"], defaultLocale: "en" };
      loaded.config = defineConfig({
        collections: [NO_FRENCH_POSTS],
        localization,
      });
      const n = await boot(dialect, {
        collections: [NO_FRENCH_POSTS],
        localization,
      });
      await people(n, [
        ["read", "posts"],
        ["update", "posts"],
      ]);
      const post = await entry(n, "posts");
      const adapter = adapterOf(n);
      const { dialect: own } = adapter.getCapabilities();
      await ensureI18nArchive(adapter, own);
      await (
        adapter.getDrizzle() as {
          insert(table: unknown): { values(rows: unknown[]): Promise<unknown> };
        }
      )
        .insert(nextlyI18nArchiveTables(own).nextlyI18nArchive)
        .values([
          {
            collection: "posts",
            entityKind: "collection",
            entryId: post,
            locale: "de",
            field: "title",
            value: "Hallo",
          },
        ]);

      const restored = await nextly(["i18n:restore", "--collection", "posts"]);
      // Past every check of the person, to the restore's own work: what it does with the archive
      // is its own business, proved elsewhere.
      expect(restored.out).not.toContain("ACTING_PERSON_NOT_PERMITTED");
      expect(restored.code, restored.out).not.toBe(2);
      expect(restored.out).toContain("Companion:");
    });
  }
);
