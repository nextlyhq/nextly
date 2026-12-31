/**
 * Runs the new project's own `nextly` CLI, through the package manager that
 * installed it and in the environment the project's `.env` decides. Every
 * step after the install that calls the CLI (adding a feature, writing the
 * types, writing the first migration) runs it this way.
 *
 * @module installers/project-cli
 */
import { readFile } from "node:fs/promises";
import path from "node:path";

import { execa } from "execa";

import type { PackageManager } from "../types";
import { binaryRunner } from "../utils/package-manager-commands";

/** Runs a command in the project with exactly `env`, nothing inherited beside it. */
export type RunCommand = (
  file: string,
  args: readonly string[],
  cwd: string,
  env: NodeJS.ProcessEnv
) => Promise<void>;

export const runInProject: RunCommand = async (file, args, cwd, env) => {
  await execa(file, [...args], { cwd, env, extendEnv: false });
};

/** A `nextly` command of the project's: how it is run, and how it is shown. */
export interface ProjectCommand {
  file: string;
  args: string[];
  /** As a person types it in the project. */
  shown: string;
}

/** `nextly <args>` run with `packageManager`'s binary runner. */
export function nextlyCommand(
  packageManager: PackageManager,
  args: readonly string[]
): ProjectCommand {
  const runner = binaryRunner(packageManager);
  const [file, ...prefix] = runner.split(" ");
  return {
    file,
    args: [...prefix, "nextly", ...args],
    shown: [runner, "nextly", ...args].join(" "),
  };
}

/** How many of the command's last output lines a failure carries. */
const DIAGNOSTIC_LINES = 20;

/**
 * Why a command failed: the exit it ended with, and the end of what it said,
 * error output first. The exit alone ("Command failed with exit code 1")
 * names no cause; the command's own words do. The caller redacts the result
 * before showing it.
 */
export function failureReason(error: unknown): string {
  const failed = error as {
    shortMessage?: string;
    message?: string;
    stderr?: unknown;
    stdout?: unknown;
  };
  const exit = failed.shortMessage ?? failed.message ?? String(error);
  const said = [failed.stderr, failed.stdout].find(
    (text): text is string => typeof text === "string" && text.trim() !== ""
  );
  if (said === undefined) return exit;
  const last = said.trimEnd().split(/\r?\n/).slice(-DIAGNOSTIC_LINES);
  return `${exit}\n${last.join("\n")}`;
}

/**
 * Every variable Nextly reads a database from: the app URL and its direct
 * pair, for each name a host sets, and the dialect.
 */
const DATABASE_VARIABLES = [
  "DATABASE_URL",
  "DATABASE_URL_UNPOOLED",
  "POSTGRES_URL",
  "POSTGRES_URL_NON_POOLING",
  "DB_DIALECT",
];

/** The names `.env` in `cwd` sets, or none where it has no `.env`. */
async function envFileNames(cwd: string): Promise<string[]> {
  const text = await readFile(path.join(cwd, ".env"), "utf-8").catch(
    (error: { code?: string }) => {
      if (error.code === "ENOENT") return "";
      throw error;
    }
  );
  return text
    .split(/\r?\n/)
    .map(
      line => /^\s*(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=/.exec(line)?.[1]
    )
    .filter((name): name is string => name !== undefined);
}

/**
 * What an installer started by `npm exec --package=<spec>` or `npm exec -c`
 * was itself to install or call, as npm hands it on in the environment (in
 * lower case). The project's own `npx --no nextly …` reads them as its own: a
 * package it must install, which `--no` refuses, or a command to run in place
 * of `nextly`, which npm refuses beside one. They describe how the installer
 * was started, not the project's command.
 */
const NPM_EXEC_START = new Set(["npm_config_package", "npm_config_call"]);

/**
 * The environment the project's own CLI runs in: this process's, without the
 * database variables, without anything the project's `.env` sets, and without
 * the installer's own `npm exec` start (`NPM_EXEC_START`). The CLI lets the
 * process environment win over `.env`, so a `DATABASE_URL` left in the shell
 * would otherwise send the plugin's tables to another database than the one
 * the installer checked and wrote. npm reads its settings from the environment
 * whatever their letter case, and Windows names them in any, so the start's
 * names go in any case. Every other npm setting (registry, proxy, cache, auth)
 * stays, so the project's CLI reaches what the installer reached.
 */
export async function projectEnvironment(
  cwd: string,
  inherited: NodeJS.ProcessEnv = process.env
): Promise<NodeJS.ProcessEnv> {
  const owned = new Set([...DATABASE_VARIABLES, ...(await envFileNames(cwd))]);
  return Object.fromEntries(
    Object.entries(inherited).filter(
      ([name]) => !owned.has(name) && !NPM_EXEC_START.has(name.toLowerCase())
    )
  );
}
