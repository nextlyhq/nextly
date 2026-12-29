/**
 * Finding `@nextlyhq/plugin-mcp` for `nextly mcp`: in the project, at exactly core's version, and
 * offering to install that version where a person at a terminal is missing it.
 *
 * Core holds no MCP library: the server is the package's `./stdio` export, found the way Node
 * finds any package from the project's folder and loaded by its file. Nothing here fetches or
 * runs a package the project does not have: the one install it can make is `nextly add`'s own
 * package-manager run, for core's exact version, after a person at a terminal said yes.
 *
 * @module cli/commands/mcp-package
 * @experimental
 */
import { existsSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join, resolve } from "node:path";

import * as clack from "@clack/prompts";

import { canPrompt } from "../../domains/schema/migrate/can-prompt";
import { NextlyError } from "../../errors/nextly-error";
import {
  MCP_PACKAGE,
  mcpInstallFailed,
  mcpPackageMissing,
  mcpPackageVersion,
} from "../errors/areas/mcp";
import type { CliError } from "../errors/cli-error";
import { exitStopped } from "../utils/stop-with-command";

import type { McpServing, McpStartOptions } from "./mcp-door";
import { buildInstallArgs, runInstall } from "./plugins-add/run-install";
import { detectPackageManager } from "./upgrade-packages/package-manager";

/** What the project holds of the package. */
export type FoundPackage =
  | { readonly kind: "missing" }
  | { readonly kind: "other-version"; readonly version: string }
  | { readonly kind: "found"; readonly stdioEntry: string };

/** The parts of a package manifest read here. */
interface Manifest {
  readonly name?: unknown;
  readonly version?: unknown;
}

/** The manifest at `path`, or undefined where there is none or it can't be read as one. */
function manifestAt(path: string): Manifest | undefined {
  if (!existsSync(path)) return undefined;
  try {
    const parsed: unknown = JSON.parse(readFileSync(path, "utf8"));
    return typeof parsed === "object" && parsed !== null ? parsed : undefined;
  } catch {
    return undefined;
  }
}

/**
 * The folders whose `node_modules` a package of the project is looked for in: the project's own,
 * then each folder above it, as Node's ESM resolution looks. Never `NODE_PATH` or a global
 * folder, which a package manager's command shim can set to its own store: a package found there
 * is not one the project installed.
 */
function projectFolders(projectRoot: string): string[] {
  const folders: string[] = [];
  for (let at = resolve(projectRoot); ; at = dirname(at)) {
    folders.push(at);
    if (dirname(at) === at) return folders;
  }
}

/**
 * What `projectRoot` holds of `@nextlyhq/plugin-mcp`, judged against `coreVersion`: missing, at
 * another version, or at that version with its `./stdio` export's file.
 *
 * The package is looked for in each `node_modules` from the project's folder up
 * (`projectFolders`), reading its manifest by path, so a version whose exports have no `./stdio`
 * still reads as another version rather than as missing. Only at core's version is `./stdio`
 * resolved, through the package's own exports, from the folder it was found under.
 */
export function findMcpPackage(
  projectRoot: string,
  coreVersion: string
): FoundPackage {
  for (const folder of projectFolders(projectRoot)) {
    const manifest = manifestAt(
      join(folder, "node_modules", MCP_PACKAGE, "package.json")
    );
    if (manifest === undefined || manifest.name !== MCP_PACKAGE) continue;
    const version =
      typeof manifest.version === "string" ? manifest.version : "unknown";
    if (version !== coreVersion) return { kind: "other-version", version };
    try {
      return {
        kind: "found",
        stdioEntry: createRequire(join(folder, "package.json")).resolve(
          `${MCP_PACKAGE}/stdio`
        ),
      };
    } catch {
      // At core's version the package publishes `./stdio`, so a package that doesn't is not the
      // one released at this version: reported as another version, never loaded.
      return { kind: "other-version", version };
    }
  }
  return { kind: "missing" };
}

/** The install that adds the package at `version` to `projectRoot`, as its package manager runs it. */
export interface McpInstall {
  readonly manager: string;
  readonly args: readonly string[];
  /**
   * Where the package manager runs: the project's own folder, as `nextly add` runs it, so the
   * dependency is recorded in the project's manifest, even where the project is a member of a
   * workspace whose lockfile is above it.
   */
  readonly root: string;
  /** The command as a person types it. */
  readonly text: string;
}

/**
 * The install of `@nextlyhq/plugin-mcp@<version>` for `projectRoot`, with the project's package
 * manager (found from its lockfile, a workspace's above it included), as a development dependency
 * recorded at exactly that version, run in `projectRoot`: `nextly add`'s own arguments and folder,
 * so the two commands install a package the same way.
 */
export function mcpInstallFor(
  projectRoot: string,
  version: string
): McpInstall {
  const detected = detectPackageManager(projectRoot);
  const args = buildInstallArgs(
    detected.manager,
    `${MCP_PACKAGE}@${version}`,
    true,
    true
  );
  return {
    manager: detected.manager,
    args,
    root: projectRoot,
    text: [detected.manager, ...args].join(" "),
  };
}

/**
 * Runs `install`, answering the package manager's exit code. Asked to stop while it runs, the
 * command ends there as interrupted (exit 130), whatever code the package manager ends with, so
 * nothing that follows an install is done after a stop; `stopped` is what it says of the state
 * it leaves.
 */
export async function runMcpInstall(
  install: McpInstall,
  stopped: string
): Promise<{ readonly code: number }> {
  const ran = await runInstall(install.manager, install.args, install.root);
  if (ran.stopped) await exitStopped(() => stopped);
  return { code: ran.code };
}

/** The refusal for what the project holds of the package, naming the install that fixes it. */
function packageRefusal(
  found: Exclude<FoundPackage, { kind: "found" }>,
  install: McpInstall
): CliError {
  return found.kind === "missing"
    ? mcpPackageMissing(install.text)
    : mcpPackageVersion(found.version, install.text);
}

/** What the offer needs from outside: whether a person can be asked, asking, and installing. */
export interface OfferDeps {
  canAsk(): boolean;
  ask(question: string): Promise<boolean>;
  install(install: McpInstall): Promise<{ code: number }>;
  /** A line on standard error. */
  write(line: string): void;
}

/** How the offer ended: installed (the command stops, to be started again), or the refusal. */
export type OfferEnding =
  | { readonly kind: "installed" }
  | { readonly kind: "refused"; readonly error: CliError };

/**
 * Where the project lacks the package at core's version: for a person at a terminal, asks to
 * install exactly `install` and, given yes, runs it and says to restart the coding tool. Without
 * a person to ask (a coding tool, CI, `--non-interactive`), or given no, nothing is installed and
 * the refusal names the install. Nothing is installed without that yes, and never another version.
 */
export async function offerInstall(
  found: Exclude<FoundPackage, { kind: "found" }>,
  install: McpInstall,
  deps: OfferDeps
): Promise<OfferEnding> {
  const refusal = packageRefusal(found, install);
  if (!deps.canAsk()) return { kind: "refused", error: refusal };
  const what =
    found.kind === "missing"
      ? `${MCP_PACKAGE} is not installed in this project.`
      : `${MCP_PACKAGE} ${found.version} is installed, which is not the version of nextly in this project.`;
  if (!(await deps.ask(`${what} Install it now with \`${install.text}\`?`))) {
    return { kind: "refused", error: refusal };
  }
  const ran = await deps.install(install);
  if (ran.code !== 0) {
    return { kind: "refused", error: mcpInstallFailed(install.text, ran.code) };
  }
  deps.write(
    `Installed ${MCP_PACKAGE}. Restart your coding tool so it starts \`nextly mcp\` again.`
  );
  return { kind: "installed" };
}

/** The offer's outside world as a real run meets it: the terminal on standard error, and the package manager. */
export const REAL_OFFER_DEPS: OfferDeps = {
  canAsk: canPrompt,
  ask: async question => {
    // On standard error: standard output is kept for protocol messages, whoever is listening.
    const answer = await clack.confirm({
      message: question,
      initialValue: false,
      output: process.stderr,
    });
    return answer === true;
  },
  install: install =>
    runMcpInstall(
      install,
      `${MCP_PACKAGE} may be installed in part. Run \`${install.text}\` to finish.`
    ),
  write: line => {
    process.stderr.write(`${line}\n`);
  },
};

/** The stdio export's entry, loaded from its file: the module `nextly mcp` hands its door to. */
export interface StdioModule {
  startStdioServer<Caller>(
    options: McpStartOptions<Caller>
  ): Promise<McpServing>;
}

/** Loads the stdio export from `entry`, the file `findMcpPackage` resolved. */
export async function loadStdioModule(entry: string): Promise<StdioModule> {
  const { pathToFileURL } = await import("node:url");
  const loaded: unknown = await import(pathToFileURL(entry).href);
  if (
    typeof loaded !== "object" ||
    loaded === null ||
    typeof (loaded as { startStdioServer?: unknown }).startStdioServer !==
      "function"
  ) {
    throw NextlyError.internal({
      logContext: {
        reason: "mcp-stdio-entry-unreadable",
        entry: dirname(entry),
      },
    });
  }
  return loaded as StdioModule;
}
