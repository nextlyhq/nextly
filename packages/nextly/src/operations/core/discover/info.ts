/**
 * `nextly info`: what a bug report or an agent needs to know about the project in one place.
 * Nextly's version and every installed Nextly package's, Node, the package manager, the operating
 * system, the configuration file, the mode, the database the run would use as the run's line names
 * it (never a credential), the plugins, the collections and Singles counted, and the version the
 * coding tools' Nextly server starts where Nextly set them up, said where it isn't the project's.
 *
 * Project work: it reads the project's files and configuration, never a site's data, opens no
 * database and writes nothing. Outside a project it reports what it can and says there is none.
 *
 * @module operations/core/discover/info
 * @experimental
 */
import { existsSync, readFileSync } from "node:fs";
import { arch, platform, release } from "node:os";
import { dirname, join } from "node:path";

import { z } from "zod";

import { projectRecord, serverStateOf } from "../../../cli/agents-setup/drift";
import { driftLine } from "../../../cli/agents-setup/record";
import {
  CLI_MODES,
  modeLine,
  readMode,
  runDatabaseTarget,
} from "../../../cli/environment";
import { getCoreVersion } from "../../../plugins/core-version";
import { defineOperation } from "../../definition";

import { loadProjectConfig } from "./catalogue";
import { DISCOVERY_PERMISSION, READS_ONLY } from "./commands";

const OUTPUT = z.object({
  nextly: z.object({ version: z.string() }),
  /** Each Nextly package the project depends on, with the version installed; null where none is. */
  packages: z.array(
    z.object({ name: z.string(), version: z.string().nullable() })
  ),
  node: z.string(),
  /** The package manager the project is installed with; null outside a project. */
  packageManager: z.string().nullable(),
  os: z.object({ platform: z.string(), release: z.string(), arch: z.string() }),
  /** The folder the run read. */
  folder: z.string(),
  /** The configuration file, relative to the folder; null outside a project. */
  config: z.string().nullable(),
  mode: z.enum(CLI_MODES),
  /**
   * The database the run would use, as its line names it: the line itself, the target, the
   * dialect and whether it is on this machine. Never a user name, a password or a query
   * parameter. Null where no environment was read.
   */
  target: z
    .object({
      line: z.string(),
      database: z.string(),
      dialect: z.string().nullable(),
      place: z.enum(["local", "live"]),
    })
    .nullable(),
  plugins: z.array(z.object({ name: z.string(), enabled: z.boolean() })),
  /** Counted from the configuration, its plugins' included; null outside a project. */
  collections: z.number().int().nullable(),
  singles: z.number().int().nullable(),
  /**
   * The coding tools Nextly set up (`nextly agents setup`), from its record: the version their
   * `nextly` server starts (the one that differs, where one does) and whether it is this project's.
   * Null where Nextly set up none.
   */
  codingTools: z
    .object({ server: z.string(), matches: z.boolean() })
    .nullable(),
});

type Info = z.output<typeof OUTPUT>;

/** Whether `name` is one of Nextly's own packages. */
function isNextlyPackage(name: string): boolean {
  return name === "nextly" || name.startsWith("@nextlyhq/");
}

/** `path` read as a JSON object, or undefined where it can't be. */
function readJson(path: string): Record<string, unknown> | undefined {
  try {
    const value: unknown = JSON.parse(readFileSync(path, "utf8"));
    return typeof value === "object" && value !== null && !Array.isArray(value)
      ? (value as Record<string, unknown>)
      : undefined;
  } catch {
    return undefined;
  }
}

/** The names `manifest` depends on, development dependencies included. */
function dependencyNames(
  manifest: Record<string, unknown> | undefined
): string[] {
  const names = new Set<string>();
  for (const field of ["dependencies", "devDependencies"]) {
    const deps = manifest?.[field];
    if (typeof deps === "object" && deps !== null) {
      for (const name of Object.keys(deps)) names.add(name);
    }
  }
  return [...names];
}

/**
 * The version of `name` installed for the project in `folder`, as Node would find it: in the
 * nearest `node_modules` holding it, from the folder up. Null where none holds it.
 */
function installedVersion(folder: string, name: string): string | null {
  for (let at = folder; ; at = dirname(at)) {
    const manifest = join(at, "node_modules", name, "package.json");
    if (existsSync(manifest)) {
      const version = readJson(manifest)?.version;
      return typeof version === "string" ? version : null;
    }
    if (dirname(at) === at) return null;
  }
}

/** Each Nextly package the project in `folder` depends on, with the version installed. */
function nextlyPackages(folder: string): Info["packages"] {
  return dependencyNames(readJson(join(folder, "package.json")))
    .filter(isNextlyPackage)
    .sort()
    .map(name => ({ name, version: installedVersion(folder, name) }));
}

/** The run's database as `info` reports it, or null where no environment was read. */
function targetOf(): Info["target"] {
  const database = runDatabaseTarget();
  const line = modeLine();
  if (database === undefined || line === undefined) return null;
  return {
    line,
    database: database.target,
    dialect: database.dialect ?? null,
    place: database.place,
  };
}

/** The packages, as a person reads them. */
function packagesText(info: Info): string {
  if (info.packages.length === 0) return "none listed in package.json";
  return info.packages
    .map(pkg => `${pkg.name} ${pkg.version ?? "(not installed)"}`)
    .join(", ");
}

/** The plugins, as a person reads them. */
function pluginsText(info: Info): string {
  if (info.config === null) return "none (no project)";
  if (info.plugins.length === 0) return "none";
  return info.plugins
    .map(plugin => `${plugin.name}${plugin.enabled ? "" : " (off)"}`)
    .join(", ");
}

/** `count` with its noun: `1 Single`, `2 collections`. */
function counted(count: number, one: string, many: string): string {
  return `${count} ${count === 1 ? one : many}`;
}

/** The collections and Singles counted, as a person reads them. */
function contentText(info: Info): string {
  if (info.collections === null || info.singles === null) {
    return "none (no project)";
  }
  return `${counted(info.collections, "collection", "collections")}, ${counted(info.singles, "Single", "Singles")}`;
}

/** The coding tools' server, as a person reads it: its version, or the line saying it is behind. */
function codingToolsText(info: Info): string {
  if (info.codingTools === null) return "none set up by Nextly";
  return info.codingTools.matches
    ? `Nextly server ${info.codingTools.server}`
    : driftLine(info.codingTools.server, info.nextly.version);
}

/** Each fact `info` reports, as a person reads it: a name, then its value. */
function infoText(info: Info): string[] {
  const rows: [string, string][] = [
    ["Nextly", info.nextly.version],
    ["Packages", packagesText(info)],
    ["Node", info.node],
    ["Package manager", info.packageManager ?? "none (no project)"],
    ["OS", `${info.os.platform} ${info.os.release} ${info.os.arch}`],
    ["Folder", info.folder],
    ["Config", info.config ?? "none found: not a Nextly project"],
    ["Mode", info.mode],
    ["Target", info.target?.line ?? "not read"],
    ["Plugins", pluginsText(info)],
    ["Content", contentText(info)],
    ["Coding tools", codingToolsText(info)],
  ];
  const width = Math.max(...rows.map(([name]) => name.length));
  return rows.map(([name, value]) => `${name.padEnd(width)}  ${value}`);
}

/** The coding tools' server in `folder`, from Nextly's record, or null where it set up none. */
function codingToolsOf(folder: string): Info["codingTools"] {
  const record = projectRecord(folder);
  return record === undefined
    ? null
    : (serverStateOf(record, getCoreVersion()) ?? null);
}

export const infoOperation = defineOperation({
  id: "info",
  version: 1,
  command: ["info"],
  aliases: [],
  summary:
    "Show versions, config, mode, database target and counts, for bug reports",
  description:
    "Reports Nextly's version and every installed Nextly package's, Node, the package manager, the operating system, the configuration file, the mode, the database the run would use as its line names it (never a user name or password), the plugins, the collections and Singles counted, and the version the coding tools' Nextly server starts where `nextly agents setup` set them up, saying when it isn't the project's. Reads the project's files and configuration; opens no database and changes nothing. Outside a project it reports what it can and says there is none.",
  input: z.object({}),
  output: OUTPUT,
  level: "read",
  showsSiteData: false,
  effects: READS_ONLY,
  doors: ["local"],
  permission: DISCOVERY_PERMISSION,
  dryRun: false,
  long: false,
  examples: [
    { summary: "This project's versions, config and target", input: {} },
  ],
  exitCodes: [],
  source: { kind: "core" },
  stability: "experimental",
  run: async context => {
    const folder = process.cwd();
    // The configuration file `--config` names, where one is named.
    const project = await loadProjectConfig(folder, context.configPath);
    const manager =
      project === undefined
        ? null
        : // shared/lib, not the CLI's package-manager module: this operation
          // is in a running site's graph through the command door, and the
          // CLI module carries helpers that end the process.
          (
            await import("../../../shared/lib/project-package-manager")
          ).detectPackageManager(folder).manager;
    return {
      nextly: { version: getCoreVersion() },
      packages: nextlyPackages(folder),
      node: process.versions.node,
      packageManager: manager,
      os: { platform: platform(), release: release(), arch: arch() },
      folder,
      config: project?.facts.file ?? null,
      mode: readMode(undefined, process.env.NODE_ENV),
      target: targetOf(),
      plugins: project === undefined ? [] : [...project.facts.plugins],
      collections: project?.facts.collections ?? null,
      singles: project?.facts.singles ?? null,
      codingTools: codingToolsOf(folder),
    };
  },
  text: infoText,
});
