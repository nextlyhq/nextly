/**
 * `nextly migrations snapshot`: records a snapshot that accounts for the hand-written migrations
 * no snapshot accounts for, once the developer confirms what they make
 * (`domains/schema/migrate/accounting-snapshot`).
 *
 * Project work: it reads the project's configuration and its migrations folder, and writes one
 * migration that changes nothing beside a snapshot of the configuration's schema. It opens no
 * database and needs no `DATABASE_URL`, so it runs with none. Its plan names the migrations and
 * every difference between the newest snapshot and the configuration; the command line's run path
 * asks its question of that plan (`localQuestion`) before the run writes, and `--yes` answers it.
 * With nothing to record it writes nothing and asks nothing.
 *
 * @module operations/core/migrations
 * @experimental
 */
import { relative, resolve, sep } from "node:path";

import { z } from "zod";

import { configDeclarationError } from "../../../cli/errors/areas/config";
import { builderDefinitionIgnored } from "../../../cli/errors/areas/migrations";
import { projectDialect } from "../../../cli/utils/project-dialect";
import { refuseWhileSaveLeftPartWay } from "../../../domains/schema/builder-save/save-in-progress";
import {
  ACCOUNTING_DECLINED,
  accountingFacts,
  accountingFindings,
  accountingQuestion,
  NOTHING_TO_RECORD,
  recordAccountingSnapshot,
  type AccountingFindings,
} from "../../../domains/schema/migrate/accounting-snapshot";
import type { UnwrittenChangesArgs } from "../../../domains/schema/migrate/unwritten-changes";
import { ignoredByGit } from "../../../domains/schema/ui-schema/committed-definition";
import { assertPluginFieldDeclarations } from "../../../shared/lib/assert-plugin-field-declarations";
import {
  defineOperation,
  type OperationContext,
  type OperationDefinition,
  type OperationPlan,
} from "../../definition";

/** What the run answers: its `--json` result. */
const RECORDED = z.object({
  /** The hand-written migrations accounted for, by the file that runs on the project's dialect. */
  migrations: z.array(z.string()),
  /** The differences between the newest snapshot and the configuration, as `migrate:check` words them. */
  differences: z.array(z.string()),
  /** The migration and snapshot written, each by its path from the project; null where there was nothing to record. */
  written: z.object({ migration: z.string(), snapshot: z.string() }).nullable(),
});

type Recorded = z.output<typeof RECORDED>;

/** The lines said already: one run reads the project for its plan and again to write. */
const said = new Set<string>();

/** Says `line` on standard error, once, so `--json` keeps standard output one document. */
function say(line: string): void {
  if (said.has(line)) return;
  said.add(line);
  process.stderr.write(`${line}\n`);
}

/**
 * What the record reads, as `migrate:check` reads it without a database: the configuration with
 * its plugins' field declarations checked, the migrations folder it names, and the dialect from the
 * migration history or the environment. A left Builder save refuses it, as it refuses the check:
 * the migrations do not describe the database until it is settled. A Builder definition file git
 * ignores refuses it too: the snapshot would record what this checkout holds, not what the project
 * commits.
 */
async function projectArgs(
  context: Pick<OperationContext, "configPath">
): Promise<UnwrittenChangesArgs> {
  const projectRoot = process.cwd();
  const { loadConfig } = await import("../../../cli/utils/config-loader");
  const loaded = await loadConfig({
    cwd: projectRoot,
    // The record is of the app's own entities: with no configuration file it is refused, never
    // made of the default configuration, which has none.
    missing: "refuse",
    ...(context.configPath === undefined
      ? {}
      : { configPath: context.configPath }),
  });
  try {
    assertPluginFieldDeclarations({
      collections: loaded.config.collections,
      singles: loaded.config.singles,
      fieldGroups: loaded.config.fieldGroups,
    });
  } catch (error) {
    throw configDeclarationError(error) ?? error;
  }
  const migrationsDir = resolve(projectRoot, loaded.config.db.migrationsDir);
  const definitionFile = loaded.config.db.uiSchemaFile;
  if (await ignoredByGit(projectRoot, definitionFile)) {
    throw builderDefinitionIgnored(definitionFile);
  }
  await refuseWhileSaveLeftPartWay({
    projectRoot,
    postgresSchema: loaded.config.db.postgres?.schema,
    notice: say,
  });
  return {
    config: loaded.config,
    ...(loaded.deferredExtends === undefined
      ? {}
      : { deferredExtends: loaded.deferredExtends }),
    projectRoot,
    migrationsDir,
    dialect: await projectDialect({ migrationsDir }),
    logger: { warn: say, error: say },
  };
}

/** The findings a plan carries in its target, read back for the question. */
function findingsOf(
  target: OperationPlan["target"]
): AccountingFindings | undefined {
  const { migrations, differences } = target;
  if (!Array.isArray(migrations) || migrations.length === 0) return undefined;
  return {
    migrations: migrations.map(String),
    differences: Array.isArray(differences) ? differences.map(String) : [],
  };
}

const migrationsSnapshotOperation = defineOperation({
  id: "migrations.snapshot",
  version: 1,
  command: ["migrations", "snapshot"],
  aliases: [],
  summary:
    "Record a snapshot that accounts for hand-written migrations, once you confirm what they make",
  description:
    "Names each hand-written migration that changes the schema and that no snapshot accounts for, lists every difference between the newest snapshot and the configuration, and asks whether those migrations make exactly them. Answered yes (or given --yes), it writes a migration that changes nothing, beside a snapshot of the configuration's schema that accounts for them, so migrate:check and migrate:create can list pending changes again. It changes no existing migration file, opens no database and needs no DATABASE_URL. With nothing to record it says so and writes nothing.",
  input: z.object({}),
  output: RECORDED,
  // A new migration and snapshot in the project's folder: deleting the two files puts it back.
  level: "change",
  effects: {
    destroys: false,
    idempotent: true,
    outside: false,
    spendsAi: false,
  },
  doors: ["local"],
  permission: {
    kind: "project",
    reason:
      "Reads the project's configuration and migrations folder and writes one migration and its snapshot there; it opens no database.",
  },
  dryRun: true,
  long: false,
  examples: [
    {
      summary: "Record a snapshot for the hand-written migrations, asked first",
      input: {},
    },
  ],
  exitCodes: [],
  source: { kind: "core" },
  stability: "experimental",
  plan: async context => {
    const findings = await accountingFindings(await projectArgs(context));
    if (findings === null) return { steps: [], triggers: [], target: {} };
    return {
      // What was found, then what the run writes; the question itself is the run path's to ask.
      steps: [
        ...accountingFacts(findings),
        "Write a migration that changes nothing, beside a snapshot of the configuration's schema that accounts for them",
      ],
      triggers: [],
      target: {
        migrations: findings.migrations,
        differences: findings.differences,
      },
    };
  },
  localQuestion: plan => {
    const findings = findingsOf(plan.target);
    if (findings === undefined) return undefined;
    return {
      question: accountingQuestion(findings),
      ifNo: ACCOUNTING_DECLINED,
    };
  },
  run: async context => {
    const args = await projectArgs(context);
    const findings = await accountingFindings(args);
    if (findings === null) {
      return { migrations: [], differences: [], written: null };
    }
    const written = await recordAccountingSnapshot({
      ...args,
      migrations: findings.migrations,
    });
    // Named from the project, as its history is read on every machine.
    const named = (file: string) =>
      relative(args.projectRoot, file).split(sep).join("/");
    return {
      ...findings,
      written: {
        migration: named(written.migration),
        snapshot: named(written.snapshot),
      },
    };
  },
  text: (recorded: Recorded) =>
    recorded.written === null
      ? [NOTHING_TO_RECORD]
      : [
          `Recorded ${recorded.written.snapshot}, which accounts for ${recorded.migrations.join(", ")}, beside ${recorded.written.migration}, a migration that changes nothing.`,
        ],
});

/** The migrations group, as core's list holds it. */
export const MIGRATIONS_OPERATIONS: readonly OperationDefinition[] = [
  migrationsSnapshotOperation,
];
