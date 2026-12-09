/**
 * What decides and sends a run's `command_run`, loaded once a command is
 * about to run or Commander has refused the words typed.
 *
 * Whether usage data is on is decided once, from the run's environment (its
 * environment files read) and this machine's setting, before anything could
 * open a connection; a run that is off installs nothing and sends nothing. A
 * run that is on shows the notice where this machine has not seen its
 * version, then sends exactly one `command_run`: when it ends, or, for a
 * command that runs until stopped, when it starts.
 *
 * @module cli/usage-data/open-run
 */
import { writeSync } from "node:fs";

import {
  EXIT_CODES,
  TOOLS_NOTICE_VERSION,
  markMachineNoticeShown,
  openToolsUsage,
  readMachineUsage,
  resolveToolsUsage,
  type ToolsUsageSession,
} from "@nextlyhq/telemetry";
import { CommanderError, type Command } from "commander";

import { getCoreVersion } from "../../plugins/core-version";
import { loadProgramEnvironment } from "../environment";

import {
  UNKNOWN_RUN,
  commandReached,
  runNameOf,
  type RunName,
} from "./command-name";
import { endsRunWhenAlone, nothingElseHandlesInterrupt } from "./interrupt";
import { showNoticeOnce } from "./notice";
import { runErrorCode } from "./run-error";
import { runsUntilStopped } from "./runs-until-stopped";
import {
  targetEnvironment,
  type CommandEnvironment,
} from "./target-environment";

/** A run's usage data, open. */
export interface OpenRun {
  /** Sends the closing event with `exitCode`, once, and waits for it (at most 2 seconds). */
  close(exitCode: number): Promise<void>;
}

/** The exit codes `command_run` takes. */
type ExitCode = (typeof EXIT_CODES)[number];

/**
 * `code` as `command_run` takes it: one of the CLI's exit codes, and any
 * other failure as the general one.
 */
function exitCodeOf(code: number): ExitCode {
  const listed = EXIT_CODES.find(each => each === code);
  return listed ?? 1;
}

/**
 * The stable code of each refusal Commander makes of the words typed, for a
 * run that ends on one. Fixed here, so no message Commander prints is sent.
 */
const COMMANDER_ERROR_CODES: Readonly<Record<string, string>> = {
  "commander.unknownCommand": "UNKNOWN_COMMAND",
  "commander.unknownOption": "UNKNOWN_OPTION",
  "commander.missingArgument": "MISSING_ARGUMENT",
  "commander.optionMissingArgument": "MISSING_OPTION_VALUE",
  "commander.missingMandatoryOptionValue": "MISSING_REQUIRED_OPTION",
  "commander.conflictingOption": "CONFLICTING_OPTIONS",
  "commander.invalidArgument": "INVALID_ARGUMENT",
  "commander.excessArguments": "TOO_MANY_ARGUMENTS",
};

/** The name of the run whose action is `action`, from the words typed after `nextly`. */
export function nameOfAction(
  program: Command,
  action: Command,
  words: readonly string[]
): RunName {
  return runNameOf(action, commandReached(program, words));
}

/** This run's own environment, with its environment files read. */
function runEnv(): Readonly<Record<string, string | undefined>> {
  return process.env;
}

/**
 * The run's session: off without reading this machine's setting where the
 * environment already turns it off (so a run in CI writes no settings file),
 * and on otherwise unless the machine's own setting says no. On, the notice
 * is shown first where this machine has not shown its version.
 */
function openSession(): ToolsUsageSession<"cli"> {
  const env = runEnv();
  const offByEnvironment = !resolveToolsUsage({ env, machineEnabled: true }).on;
  const machine = offByEnvironment
    ? { enabled: true, anonymousId: "", noticeVersion: TOOLS_NOTICE_VERSION }
    : readMachineUsage();
  const session = openToolsUsage({
    source: "cli",
    nextlyVersion: getCoreVersion(),
    distinctId: machine.anonymousId,
    machineEnabled: machine.enabled,
    env,
    // Written at once: debug mode may print at the process's `exit`, when a
    // pipe's pending write would be dropped.
    debugWrite: line => writeSync(2, `${line}\n`),
  });
  if (session.decision.on) {
    showNoticeOnce(TOOLS_NOTICE_VERSION, {
      shown: machine.noticeVersion,
      markShown: version => markMachineNoticeShown(version),
      write: text => writeSync(2, text),
    });
  }
  return session;
}

/** The environment the run's target is in; `none` where it cannot be read. */
function environmentNow(): CommandEnvironment {
  try {
    return targetEnvironment(runEnv());
  } catch {
    return "none";
  }
}

interface RunInput {
  name: RunName;
  startedAt: number;
  /** The command about to run, for whether it runs until stopped. */
  action?: Command;
  /** The run's error code where it is known before the end (a refusal of the words typed). */
  errorCode?: string;
}

/** Opens the usage data of a run whose command is about to run, or was refused. */
export function openCommandRun(input: RunInput): OpenRun {
  const session = openSession();
  if (!session.decision.on) return { close: () => Promise.resolve() };

  let sent = false;
  /** A command that runs until stopped: its start's send, while it is still going. */
  let starting: Promise<void> | undefined;
  let startEvent:
    | { command: string; alias: boolean; environment: CommandEnvironment }
    | undefined;
  const abandonStart = new AbortController();
  const elapsed = () =>
    Math.max(0, Math.round(performance.now() - input.startedAt));

  /** Captures the run's one event, ended with `exitCode`, or started where it has none. */
  const capture = (exitCode: number | undefined): void => {
    sent = true;
    const base = {
      command: input.name.command,
      alias: input.name.alias,
      environment: environmentNow(),
    };
    if (exitCode === undefined) {
      startEvent = base;
      session.capture("command_run", base);
      return;
    }
    const code = exitCodeOf(exitCode);
    const errorCode =
      code === 0 ? undefined : (input.errorCode ?? runErrorCode());
    session.capture("command_run", {
      ...base,
      duration_ms: elapsed(),
      exit_code: code,
      ...(errorCode === undefined ? {} : { error_code: errorCode }),
    });
  };

  // A process that ends while its start is still being sent (stopped at once,
  // or a slow connection) would lose it: the request is abandoned and the
  // event handed to the synchronous send instead, within what is left of the
  // run's 2 seconds.
  const handOffStart = (): void => {
    if (starting === undefined || startEvent === undefined) return;
    abandonStart.abort();
    starting = undefined;
    session.capture("command_run", startEvent);
    session.flushBeforeExit();
  };

  // An end no `close` saw: a command's own `process.exit`, or Ctrl+C. Nothing
  // can be awaited there, so the event is sent synchronously, within what is
  // left of the run's 2 seconds.
  const onExit = (code: number): void => {
    if (sent) {
      handOffStart();
      return;
    }
    capture(code);
    session.flushBeforeExit();
  };
  // Ctrl+C where nothing else handles it ends the run as Node would, with
  // 130, through the exit above rather than with no exit event at all.
  const onInterrupt = endsRunWhenAlone((): void => {
    if (nothingElseHandlesInterrupt()) process.exit(130);
  });
  process.on("exit", onExit);
  process.on("SIGINT", onInterrupt);
  const stopListening = () => {
    process.off("exit", onExit);
    process.off("SIGINT", onInterrupt);
  };

  if (input.action !== undefined && runsUntilStopped(input.action)) {
    capture(undefined);
    // Sent as it starts, without holding the command up: its own wait, which
    // leaves the run's 2 seconds alone, and which the run's end takes over
    // while it is still going.
    starting = session
      .flush({ timeoutMs: 2000, until: abandonStart.signal })
      .then(() => {
        starting = undefined;
      });
  }

  return {
    async close(exitCode) {
      if (sent) {
        // A start still being sent is waited for, within its own 2 seconds.
        await starting;
        return;
      }
      capture(exitCode);
      await session.flush();
      stopListening();
    },
  };
}

/**
 * Whether the project's own "off" can be honoured for a run refused before
 * its environment files were read: where the process's environment and this
 * machine have not already turned usage data off, the files are read now, as
 * a command's run reads them, so a `DO_NOT_TRACK=1` or
 * `NEXTLY_TELEMETRY_DISABLED=1` in the project's `.env` keeps a mistyped
 * command as silent as a real one. Where they cannot be read, the run sends
 * nothing.
 */
function projectOptOutsRead(program: Command): boolean {
  if (!resolveToolsUsage({ env: runEnv(), machineEnabled: true }).on) {
    return true;
  }
  try {
    loadProgramEnvironment(program);
    return true;
  } catch {
    return false;
  }
}

/**
 * Opens the usage data of a run Commander refused before any command ran:
 * a word no command has is `unknown`; anything else wrong with the words is
 * the command they reached, with the refusal's fixed code. Help and a version
 * are answers, not runs, and never reach here.
 */
export function openRefusedRun(input: {
  program: Command;
  words: readonly string[];
  failure: unknown;
  startedAt: number;
}): OpenRun {
  if (!projectOptOutsRead(input.program)) {
    return { close: () => Promise.resolve() };
  }
  const commander =
    input.failure instanceof CommanderError ? input.failure : undefined;
  const reached = commandReached(input.program, input.words);
  const name =
    commander?.code === "commander.unknownCommand"
      ? UNKNOWN_RUN
      : runNameOf(reached.command, reached);
  const errorCode =
    commander === undefined
      ? undefined
      : (COMMANDER_ERROR_CODES[commander.code] ?? "USAGE_ERROR");
  return openCommandRun({
    name,
    startedAt: input.startedAt,
    ...(errorCode === undefined ? {} : { errorCode }),
  });
}
