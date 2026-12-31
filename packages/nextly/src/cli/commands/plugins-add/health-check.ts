/**
 * The health check `nextly plugins add` runs last: the run counts as done
 * only when it passes.
 *
 * It asks, of the project as a fresh load of it sees it: does the config
 * load, does it register the plugin and every plugin the plugin requires, do
 * the generated types match what the config generates now; and, where the
 * run applied the plugin to the database, is no migration of the site or of
 * the plugin pending there, and is the plugin recorded installed. A check
 * that can't run because one before it failed is not run, and says so.
 *
 * `nextly doctor` is not part of this release, so its part of the check is
 * reported as not run.
 *
 * A plugin the config lists switched off is not recorded installed: its
 * install waits until it is on, which is a warning and no failure.
 *
 * A plugin may declare files of the person's own that stop it working, such
 * as a project's own `app/sitemap.ts` for SEO. Each one the project has is
 * named, with the reason, as a warning: the check still passes, and the file
 * is never deleted.
 *
 * @module cli/commands/plugins-add/health-check
 */
import { readFile } from "node:fs/promises";
import { resolve } from "node:path";

import type { DrizzleAdapter } from "@nextlyhq/adapter-drizzle";

import { NextlyError } from "../../../errors/nextly-error";
import type { PluginPackageDeclaration } from "../../../plugins/declaration/format";
import type { PluginDefinition } from "../../../plugins/plugin-context";
import {
  clearConfigCache,
  loadConfig,
  type LoadConfigResult,
} from "../../utils/config-loader";

import { presentConflicts } from "./project-files";

/** Each thing the health check asks, in the order it asks them. */
const HEALTH_CHECKS = [
  "config-loads",
  "plugin-registered",
  "required-plugins",
  "types-current",
  "no-pending-migrations",
  "recorded-installed",
  "doctor",
] as const;

/** Asked only of a plugin that declares files of the person's own it conflicts with. */
type ConflictCheckName = "conflicting-files";

export type HealthCheckName =
  | (typeof HEALTH_CHECKS)[number]
  | ConflictCheckName;

/** How one check came out. */
export interface HealthCheckItem {
  check: HealthCheckName;
  /**
   * `passed` or `failed`; `warned` where it passed with something the person
   * should know; `left-to-build` where the run left the database to
   * the build, so there is nothing on it to check yet; `not-run` where an
   * earlier check failed, or the check is not available.
   */
  outcome: "passed" | "warned" | "failed" | "left-to-build" | "not-run";
  detail: string | null;
}

/** The health check's answer: whether it passed, and each check. */
export interface HealthCheckResult {
  passed: boolean;
  checks: HealthCheckItem[];
}

/** What the database says of the site and the plugin, read by the check. */
export interface DatabaseHealth {
  /** Each migration of the site or of the plugin the database has not applied. */
  pending: string[];
  /** Whether the database records the plugin installed. */
  installed: boolean;
}

export interface HealthCheckInput {
  cwd: string;
  /** The config file `--config` named, if one was. */
  config?: string;
  /** The plugin's name, as its definition gives it. */
  pluginName: string;
  /** Whether the run applied the plugin to the database, or left that to the build. */
  database: "applied" | "left-to-build";
  /** Reads the database; the default opens the one the environment names. */
  readDatabase?: (
    loaded: LoadConfigResult,
    pluginName: string,
    cwd: string
  ) => Promise<DatabaseHealth>;
  /** Whether the types file holds what the config generates now; the default generates it. */
  typesCurrent?: (loaded: LoadConfigResult, cwd: string) => Promise<boolean>;
  /** The files of the person's own the plugin declares it conflicts with, and why. */
  conflictingFiles?: PluginPackageDeclaration["conflictingFiles"];
}

/** An error's message, for a check's detail. */
function said(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/**
 * Whether the types file holds what the config generates now: generated as
 * `generate:types` generates it, from the same records, and compared with the
 * file. A site with nothing to type has no file to compare, as
 * `generate:types` writes none.
 */
async function typesMatch(
  loaded: LoadConfigResult,
  cwd: string
): Promise<boolean> {
  const {
    generationRecordsOf,
    publishConfiguredWorkflows,
    writesModuleDeclaration,
  } = await import("../generate-types");
  const { generateTypesFile } = await import(
    "../../utils/write-generated-types"
  );
  const { config } = loaded;
  // The workflows' stage and step names, which the types carry, as generation
  // publishes them first: a step since (the database step's boot) may have
  // cleared what it published.
  const { createContext } = await import("../../context");
  const quiet = createContext({ quiet: true }).logger;
  if (!(await publishConfiguredWorkflows(loaded, quiet, true, cwd))) {
    throw NextlyError.conflict({
      reason: "state",
      message:
        "The configured workflows could not be read, so the types could not be compared.",
    });
  }
  const records = await generationRecordsOf(loaded, cwd, { warn: () => {} });
  const empty =
    records.collections.length === 0 &&
    records.singles.length === 0 &&
    records.components.length === 0 &&
    records.userFields.length === 0;
  if (empty) return true;
  const expected = generateTypesFile({
    cwd,
    outputFile: config.typescript.outputFile,
    config,
    plugins: config.plugins ?? [],
    ...records,
    moduleAugmentation: writesModuleDeclaration(undefined, config),
  });
  const written = await readFile(expected.path, "utf8").catch(() => undefined);
  return written === expected.code;
}

/**
 * The database the environment names, as the migration status reads it: the
 * site's migrations and the plugin's modules it has not applied, and the
 * plugin's lifecycle record.
 */
async function databaseHealth(
  loaded: LoadConfigResult,
  pluginName: string,
  cwd: string
): Promise<DatabaseHealth> {
  const { createCliAdapter } = await import("../../utils/adapter");
  const {
    buildMigrationStatuses,
    migrationEntries,
    pluginModuleEntries,
    readStatusLedger,
  } = await import("../migrate-status");
  const { SchemaEventsRepository } = await import(
    "../../../domains/schema/events/schema-events-repository"
  );
  const { readPluginLifecycle } = await import(
    "../../../domains/schema/ownership/plugin-lifecycle-state"
  );
  const adapter = await createCliAdapter({});
  try {
    const drizzle = adapter as unknown as DrizzleAdapter;
    const { dialect } = adapter;
    const plugins = loaded.config.plugins ?? [];
    // Where `migrate:status` reads them: from the project the command runs in.
    const migrationsDir = resolve(cwd, loaded.config.db.migrationsDir);
    const site = buildMigrationStatuses(
      await migrationEntries({ plugins, migrationsDir, dialect }),
      (await readStatusLedger(drizzle, dialect, undefined, migrationsDir))
        .applied
    );
    const own = buildMigrationStatuses(
      pluginModuleEntries(plugins, pluginName),
      (await readStatusLedger(drizzle, dialect, pluginName)).applied
    );
    const pending = unappliedMigrations([...site, ...own]);
    const installed =
      (await drizzle.tableExists("nextly_schema_events")) &&
      (
        await readPluginLifecycle(
          new SchemaEventsRepository(drizzle.getDrizzle(), dialect),
          []
        )
      ).get(pluginName)?.state === "installed";
    return { pending, installed };
  } finally {
    await adapter.disconnect();
  }
}

/**
 * The migrations a database has not applied: each pending, and each whose
 * last attempt failed or stopped part way, which is as unapplied.
 */
export function unappliedMigrations(
  statuses: readonly { filename: string; status: string }[]
): string[] {
  return statuses
    .filter(
      each =>
        each.status === "pending" ||
        each.status === "failed" ||
        each.status === "unfinished"
    )
    .map(each => each.filename);
}

/** The plugins `plugin` requires that the config does not register. */
function missingRequired(
  plugin: PluginDefinition,
  registered: ReadonlySet<string>
): string[] {
  return Object.keys(plugin.dependsOn ?? {}).filter(
    name => !registered.has(name)
  );
}

/** One check's item. */
const item = (
  check: HealthCheckName,
  outcome: HealthCheckItem["outcome"],
  detail: string | null = null
): HealthCheckItem => ({ check, outcome, detail });

/** Whether the config registers the plugin and each plugin it requires. */
function pluginChecks(
  loaded: LoadConfigResult,
  pluginName: string
): HealthCheckItem[] {
  const plugins = loaded.config.plugins ?? [];
  const plugin = plugins.find(each => each.name === pluginName);
  if (plugin === undefined) {
    return [
      item(
        "plugin-registered",
        "failed",
        `The config does not register ${pluginName}.`
      ),
    ];
  }
  const missing = missingRequired(
    plugin,
    new Set(plugins.map(each => each.name))
  );
  return [
    item("plugin-registered", "passed"),
    missing.length > 0
      ? item(
          "required-plugins",
          "failed",
          `It requires ${missing.join(", ")}, which the config does not register.`
        )
      : item("required-plugins", "passed"),
  ];
}

/** Whether the generated types are what the config generates now. */
async function typesCheck(
  input: HealthCheckInput,
  loaded: LoadConfigResult
): Promise<HealthCheckItem> {
  try {
    const current = await (input.typesCurrent ?? typesMatch)(loaded, input.cwd);
    return current
      ? item("types-current", "passed")
      : item(
          "types-current",
          "failed",
          "The generated types differ from what the config generates now."
        );
  } catch (error) {
    return item("types-current", "failed", said(error));
  }
}

/** Whether the config lists the plugin and holds it back with `enabled: false`. */
const isSwitchedOff = (
  loaded: LoadConfigResult,
  { pluginName }: HealthCheckInput
): boolean =>
  (loaded.config.plugins ?? []).some(
    each => each.name === pluginName && each.enabled === false
  );

/** Whether the database records the plugin installed, as far as one that is on or off can be. */
function recordedInstalled(
  pluginName: string,
  installed: boolean,
  switchedOff: boolean
): HealthCheckItem {
  if (installed) return item("recorded-installed", "passed");
  return switchedOff
    ? item(
        "recorded-installed",
        "warned",
        `${pluginName} is switched off, so its install is not finished.`
      )
    : item(
        "recorded-installed",
        "failed",
        `The database does not record ${pluginName} installed.`
      );
}

/** Whether nothing is pending on the database and the plugin is recorded installed there. */
async function databaseChecks(
  input: HealthCheckInput,
  loaded: LoadConfigResult
): Promise<HealthCheckItem[]> {
  if (input.database === "left-to-build") {
    const why = "The build applies the plugin to the database.";
    return [
      item("no-pending-migrations", "left-to-build", why),
      item("recorded-installed", "left-to-build", why),
    ];
  }
  try {
    const { pending, installed } = await (input.readDatabase ?? databaseHealth)(
      loaded,
      input.pluginName,
      input.cwd
    );
    return [
      pending.length === 0
        ? item("no-pending-migrations", "passed")
        : item(
            "no-pending-migrations",
            "failed",
            `Not applied yet: ${pending.join(", ")}.`
          ),
      recordedInstalled(
        input.pluginName,
        installed,
        isSwitchedOff(loaded, input)
      ),
    ];
  } catch (error) {
    return [
      item("no-pending-migrations", "failed", said(error)),
      item("recorded-installed", "not-run", "The database could not be read."),
    ];
  }
}

/** The checks so far, with every later one not run for `why`. */
function withRestNotRun(
  checks: HealthCheckItem[],
  why: string
): HealthCheckItem[] {
  const asked = new Set(checks.map(each => each.check));
  return [
    ...checks,
    ...HEALTH_CHECKS.filter(check => !asked.has(check)).map(check =>
      item(check, "not-run", why)
    ),
  ];
}

/** The answer the checks give: passed when none failed. */
const resultOf = (checks: HealthCheckItem[]): HealthCheckResult => ({
  passed: !checks.some(each => each.outcome === "failed"),
  checks,
});

/**
 * The conflicting files the project has, named with their reasons as a
 * warning; none where the plugin declares none.
 */
async function conflictChecks(
  input: HealthCheckInput
): Promise<HealthCheckItem[]> {
  const declared = input.conflictingFiles ?? [];
  if (declared.length === 0) return [];
  const present = await presentConflicts(input.cwd, {
    conflictingFiles: declared,
  });
  return [
    present.length === 0
      ? item("conflicting-files", "passed")
      : item(
          "conflicting-files",
          "warned",
          present
            .map(
              each =>
                `${each.path} is yours and stops the plugin working: ${each.reason}. It is kept, never deleted.`
            )
            .join(" ")
        ),
  ];
}

/** Runs the health check. */
export async function runHealthCheck(
  input: HealthCheckInput
): Promise<HealthCheckResult> {
  const checks = await projectChecks(input);
  return resultOf([...checks.checks, ...(await conflictChecks(input))]);
}

/** The checks of the config, the plugin, the types and the database. */
async function projectChecks(
  input: HealthCheckInput
): Promise<HealthCheckResult> {
  // A fresh load: what an earlier step read is not taken for what is there now.
  clearConfigCache();
  let loaded: LoadConfigResult;
  try {
    loaded = await loadConfig({ configPath: input.config, cwd: input.cwd });
  } catch (error) {
    return resultOf(
      withRestNotRun(
        [item("config-loads", "failed", said(error))],
        "The config did not load."
      )
    );
  } finally {
    clearConfigCache();
  }
  const registered = pluginChecks(loaded, input.pluginName);
  const checks = [item("config-loads", "passed"), ...registered];
  if (registered[0].outcome === "failed") {
    return resultOf(withRestNotRun(checks, "The plugin is not registered."));
  }
  return resultOf([
    ...checks,
    await typesCheck(input, loaded),
    ...(await databaseChecks(input, loaded)),
    item(
      "doctor",
      "not-run",
      "nextly doctor is not part of this release of Nextly."
    ),
  ]);
}
