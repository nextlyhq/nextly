/**
 * `nextly mcp`: the loader of the local MCP server a coding tool starts in a project.
 *
 * Core holds no MCP code. The command checks what only core can, then hands
 * `@nextlyhq/plugin-mcp`'s `./stdio` export what it holds and lets it serve:
 *
 * 1. standard output is kept for protocol messages from the first line: anything else the run
 *    writes there (a log line, a notice, a plugin's own output) goes to standard error instead;
 * 2. AI turned off, by `NEXTLY_AI=off` in the environment and then by `ai: "off"` in the config,
 *    refuses before anything else is loaded, naming the setting;
 * 3. the package, found in the project at exactly core's version: missing, or at another version,
 *    the command stops with the install that fixes it, offering to run it for a person at a
 *    terminal, and loads nothing;
 * 4. where it serves: `--site <name>` (or `NEXTLY_SITE`) reaches that saved site's command door with
 *    an agent pass; otherwise this machine's database, refused where it is not on this machine;
 * 5. the package's server, handed core's one answer about AI, the operation list as a source that
 *    runs every call through core's run path, who the calls act as, and whether the site has an
 *    administrator yet, served until the coding tool closes its end.
 *
 * Every refusal is one line on standard error and an error exit, with nothing on standard output.
 *
 * @module cli/commands/mcp
 * @experimental
 */
import { resolve } from "node:path";
import { Writable, type Readable } from "node:stream";

import type { Command } from "commander";

import {
  aiLockedOff,
  aiLockSnapshot,
  type AILockSources,
} from "../../domains/ai/ai-switch";
import { getCoreVersion } from "../../plugins/core-version";
import { folderWithRecord } from "../agents-setup/drift";
import type { GlobalOptions } from "../context";
import { databaseText } from "../database-target";
import { runTargetOf, type RunTarget } from "../door-client/target";
import { runDatabaseTarget } from "../environment";
import {
  mcpAITurnedOff,
  mcpErrorLine,
  mcpLiveDatabase,
  type AISetting,
} from "../errors/areas/mcp";
import { toCliError } from "../errors/from-thrown";
import { reportCliError } from "../errors/report";
import { isGateRefusal } from "../local-owner/setup-only";
import { agentIn } from "../render/terminal";
import { exitRun } from "../usage-data/exit";
import { recordRunErrorCode } from "../usage-data/run-error";
import { loadConfig } from "../utils/config-loader";

import {
  newMcpSession,
  nameSessionAgent,
  SETUP_TOOL_NAME,
  type McpServing,
  type McpStartOptions,
} from "./mcp-door";
import {
  REAL_LOCAL_DOOR_DEPS,
  withLocalDoor,
  type LocalDoorDeps,
} from "./mcp-local";
import {
  findMcpPackage,
  loadStdioModule,
  mcpInstallFor,
  offerInstall,
  REAL_OFFER_DEPS,
  type OfferDeps,
  type StdioModule,
} from "./mcp-package";
import { agentSiteDeps, openSiteDoor } from "./mcp-site";

/** The first administrator, as the setup-only server tells the coding tool and the person. */
const FIRST_ADMIN = `This site has no administrator yet, so only ${SETUP_TOOL_NAME} is served. Create the first administrator: open /admin/setup on the site while \`next dev\` runs, or run \`nextly users create --role admin\`. Then restart your coding tool.`;

/**
 * Standard output, kept for protocol messages: the stream the server writes them to, and from
 * now on every other write to standard output, `console.log` included, goes to standard error.
 * A coding tool reads every line of standard output as a protocol message, so a stray line
 * there (a log, a notice, a plugin's own output) would break the connection.
 */
export function claimStandardOutput(): {
  readonly protocol: Writable;
  release(): void;
} {
  const stdout = process.stdout;
  // The write in place now, kept as it is rather than bound, so `release` puts back exactly it.
  const write: typeof stdout.write = Reflect.get(stdout, "write");
  stdout.write = process.stderr.write.bind(process.stderr);
  const protocol = new Writable({
    write(chunk: Buffer, _encoding, done) {
      Reflect.apply(write, stdout, [
        chunk,
        (error?: Error | null) => done(error ?? null),
      ]);
    },
  });
  return {
    protocol,
    release: () => {
      stdout.write = write;
    },
  };
}

/** The setting that turns AI off, environment first, from core's one answer over each source. */
function aiOffBy(sources: AILockSources): AISetting | null {
  if (aiLockedOff({ environment: sources.environment })) return "environment";
  return aiLockedOff(sources) ? "configuration" : null;
}

/** What a run of `nextly mcp` reaches, replaceable in a test. */
export interface McpDeps {
  readonly offer: OfferDeps;
  readonly loadStdio: (entry: string) => Promise<StdioModule>;
  readonly local: LocalDoorDeps;
  readonly input: Readable;
  /** A line on standard error. */
  write(line: string): void;
}

const REAL_MCP_DEPS: McpDeps = {
  offer: REAL_OFFER_DEPS,
  loadStdio: loadStdioModule,
  local: REAL_LOCAL_DOOR_DEPS,
  input: process.stdin,
  write: line => {
    process.stderr.write(`${line}\n`);
  },
};

/** How a refusal ends the run: 2 where something named must be fixed or allowed first, else 1. */
function refusalExitCode(error: unknown): 1 | 2 {
  const code = toCliError(error).code;
  return isGateRefusal(error) ||
    code === "MCP_AI_TURNED_OFF" ||
    code === "MCP_LIVE_DATABASE" ||
    code === "AI_ACCESS_OFF" ||
    code === "SITE_NOT_SAVED" ||
    code === "SITE_NOT_SIGNED_IN"
    ? 2
    : 1;
}

/** What the checks before loading found: what serving needs, or an install that ends the run. */
type Checked =
  | { readonly kind: "installed" }
  | {
      readonly kind: "ready";
      readonly target: RunTarget;
      readonly loaded: Awaited<ReturnType<typeof loadConfig>>;
      readonly lock: AILockSources;
      readonly stdioEntry: string;
    };

/**
 * Refuses a database that is not on this machine, before it is opened: on this machine the server
 * acts as the local owner, who exists only there.
 */
function refuseDatabaseElsewhere(): void {
  const database = runDatabaseTarget();
  if (
    database !== undefined &&
    database.kind !== "none" &&
    database.place === "live"
  ) {
    throw mcpLiveDatabase(databaseText(database));
  }
}

/**
 * Everything checked before the package is loaded, in order: AI turned off (the environment
 * before the configuration is even read, then the configuration), the package at core's version
 * (offering its install to a person at a terminal), and, on this machine, where the database is.
 * Each refusal is thrown.
 */
async function checkBeforeLoading(
  command: Command,
  globals: GlobalOptions,
  projectRoot: string,
  coreVersion: string,
  deps: McpDeps
): Promise<Checked> {
  if (aiOffBy({ environment: process.env }) !== null) {
    throw mcpAITurnedOff("environment");
  }
  const target = runTargetOf(command);
  const loaded = await loadConfig({
    configPath: globals.config,
    cwd: globals.cwd,
    // On this machine the server reads the app's entities, so a missing configuration refuses;
    // a saved site reads only the project's plugins, and starts without one.
    missing: target.kind === "local" ? "refuse" : "defaults",
  });
  const lock = aiLockSnapshot(loaded.appConfig);
  const off = aiOffBy(lock);
  if (off !== null) throw mcpAITurnedOff(off);

  const found = findMcpPackage(projectRoot, coreVersion);
  if (found.kind !== "found") {
    const ended = await offerInstall(
      found,
      mcpInstallFor(projectRoot, coreVersion),
      deps.offer
    );
    if (ended.kind === "installed") return { kind: "installed" };
    throw ended.error;
  }
  if (target.kind === "local") refuseDatabaseElsewhere();
  return {
    kind: "ready",
    target,
    loaded,
    lock,
    stdioEntry: found.stdioEntry,
  };
}

/**
 * Writes the refusal `error` ended the run with on standard error, and answers its exit code. The
 * command's own refusals are one line a coding tool's log shows whole, their code (and only their
 * code) going with the run's usage data; everything else (the configuration, the database, the
 * gate, a saved site) in the shape every command reports it in.
 */
function reportRefusal(error: unknown, command: Command, deps: McpDeps): 1 | 2 {
  const cliError = toCliError(error);
  if (cliError.code.startsWith("MCP_")) {
    recordRunErrorCode(cliError.code);
    deps.write(mcpErrorLine(cliError));
  } else {
    reportCliError(error, {
      verbose: command.optsWithGlobals<GlobalOptions>().verbose === true,
    });
  }
  return refusalExitCode(error);
}

/** The program `command` belongs to, which holds the global options. */
function programOf(command: Command): Command {
  let at = command;
  while (at.parent !== null) at = at.parent;
  return at;
}

/**
 * Enters the project a coding tool's entry belongs to, where `--cwd` names none: started in a
 * folder inside a project `nextly agents setup` set up (a coding tool may start its servers from
 * whichever folder it was opened in), the run works from the project's root, the folder holding
 * Nextly's record. The configuration, the environment, a relative database path and the entry's
 * `--config`, which names the file from that root, are then read as from the root.
 */
function enterSetUpProject(command: Command): void {
  const program = programOf(command);
  if (program.getOptionValueSource("cwd") === "cli") return;
  const here = process.cwd();
  const root = folderWithRecord(here);
  if (root === undefined || root === resolve(here)) return;
  process.chdir(root);
  program.setOptionValueWithSource("cwd", root, "implied");
}

/**
 * Runs `nextly mcp` for the parsed `command`, and answers the exit code: 0 once the coding tool
 * closed its end (or after an install a person asked for), else the refusal's.
 */
export async function runMcp(command: Command, deps: McpDeps): Promise<number> {
  const out = claimStandardOutput();
  try {
    enterSetUpProject(command);
    const globals = command.optsWithGlobals<
      GlobalOptions & { site?: string }
    >();
    const projectRoot = globals.cwd ?? process.cwd();
    const coreVersion = getCoreVersion();
    const checked = await checkBeforeLoading(
      command,
      globals,
      projectRoot,
      coreVersion,
      deps
    );
    if (checked.kind === "installed") return 0;
    const { target, loaded, lock } = checked;

    const stdio = await deps.loadStdio(checked.stdioEntry);
    const detected = await agentIn(process.env);
    const session = newMcpSession(detected);
    const serveWith = async <Caller>(
      options: Omit<
        McpStartOptions<Caller>,
        | "coreVersion"
        | "aiTurnedOff"
        | "logger"
        | "input"
        | "output"
        | "onClient"
      >
    ): Promise<void> => {
      const serving: McpServing = await stdio.startStdioServer({
        ...options,
        coreVersion,
        aiTurnedOff: () => aiOffBy(lock) !== null,
        // Only the kind of a failure and where it was thrown, as the adapter logs it: never a
        // value from a call.
        logger: {
          error: (message: string, context: Record<string, unknown>) =>
            deps.write(`${message} ${JSON.stringify(context)}`),
        },
        input: deps.input,
        output: out.protocol,
        onClient: (client: { name: string }) =>
          nameSessionAgent(session, client.name),
      } satisfies McpStartOptions<Caller>);
      await serving.closed;
    };

    if (target.kind === "site") {
      const door = await openSiteDoor(
        target.name,
        loaded,
        agentSiteDeps(projectRoot, detected)
      );
      deps.write(door.line);
      await serveWith({
        door: "site",
        source: door.source,
        caller: door.caller,
        setupOnly: false,
        adminOrigin: door.adminOrigin,
      });
      return 0;
    }
    await withLocalDoor(loaded, globals, session, deps.local, async door => {
      if (door.setupOnly) deps.write(FIRST_ADMIN);
      await serveWith({
        door: "local",
        source: door.source,
        caller: door.caller,
        setupOnly: door.setupOnly,
        ...(door.setupOnly ? { instructions: FIRST_ADMIN } : {}),
      });
    });
    return 0;
  } catch (error) {
    return reportRefusal(error, command, deps);
  } finally {
    out.release();
  }
}

/** `nextly mcp`'s action: the run, then the run's one way out. */
export async function mcpAction(
  _options: { site?: string },
  command: Command
): Promise<void> {
  await exitRun(await runMcp(command, REAL_MCP_DEPS));
}
