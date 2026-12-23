/**
 * The last step of `nextly upgrade`: once the packages have moved, the coding tools' entries Nextly
 * wrote are brought up to date by the release just installed, `nextly agents setup --refresh`.
 *
 * Run by the new release, not this process: the code running `nextly upgrade` is the release the
 * project had, and the entries a refresh writes (the MCP entry's form, the rules from the operation
 * list) are the new release's. So the step starts the project's own `nextly` bin, now the new one,
 * with Node itself, which needs no shell or shim on any operating system. It runs only where a
 * coding tool's files hold something Nextly set up, and a refresh that fails leaves the upgrade
 * done: the packages have moved, and the line says how to run it again.
 *
 * @module cli/commands/upgrade-coding-tools
 * @experimental
 */
import { spawn } from "node:child_process";

import { setUpBefore } from "../agents-setup/plan";
import { projectNextlyBin } from "../agents-setup/project-nextly";

/** The refresh as the person runs it themselves. */
const REFRESH_COMMAND = "npx nextly agents setup --refresh";

/** What the step needs from outside, replaceable in a test. */
export interface CodingToolsRefreshDeps {
  /** Runs `args` with Node in `cwd`, its output on this terminal, answering its exit code. */
  runNode(args: readonly string[], cwd: string): Promise<number>;
  log(line: string): void;
  warn(line: string): void;
}

/**
 * Brings the coding tools' Nextly entries in `projectDir` up to date with the release now installed,
 * where any were set up; `dryRun` only says it would.
 */
export async function refreshCodingTools(
  projectDir: string,
  dryRun: boolean,
  deps: CodingToolsRefreshDeps
): Promise<void> {
  if (!setUpBefore(projectDir)) return;
  if (dryRun) {
    deps.log(
      `Then \`${REFRESH_COMMAND}\` would bring the coding tools' Nextly entries up to date with the new release.`
    );
    return;
  }
  const bin = projectNextlyBin(projectDir);
  if (bin === undefined) {
    deps.warn(
      `The coding tools' Nextly entries were not brought up to date: no nextly is installed here to run it. Run \`${REFRESH_COMMAND}\` once it is.`
    );
    return;
  }
  const code = await deps.runNode(
    [bin, "agents", "setup", "--refresh", "--yes"],
    projectDir
  );
  if (code !== 0) {
    deps.warn(
      `Bringing the coding tools' Nextly entries up to date ended with exit code ${String(code)}; the packages have moved. Run \`${REFRESH_COMMAND}\` to try again.`
    );
  }
}

/** Node itself, on this terminal. */
export const REAL_REFRESH_RUNNER: CodingToolsRefreshDeps["runNode"] = (
  args,
  cwd
) =>
  new Promise(done => {
    const child = spawn(process.execPath, [...args], { cwd, stdio: "inherit" });
    child.on("error", () => done(1));
    child.on("close", code => done(code ?? 1));
  });
