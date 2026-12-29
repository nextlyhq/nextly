/**
 * `nextly migrate` and `nextly migrate:down` bring a Schema Builder Single's registry row to its
 * record whatever workflows the definition names, on every configured dialect: where two Singles
 * name workflows that seed one permission slug (`approve-legal` on `msp-posts` and `approve` on
 * `legal-msp-posts` are both `approve-legal-msp-posts`), both rows are written, by the commands'
 * own writer of a recorded Single (`writeRecordedSingle`), and the run ends well. The write holds
 * no schema lock of its own beside the command's.
 *
 * The commands are driven themselves (`runMigrateCreate`, `runMigrate`, `runMigrateDown`) against a
 * project directory and a database of the test's own; only the config file is not read from disk.
 * Each case checks that the writer updated the row, since a migration file writes rows too.
 */
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import type { DrizzleAdapter } from "@nextlyhq/adapter-drizzle";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { defineConfig } from "../../../config";
import { createAdapter } from "../../../database/factory";
import { setNonInteractive } from "../../../domains/schema/migrate/can-prompt";
import { SingleRegistryService } from "../../../domains/singles/services/single-registry-service";
import { defineWorkflow } from "../../../domains/workflows/define-workflow";
import {
  createTestNextly,
  getConfiguredTestDialects,
  type TestDialect,
  type TestNextly,
} from "../../../plugins/test-nextly";
import { uiSchemaManifest } from "../../../schemas/_zod/ui-schema";
import { _resetEnvCache } from "../../../shared/lib/env";
import type { CommandContext } from "../../program";
import { createLogger } from "../../utils/logger";
import { runMigrate } from "../migrate";
import { runMigrateCreate } from "../migrate-create";
import { runMigrateDown } from "../migrate-down";

import { asItsOwnProcess } from "./helpers/as-its-own-process";

/** The config the commands load, and what each schema lock of a change was taken for. */
const state = vi.hoisted(() => ({
  config: undefined as unknown,
  locks: [] as string[],
}));
vi.mock("../../utils/config-loader", async importOriginal => ({
  ...(await importOriginal<typeof import("../../utils/config-loader")>()),
  loadConfig: async () => ({ config: state.config, dependencies: [] }),
}));
vi.mock(
  "../../../domains/schema/services/schema-change-exclusion",
  async importOriginal => {
    const actual =
      await importOriginal<
        typeof import("../../../domains/schema/services/schema-change-exclusion")
      >();
    const withSchemaChangeExcluded: typeof actual.withSchemaChangeExcluded = (
      args,
      work
    ) => {
      state.locks.push(args.label);
      return actual.withSchemaChangeExcluded(args, work);
    };
    return { ...actual, withSchemaChangeExcluded };
  }
);

/** A one-step workflow whose step asks for `permission`. */
const approvedBy = (slug: string, permission: string) =>
  defineWorkflow({
    slug,
    label: slug,
    stages: [
      { name: "drafting", label: "Drafting" },
      { name: "approved", label: "Approved", allowsPublish: true },
    ],
    steps: [
      {
        name: "approve",
        label: "Approve",
        kind: "approve",
        from: "drafting",
        to: "approved",
        permission,
      },
    ],
  });

const workflows = [
  approvedBy("msp-legal", "approve-legal"),
  approvedBy("msp-signoff", "approve"),
];
const POSTS = "msp-posts";
const LEGAL_POSTS = `legal-${POSTS}`;

let dir: string;
let instance: TestNextly | undefined;
let previous: { dialect?: string; url?: string };
let clock = 0;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "nextly-shared-permission-"));
  mkdirSync(join(dir, "migrations"));
  previous = {
    dialect: process.env.DB_DIALECT,
    url: process.env.DATABASE_URL,
  };
  // Each migration file is named by the clock.
  vi.useFakeTimers({ toFake: ["Date"] });
  tick();
  state.config = defineConfig({
    workflows,
    db: { migrationsDir: "./migrations" },
  });
});

afterEach(async () => {
  vi.useRealTimers();
  await instance?.destroy();
  instance = undefined;
  if (previous.dialect === undefined) delete process.env.DB_DIALECT;
  else process.env.DB_DIALECT = previous.dialect;
  if (previous.url === undefined) delete process.env.DATABASE_URL;
  else process.env.DATABASE_URL = previous.url;
  _resetEnvCache();
  rmSync(dir, { recursive: true, force: true });
});

function tick(): void {
  clock += 1;
  vi.setSystemTime(new Date(Date.UTC(2026, 10, 10, 12, 0, clock, 0)));
}

/**
 * An instance that lists both workflows, on a database the commands reach through `DATABASE_URL`:
 * on SQLite a file, since the commands connect on their own.
 */
async function boot(dialect: TestDialect): Promise<void> {
  if (dialect !== "sqlite") {
    instance = await createTestNextly({ dialect, workflows });
    return;
  }
  const url = `file:${join(dir, "test.db")}`;
  process.env.DB_DIALECT = "sqlite";
  process.env.DATABASE_URL = url;
  _resetEnvCache();
  const adapter = await createAdapter({ type: "sqlite", url } as Parameters<
    typeof createAdapter
  >[0]);
  instance = await createTestNextly({ adapter, workflows });
}

/** Runs one command, which must end well, with what it said where it does not. */
async function command(
  run: (context: CommandContext) => Promise<void>
): Promise<void> {
  tick();
  const said: string[] = [];
  const capture = (message: string) => {
    said.push(message);
  };
  const context = {
    logger: {
      ...createLogger({ quiet: true }),
      info: capture,
      warn: capture,
      success: capture,
      error: capture,
    },
    options: {},
    cwd: dir,
  } as CommandContext;
  const exit = vi.spyOn(process, "exit").mockImplementation(code => {
    throw new Error(`exit ${String(code)}\n${said.join("\n")}`);
  });
  setNonInteractive(true);
  try {
    await run(context);
  } finally {
    setNonInteractive(false);
    exit.mockRestore();
  }
}

const migrate = () =>
  command(context => runMigrate({ cwd: dir, throwOnFailure: true }, context));

/**
 * Records both Singles in the Schema Builder's definition file, legal posts with `history` and the
 * text `fields`, and a migration for what changed.
 */
async function defined(
  name: string,
  { history, fields = ["title"] }: { history: boolean; fields?: string[] }
): Promise<void> {
  const manifest = uiSchemaManifest.parse({
    singles: [
      {
        slug: POSTS,
        workflow: "msp-legal",
        versions: true,
        names: ["title"],
      },
      {
        slug: LEGAL_POSTS,
        workflow: "msp-signoff",
        versions: history,
        names: fields,
      },
    ].map(({ names, ...single }) => ({
      ...single,
      status: true,
      fields: names.map(name => ({ name, type: "text" })),
    })),
  });
  writeFileSync(
    join(dir, "ui-schema.json"),
    `${JSON.stringify(manifest, null, 2)}\n`
  );
  await command(context =>
    runMigrateCreate(name, { cwd: dir, acceptDataLoss: true }, context)
  );
}

/** Legal posts' stored workflow, and whether its row keeps a history. */
async function legalPosts(): Promise<{ workflow: unknown; history: boolean }> {
  const [row] = await instance!.adapter.executeQuery<Record<string, unknown>>(
    `SELECT workflow, versions FROM dynamic_singles WHERE slug = '${LEGAL_POSTS}'`
  );
  return {
    workflow: row?.workflow,
    history: row?.versions !== null && row?.versions !== undefined,
  };
}

/** `run`, and the Singles whose rows it updated through the registry. */
async function updatedBy(run: () => Promise<void>): Promise<string[]> {
  const update = vi.spyOn(SingleRegistryService.prototype, "updateSingle");
  state.locks.length = 0;
  try {
    await run();
    return update.mock.calls.map(([slug]) => slug);
  } finally {
    update.mockRestore();
  }
}

const workflowLocks = () =>
  state.locks.filter(label =>
    label.startsWith("change the workflow settings of")
  );

describe.each(getConfiguredTestDialects())(
  "a recorded Single whose workflow shares a permission with another's (%s)",
  dialect => {
    it("is brought to its record by `nextly migrate`", async () => {
      await boot(dialect);
      await defined("create", { history: true });
      await migrate();
      const recorded = { workflow: "msp-signoff", history: true };
      expect(await legalPosts()).toEqual(recorded);

      // The row away from its record: the next run writes the drafts its workflow needs back.
      await instance!.adapter.executeQuery(
        `UPDATE dynamic_singles SET versions = NULL WHERE slug = '${LEGAL_POSTS}'`
      );
      expect(await updatedBy(migrate)).toEqual([LEGAL_POSTS]);
      expect(await legalPosts()).toEqual(recorded);
      expect(workflowLocks()).toEqual([]);
    });

    it("is brought back to its record by `nextly migrate:down`", async () => {
      await boot(dialect);
      await defined("create", { history: true });
      await migrate();
      // The migration also adds a column to the Single's table, so its DOWN drops the column and
      // leaves the registry row, fields and history alike, to the command.
      await defined("history_off", {
        history: false,
        fields: ["title", "note"],
      });
      await migrate();
      expect(await legalPosts()).toEqual({
        workflow: "msp-signoff",
        history: false,
      });

      const updated = await updatedBy(() =>
        asItsOwnProcess(
          instance!.adapter as unknown as DrizzleAdapter,
          async () =>
            command(context =>
              runMigrateDown({ cwd: dir, acceptDataLoss: true }, context)
            )
        )
      );

      expect(await legalPosts()).toEqual({
        workflow: "msp-signoff",
        history: true,
      });
      expect(updated).toEqual([LEGAL_POSTS]);
      expect(workflowLocks()).toEqual([]);
    });
  }
);
