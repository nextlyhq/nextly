/**
 * Makes a new project's git repository together with its first commit, which
 * holds every file the project's `.gitignore` admits, as `git add -A` takes
 * them. A repository is made only with its commit: where git is missing or
 * the commit cannot be made, the repository started is removed again, and
 * the caller names the commands that make it by hand.
 *
 * @module installers/first-commit
 */
import path from "node:path";

import { execa } from "execa";
import fs from "fs-extra";

import { onPath } from "../utils/on-path";

import { failureReason } from "./project-cli";

/** The first commit's message. */
const FIRST_COMMIT_MESSAGE = "Initial commit from create-nextly-app";

/** The git commands that make the first commit, each with its arguments. */
const GIT_STEPS: readonly (readonly string[])[] = [
  ["init"],
  ["add", "-A"],
  ["commit", "-m", FIRST_COMMIT_MESSAGE],
];

/** The commands that make the repository and its first commit, as typed. */
export function firstCommitCommands(): string[] {
  return GIT_STEPS.map(args =>
    ["git", ...args.map(arg => (arg.includes(" ") ? `"${arg}"` : arg))].join(
      " "
    )
  );
}

/** How making the first commit ended. */
export type FirstCommit = { made: true } | { made: false; why: string };

/** Runs git in `cwd` with `env`, nothing inherited beside it. */
export type RunGit = (
  args: readonly string[],
  cwd: string,
  env: NodeJS.ProcessEnv
) => Promise<void>;

const runGit: RunGit = async (args, cwd, env) => {
  await execa("git", [...args], { cwd, env, extendEnv: false });
};

/**
 * Variables that point git at another repository than the folder it runs
 * in. A scaffold started from a git hook inherits them, and `git init` would
 * then write into that repository instead of making the project's own.
 */
const REPOSITORY_VARIABLES = new Set([
  "GIT_DIR",
  "GIT_WORK_TREE",
  "GIT_INDEX_FILE",
  "GIT_OBJECT_DIRECTORY",
  "GIT_ALTERNATE_OBJECT_DIRECTORIES",
  "GIT_COMMON_DIR",
  "GIT_NAMESPACE",
  "GIT_PREFIX",
]);

/** This process's environment, without what points git at another repository. */
function gitEnvironment(inherited: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  return Object.fromEntries(
    Object.entries(inherited).filter(
      ([name]) => !REPOSITORY_VARIABLES.has(name)
    )
  );
}

/** Git's words when it has no name or email to commit with. */
const NO_IDENTITY =
  /tell me who you are|identity unknown|no (?:name|email) was given|unable to auto-detect/i;

/**
 * Why a git step failed, in a sentence for the person. A missing git is no
 * `ENOENT` on Windows, where the command line answers for it, in the system's
 * own language: PATH says it there.
 */
function whyGitFailed(
  args: readonly string[],
  error: unknown,
  env: NodeJS.ProcessEnv
): string {
  if ((error as { code?: string }).code === "ENOENT" || !onPath("git", env)) {
    return "git is not installed";
  }
  const reason = failureReason(error);
  if (NO_IDENTITY.test(reason)) {
    return "git has no name and email to commit with (set them with git config --global user.name and git config --global user.email)";
  }
  return `git ${args[0]} failed: ${reason}`;
}

/**
 * Initialises a repository in `cwd` and commits every file its `.gitignore`
 * admits. The caller has checked that `cwd` is not inside a repository. On a
 * failure the `.git` folder started here is removed, so no repository is
 * left without its first commit.
 */
export async function makeFirstCommit(
  cwd: string,
  run: RunGit = runGit,
  inherited: NodeJS.ProcessEnv = process.env
): Promise<FirstCommit> {
  const env = gitEnvironment(inherited);
  for (const args of GIT_STEPS) {
    try {
      await run(args, cwd, env);
    } catch (error) {
      await fs.remove(path.join(cwd, ".git"));
      return { made: false, why: whyGitFailed(args, error, env) };
    }
  }
  return { made: true };
}
