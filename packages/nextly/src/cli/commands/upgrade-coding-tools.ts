/**
 * The last step of `nextly upgrade`: once the packages have moved, the coding tools' entries Nextly
 * wrote are brought up to date by the release just installed, `nextly agents setup --refresh`.
 *
 * Run by the new release, not this process: the code running `nextly upgrade` is the release the
 * project had, and the entries a refresh writes (the MCP entry's pinned version, the rules from the
 * operation list) are the new release's. So the step starts the project's own `nextly` bin, now the
 * new one, with Node itself, which needs no shell or shim on any operating system, with its
 * standard input closed: under `--yes` a refresh asks nothing, so the upgrade can never wait on a
 * question nobody sees. It runs only where Nextly's record shows a coding tool was set up.
 *
 * It answers a typed outcome for the caller to report (a JSON document can carry it), and never
 * throws: a refresh that fails leaves the upgrade done, the packages moved, with a line saying how
 * to run it again.
 *
 * @module cli/commands/upgrade-coding-tools
 * @experimental
 */
import { spawn, type StdioOptions } from "node:child_process";

import { setUpBefore } from "../agents-setup/plan";
import { projectNextlyBin } from "../agents-setup/project-nextly";

/** The refresh as the person runs it themselves. */
const REFRESH_COMMAND = "npx --no nextly agents setup --refresh";

/** How the refresh ended. */
export type CodingToolsRefresh =
  | { readonly kind: "not-set-up" | "would-refresh" | "refreshed" | "no-bin" }
  | {
      readonly kind: "failed";
      /** The refresh's exit code, or the code of the error that stopped it before it ran. */
      readonly code: number | string;
    };

/** What the step is given. */
export interface CodingToolsRefreshInput {
  /** The project folder, absolute. */
  readonly projectDir: string;
  /** Only say what would run. */
  readonly dryRun: boolean;
  /** The configuration file the upgrade was given (`--config`), passed on to the refresh. */
  readonly configPath?: string;
}

/** What the step needs from outside, replaceable in a test. */
export interface CodingToolsRefreshDeps {
  /** Runs `args` with Node in `cwd`, answering its exit code. */
  runNode(args: readonly string[], cwd: string): Promise<number>;
  log(line: string): void;
  warn(line: string): void;
}

/** The warning for a refresh that didn't finish, worded so an older release isn't promised one. */
function failedLine(why: string): string {
  return `${why}; the packages have moved. If this release has \`nextly agents setup\`, run \`${REFRESH_COMMAND}\` to bring the coding tools' Nextly entries up to date.`;
}

/** The code an error that stopped the step carries, for its outcome. */
function codeOf(error: unknown): string {
  return typeof error === "object" && error !== null && "code" in error
    ? String(error.code)
    : "UNEXPECTED_ERROR";
}

/**
 * Brings the coding tools' Nextly entries in the project up to date with the release now installed,
 * where any were set up; a dry run only says it would. Answers how it ended.
 */
export async function refreshCodingTools(
  input: CodingToolsRefreshInput,
  deps: CodingToolsRefreshDeps
): Promise<CodingToolsRefresh> {
  try {
    if (!setUpBefore(input.projectDir)) return { kind: "not-set-up" };
    if (input.dryRun) {
      deps.log(
        `Then \`${REFRESH_COMMAND}\` would bring the coding tools' Nextly entries up to date with the new release.`
      );
      return { kind: "would-refresh" };
    }
    const bin = projectNextlyBin(input.projectDir);
    if (bin === undefined) {
      deps.warn(
        failedLine(
          "No nextly is installed here to bring the coding tools' entries up to date"
        )
      );
      return { kind: "no-bin" };
    }
    const code = await deps.runNode(
      [
        bin,
        "agents",
        "setup",
        "--refresh",
        "--yes",
        ...(input.configPath === undefined
          ? []
          : ["--config", input.configPath]),
      ],
      input.projectDir
    );
    if (code === 0) return { kind: "refreshed" };
    deps.warn(
      failedLine(
        `Bringing the coding tools' Nextly entries up to date ended with exit code ${String(code)}`
      )
    );
    return { kind: "failed", code };
  } catch (error) {
    deps.warn(
      failedLine(
        `Bringing the coding tools' Nextly entries up to date stopped (${codeOf(error)})`
      )
    );
    return { kind: "failed", code: codeOf(error) };
  }
}

/** Standard input closed; its output where `stdio` says, this terminal by default. */
const REFRESH_STDIO: StdioOptions = ["ignore", "inherit", "inherit"];

/** A runner that starts Node itself with `stdio`. */
export function nodeRunner(
  stdio: StdioOptions = REFRESH_STDIO
): CodingToolsRefreshDeps["runNode"] {
  return (args, cwd) =>
    new Promise(done => {
      const child = spawn(process.execPath, [...args], { cwd, stdio });
      child.on("error", () => done(1));
      child.on("close", code => done(code ?? 1));
    });
}
