/**
 * The last step of `nextly upgrade` and of `nextly plugins add`: once the packages have moved, or
 * the plugin is added, the coding tools' entries Nextly wrote are brought up to date by the release
 * installed, `nextly agents setup --refresh`, so a new release's or a new plugin's commands get
 * their rules (a plugin's command that writes is never left under an older read's allow rule).
 *
 * Run by the new release, not this process: the code running `nextly upgrade` is the release the
 * project had, and the entries a refresh writes (the MCP entry's pinned version, the rules from the
 * operation list) are the new release's. So the step starts the project's own `nextly` bin, now the
 * new one, with Node itself, which needs no shell or shim on any operating system, with its
 * standard input closed: under `--yes` a refresh asks nothing, so the run can never wait on a
 * question nobody sees. It runs with `--json`, and its document gives each entry and rule it added,
 * changed or took out, which the step says line by line. It runs only where Nextly's record shows a
 * coding tool was set up; after a plugin is added with none set up, a line says how to set them up.
 *
 * It answers a typed outcome for the caller to report (a JSON document can carry it), and never
 * throws: a refresh that fails leaves the upgrade or the plugin done, with a line saying how to run
 * it again.
 *
 * @module cli/commands/upgrade-coding-tools
 * @experimental
 */
import { spawn, type StdioOptions } from "node:child_process";
import { resolve } from "node:path";

import { z } from "zod";

import { setUpBefore } from "../agents-setup/plan";
import { projectNextlyBin } from "../agents-setup/project-nextly";
import { exitStopped, stopWithCommand } from "../utils/stop-with-command";

/** The refresh as the person runs it themselves. */
const REFRESH_COMMAND = "npx --no nextly agents setup --refresh";

/** One entry or rule a refresh added, changed or took out, as `nextly agents setup` reports it. */
const ENTRY_CHANGE = z.object({
  action: z.enum(["add", "update", "remove"]),
  what: z.string(),
});

/** One file the refresh changed, with each entry or rule it added, changed or took out. */
const REFRESHED_FILE = z.object({
  file: z.string(),
  changes: z.array(ENTRY_CHANGE),
});

/** One file the refresh changed. */
type RefreshedFile = z.output<typeof REFRESHED_FILE>;

/** One file the refresh left alone, and why: not on Nextly's record, a link, or one it can't edit. */
const LEFT_ALONE_FILE = z.object({ file: z.string(), why: z.string() });

/** One file the refresh left alone. */
type LeftAloneFile = z.output<typeof LEFT_ALONE_FILE>;

/**
 * @experimental How the refresh ended, as a command's `--json` document carries it:
 * - `not-set-up`: no coding tool here was set up by Nextly, so nothing ran;
 * - `would-refresh`: a dry run, which says the refresh would run;
 * - `no-bin`: no `nextly` is installed to run it;
 * - `refreshed`: it ran, with each file it wrote (none where Nextly's entries were up to date),
 *   each file it left alone and why, and the drift line where a server it couldn't bring up to
 *   date still starts another version than the project's;
 * - `failed`: it didn't finish, with its exit code, or the code of the error that stopped it.
 */
export const CODING_TOOLS_REFRESH = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("not-set-up") }),
  z.object({ kind: z.literal("would-refresh") }),
  z.object({ kind: z.literal("no-bin") }),
  z.object({
    kind: z.literal("refreshed"),
    files: z.array(REFRESHED_FILE),
    leftAlone: z.array(LEFT_ALONE_FILE),
    drift: z.string().nullable(),
  }),
  z.object({
    kind: z.literal("failed"),
    code: z.union([z.number(), z.string()]),
  }),
]);

/** @experimental How the refresh ended. */
export type CodingToolsRefresh = z.output<typeof CODING_TOOLS_REFRESH>;

/** What the step runs after. */
export type RefreshAfter = "upgrade" | "plugin";

/** What the step is given. */
export interface CodingToolsRefreshInput {
  /** The project folder, absolute. */
  readonly projectDir: string;
  /** Only say what would run. */
  readonly dryRun: boolean;
  /** The configuration file the run was given (`--config`), passed on to the refresh. */
  readonly configPath?: string;
  /** What the step runs after: the upgrade's packages moved, or a plugin added. */
  readonly after: RefreshAfter;
}

/** How the refresh ran: its exit code, and its standard output, the document. */
export interface RefreshRun {
  readonly code: number;
  readonly stdout: string;
}

/** What the step needs from outside, replaceable in a test. */
export interface CodingToolsRefreshDeps {
  /** Runs `args` with Node in `cwd`, answering its exit code and standard output. */
  runNode(args: readonly string[], cwd: string): Promise<RefreshRun>;
  log(line: string): void;
  warn(line: string): void;
}

/** What the step reads of the refresh's document; anything else in it is left. */
const REFRESH_DOCUMENT = z.object({
  result: z
    .object({
      tools: z.array(
        z.object({
          files: z.array(
            REFRESHED_FILE.extend({
              written: z.boolean(),
              status: z.string(),
              byHand: z.array(z.string()).nullable(),
            })
          ),
        })
      ),
      skipped: z.array(LEFT_ALONE_FILE),
      leftAlone: z.array(LEFT_ALONE_FILE),
      drift: z.string().nullable(),
    })
    .nullable(),
  errors: z.array(z.object({ code: z.string() })),
});

/** The refresh's document, as read. */
type RefreshDocument = z.output<typeof REFRESH_DOCUMENT>;

/** The status prefix of a file the refresh left alone because it can't edit it. */
const LEFT_ALONE_STATUS = "left alone: ";

/** The line after a plugin is added where no coding tool was set up by Nextly. */
const NOT_SET_UP_AFTER_PLUGIN = `No coding tool here was set up by Nextly. \`npx --no nextly agents setup\` sets them up, with this plugin's commands.`;

/** What is done already when the refresh doesn't finish. */
const DONE: Readonly<Record<RefreshAfter, string>> = {
  upgrade: "the packages have moved",
  plugin: "the plugin is added",
};

/**
 * The warning for a refresh that didn't finish. After an upgrade it is worded so an older release
 * isn't promised one; after a plugin the release running has it.
 */
function failedLine(why: string, after: RefreshAfter): string {
  const run =
    after === "upgrade"
      ? `If this release has \`nextly agents setup\`, run \`${REFRESH_COMMAND}\``
      : `Run \`${REFRESH_COMMAND}\``;
  return `${why}; ${DONE[after]}. ${run} to bring the coding tools' Nextly entries up to date.`;
}

/** The code an error that stopped the step carries, for its outcome. */
function codeOf(error: unknown): string {
  return typeof error === "object" && error !== null && "code" in error
    ? String(error.code)
    : "UNEXPECTED_ERROR";
}

/** The mark before a change, as `nextly agents setup` prints it. */
const MARK: Record<RefreshedFile["changes"][number]["action"], string> = {
  add: "+",
  update: "~",
  remove: "-",
};

/** The lines that say what the refresh changed: each file, then each entry or rule. */
function refreshedLines(files: readonly RefreshedFile[]): string[] {
  if (files.length === 0) return [];
  return [
    "Coding tools: Nextly's entries brought up to date:",
    ...files.flatMap(file => [
      `  ${file.file}:`,
      ...file.changes.map(
        change => `    ${MARK[change.action]} ${change.what}`
      ),
    ]),
  ];
}

/** What the refresh did, said: what it changed, what it left alone and why, and any drift left. */
function sayRefreshed(
  refreshed: Extract<CodingToolsRefresh, { kind: "refreshed" }>,
  handWork: boolean,
  deps: CodingToolsRefreshDeps
): void {
  for (const line of refreshedLines(refreshed.files)) deps.log(line);
  for (const alone of refreshed.leftAlone) {
    deps.warn(`Coding tools: ${alone.file} left alone: ${alone.why}.`);
  }
  if (handWork) {
    deps.warn(
      `Run \`${REFRESH_COMMAND}\` to see what to add by hand to a file Nextly can't edit.`
    );
  }
  if (refreshed.drift !== null) deps.warn(refreshed.drift);
  const nothingSaid =
    refreshed.files.length === 0 &&
    refreshed.leftAlone.length === 0 &&
    refreshed.drift === null;
  if (nothingSaid) deps.log("Coding tools: Nextly's entries are up to date.");
}

/** The refresh's document read from its standard output, or undefined where it can't be. */
function documentOf(
  stdout: string
): z.output<typeof REFRESH_DOCUMENT> | undefined {
  try {
    const parsed = REFRESH_DOCUMENT.safeParse(JSON.parse(stdout));
    return parsed.success ? parsed.data : undefined;
  } catch {
    return undefined;
  }
}

/** Each file the refresh's document says it wrote, with its changes. */
function filesWritten(document: RefreshDocument): RefreshedFile[] {
  return (document.result?.tools ?? []).flatMap(tool =>
    tool.files
      .filter(file => file.written && file.changes.length > 0)
      .map(file => ({ file: file.file, changes: file.changes }))
  );
}

/**
 * Each file the refresh's document says it left alone, and why: off the record or gone, a link or
 * changed meanwhile, or one it can't edit (whose entry may still start the old version).
 */
function filesLeftAlone(document: RefreshDocument): LeftAloneFile[] {
  const result = document.result;
  if (result === null) return [];
  const cantEdit = result.tools.flatMap(tool =>
    tool.files
      .filter(file => file.status.startsWith(LEFT_ALONE_STATUS))
      .map(file => ({
        file: file.file,
        why: file.status.slice(LEFT_ALONE_STATUS.length),
      }))
  );
  return [...result.skipped, ...result.leftAlone, ...cantEdit];
}

/** Whether a file the refresh can't edit needs something added by hand. */
function needsHandWork(document: RefreshDocument): boolean {
  return (document.result?.tools ?? []).some(tool =>
    tool.files.some(file => file.byHand !== null)
  );
}

/** The outcome of a refresh that ran, from its exit code and document, said as it ends. */
function ranOutcome(
  ran: RefreshRun,
  after: RefreshAfter,
  deps: CodingToolsRefreshDeps
): CodingToolsRefresh {
  const document = documentOf(ran.stdout);
  if (ran.code === 0 && document !== undefined) {
    const refreshed = {
      kind: "refreshed" as const,
      files: filesWritten(document),
      leftAlone: filesLeftAlone(document),
      drift: document.result?.drift ?? null,
    };
    sayRefreshed(refreshed, needsHandWork(document), deps);
    return refreshed;
  }
  const because = document?.errors[0]?.code;
  const ended =
    ran.code === 0
      ? "finished without a document Nextly can read"
      : `ended with exit code ${String(ran.code)}${because === undefined ? "" : ` (${because})`}`;
  deps.warn(
    failedLine(
      `Bringing the coding tools' Nextly entries up to date ${ended}`,
      after
    )
  );
  return {
    kind: "failed",
    code: ran.code === 0 ? "OUTPUT_UNREADABLE" : ran.code,
  };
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
    if (!setUpBefore(input.projectDir)) {
      if (input.after === "plugin") deps.log(NOT_SET_UP_AFTER_PLUGIN);
      return { kind: "not-set-up" };
    }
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
          "No nextly is installed here to bring the coding tools' entries up to date",
          input.after
        )
      );
      return { kind: "no-bin" };
    }
    const ran = await deps.runNode(
      [
        bin,
        "agents",
        "setup",
        "--refresh",
        "--yes",
        "--json",
        // Absolute, as this run read it from the project folder, so the refresh, started in that
        // folder, reads the same file.
        ...(input.configPath === undefined
          ? []
          : ["--config", resolve(input.projectDir, input.configPath)]),
      ],
      input.projectDir
    );
    return ranOutcome(ran, input.after, deps);
  } catch (error) {
    deps.warn(
      failedLine(
        `Bringing the coding tools' Nextly entries up to date stopped (${codeOf(error)})`,
        input.after
      )
    );
    return { kind: "failed", code: codeOf(error) };
  }
}

/** Standard input closed, standard output read for the document, errors on this terminal. */
const REFRESH_STDIO: StdioOptions = ["ignore", "pipe", "inherit"];

/** What an interrupted run says as it ends: the coding tools' files may be part way. */
const STOPPED =
  "the coding tools' refresh was stopped, and may have changed some of their files and not others. Run `npx --no nextly agents setup --refresh` to bring them up to date.";

/** Ends this command as interrupted once the refresh it waited for has stopped (exit 130). */
async function endStopped(): Promise<void> {
  await exitStopped(() => STOPPED);
}

/**
 * A runner that starts Node itself with `stdio`, standard output read where it is a pipe. The
 * refresh is stopped with this command: a request to end it (Ctrl+C, SIGTERM, a closed terminal)
 * is passed to the refresh, its end is waited for, and the command then ends as interrupted
 * (`whenStopped`), so no refresh goes on writing the coding tools' files after the command ended.
 */
export function nodeRunner(
  stdio: StdioOptions = REFRESH_STDIO,
  whenStopped: () => Promise<void> = endStopped
): CodingToolsRefreshDeps["runNode"] {
  return (args, cwd) =>
    new Promise(done => {
      const child = spawn(process.execPath, [...args], { cwd, stdio });
      // It shares this process's group, so a signal is passed to it alone.
      const watched = stopWithCommand(child, {
        name: "the coding tools' refresh",
        group: false,
      });
      const chunks: Buffer[] = [];
      child.stdout?.on("data", (chunk: Buffer) => chunks.push(chunk));
      // A process that fails to start may say so twice (its error, then its close): one end.
      let finished = false;
      const ended = async (code: number) => {
        if (finished) return;
        finished = true;
        if (await watched.ended()) await whenStopped();
        done({ code, stdout: Buffer.concat(chunks).toString("utf8") });
      };
      child.on("error", () => void ended(1));
      child.on("close", code => void ended(code ?? 1));
    });
}
