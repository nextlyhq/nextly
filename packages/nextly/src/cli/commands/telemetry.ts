/**
 * `nextly telemetry`: whether this machine sends anonymous usage data, and why,
 * and turning it on, off, or starting afresh.
 *
 * Sub-commands: status (with `--json`), enable, disable, reset. None of them
 * sends anything: the program opens no usage data for them, and turning usage
 * data off sends no last event.
 */

import {
  readMachineUsage,
  resetMachineUsage,
  resolveToolsUsage,
  saveMachineUsageOff,
  saveMachineUsageOn,
  type ToolsOffReason,
} from "@nextlyhq/telemetry";
import type { Command } from "commander";

import { createContext, type GlobalOptions } from "../context";
import { reportDryRun } from "../dry-run";
import { documentOf } from "../render/json-document";
import { outputModeOf } from "../render/output-mode";

/** The options of `enable`, `disable` and `reset`. */
export interface TelemetryChangeOptions {
  /** Name the setting it would change; change nothing. @default false */
  dryRun?: boolean;
}

/** The options of `status`. */
export interface TelemetryStatusOptions {
  /** Print the answer as the one JSON document. @default false */
  json?: boolean;
}

/**
 * A change to the user's telemetry setting: what it sets, as a dry run names
 * it, how the real run makes it, and what the real run says once done.
 */
interface SettingChange {
  sets: readonly string[];
  apply: () => void;
  done: string;
}

const ENABLE: SettingChange = {
  sets: ["telemetry to enabled for this user"],
  apply: () => saveMachineUsageOn(),
  done: "Telemetry enabled. Thanks for helping improve Nextly.",
};

const DISABLE: SettingChange = {
  sets: ["telemetry to disabled for this user"],
  apply: () => saveMachineUsageOff(),
  done: "Telemetry disabled.",
};

// A reset replaces the whole stored setting with a fresh one, which is
// enabled and has not shown the notice: each of those is a change it makes.
const RESET: SettingChange = {
  sets: [
    "a new anonymous telemetry ID for this user",
    "telemetry to enabled for this user",
    "the first-run telemetry notice to show again",
  ],
  apply: () => resetMachineUsage(),
  done: "Telemetry consent reset. The first-run notice will show again.",
};

/** Each rule that turns usage data off, as `status` names it. */
const BECAUSE: Readonly<Record<ToolsOffReason, string>> = {
  DO_NOT_TRACK: "DO_NOT_TRACK is set",
  NEXTLY_TELEMETRY_DISABLED: "NEXTLY_TELEMETRY_DISABLED is set",
  "machine-setting":
    "it is turned off on this machine (nextly telemetry enable turns it on)",
  ci: "this run is in CI",
  "deploy-build": "this run is a deploy build on a hosting platform",
};

/** What `status` answers, in text and as the JSON document's result. */
interface TelemetryStatus {
  /** Whether a command run here now would send usage data. */
  on: boolean;
  /** The rule that turned it off; null while it is on. */
  reason: ToolsOffReason | null;
  /** That rule in words; null while it is on. */
  because: string | null;
}

/**
 * Whether usage data is on for a command run here now, and if not, which
 * rule decided: the same guard and inputs a command's run reads, this
 * process's environment (with the project's environment files read) and the
 * machine's own setting.
 */
function telemetryStatus(
  env: Readonly<Record<string, string | undefined>> = process.env
): TelemetryStatus {
  const decision = resolveToolsUsage({
    env,
    machineEnabled: readMachineUsage().enabled,
  });
  return decision.on
    ? { on: true, reason: null, because: null }
    : {
        on: false,
        reason: decision.reason,
        because: BECAUSE[decision.reason],
      };
}

/** The line `status` prints. */
function telemetryStatusLine(status: TelemetryStatus): string {
  return status.on
    ? "Telemetry is on: no rule turns it off. What is sent: https://nextlyhq.com/docs/telemetry"
    : `Telemetry is off: ${status.because ?? "unknown"}.`;
}

/** The action of `nextly telemetry status`, loaded when it runs. */
export function telemetryStatusAction(options: TelemetryStatusOptions): void {
  const status = telemetryStatus();
  if (outputModeOf({ json: options.json === true }, process.env) === "json") {
    console.log(
      JSON.stringify(
        documentOf({
          operation: { id: "telemetry.status", version: 1 },
          command: ["telemetry", "status"],
          outcome: { exitCode: 0, result: status },
        })
      )
    );
    return;
  }
  console.log(telemetryStatusLine(status));
}

/**
 * Makes `change`, or under `--dry-run` names it. A dry run does not open the
 * machine's store: opening it writes the file when there is none yet.
 */
function changeSetting(
  change: SettingChange,
  options: TelemetryChangeOptions,
  cmd: Command
): void {
  if (options.dryRun) {
    const globals: GlobalOptions = cmd.optsWithGlobals();
    reportDryRun(createContext(globals).logger, {
      changes: change.sets.map(target => ({ action: "set", target })),
    });
    return;
  }
  change.apply();
  console.log(change.done);
}

/** The action of `nextly telemetry enable`, loaded when it runs. */
export function telemetryEnableAction(
  options: TelemetryChangeOptions,
  cmd: Command
): void {
  changeSetting(ENABLE, options, cmd);
}

/** The action of `nextly telemetry disable`, loaded when it runs. */
export function telemetryDisableAction(
  options: TelemetryChangeOptions,
  cmd: Command
): void {
  changeSetting(DISABLE, options, cmd);
}

/** The action of `nextly telemetry reset`, loaded when it runs. */
export function telemetryResetAction(
  options: TelemetryChangeOptions,
  cmd: Command
): void {
  changeSetting(RESET, options, cmd);
}
