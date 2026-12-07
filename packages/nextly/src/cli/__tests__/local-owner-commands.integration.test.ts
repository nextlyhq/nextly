/**
 * The commands that act as the person on a database on this machine, run as a shell runs them
 * through the program, on every configured dialect, with an editor chosen with `whoami --set`:
 * - `workflow:stranded` lists only the parts of the collections the editor may read;
 * - `workflow:move-stranded` is refused, exit 2, moving nothing, where the editor may not update a
 *   collection in its scope, and where `--as` names someone else;
 * - `i18n:restore` is refused, exit 2, restoring nothing, where its archive holds a language the
 *   editor's rule does not allow, though the site no longer configures it.
 *
 * Each is run through its command action, the gate included, so a check left out of the action is
 * found here. The configuration the commands load is the test's own; the database is the harness's.
 */
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { defineConfig } from "../../collections/config/define-config";
import { defineCollection, text } from "../../config";
import { createAdapter } from "../../database/factory";
import { ensureI18nArchive } from "../../domains/i18n/migration/ensure-archive";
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

beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), "nextly-local-owner-commands-"));
  record.folder = join(home, "settings", "local-owners");
  previousUrl = process.env.DATABASE_URL;
  previousDialect = process.env.DB_DIALECT;
});

afterEach(async () => {
  vi.restoreAllMocks();
  await t?.destroy();
  t = undefined;
  if (previousUrl === undefined) delete process.env.DATABASE_URL;
  else process.env.DATABASE_URL = previousUrl;
  if (previousDialect === undefined) delete process.env.DB_DIALECT;
  else process.env.DB_DIALECT = previousDialect;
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
  vi.spyOn(process.stdout, "write").mockImplementation(chunk => {
    keep(chunk);
    return true;
  });
  vi.spyOn(process.stderr, "write").mockImplementation(chunk => {
    keep(chunk);
    return true;
  });
  vi.spyOn(process, "exit").mockImplementation(code => {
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
    code = error.code ?? 0;
  } finally {
    process.exitCode = undefined;
    vi.restoreAllMocks();
  }
  return { code, out: printed.join("\n") };
}

describe.each(getConfiguredTestDialects())(
  "commands acting as a chosen editor (%s)",
  (dialect: TestDialect) => {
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
