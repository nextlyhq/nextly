/**
 * `nextly telemetry status|enable|disable|reset`: whether this machine sends anonymous usage data
 * and which rule decided, and turning it on, off, or starting afresh.
 *
 * Project work: each reads or changes only this machine's own setting, never the site's data, so
 * each runs on the person's machine with no database, no configuration and outside any project.
 * None of them sends anything: the program opens no usage data for `nextly telemetry ...`, and
 * turning usage data off sends no last event. `enable`, `disable` and `reset` name the setting
 * they would change under `--dry-run`, opening no store: opening it writes the file when there is
 * none yet.
 *
 * @module operations/core/telemetry
 * @experimental
 */
import {
  readMachineUsage,
  resetMachineUsage,
  resolveToolsUsage,
  saveMachineUsageOff,
  saveMachineUsageOn,
  type ToolsOffReason,
} from "@nextlyhq/telemetry";
import { z } from "zod";

import {
  defineOperation,
  type OperationDefinition,
  type OperationEffects,
  type RiskLevel,
} from "../../definition";

/** Why telemetry needs no permission: it is this machine's own setting. */
const PROJECT = {
  kind: "project",
  reason:
    "Reads or changes only this machine's own usage-data setting, never the site's data.",
} as const;

/** Each rule that turns usage data off, as `status` names it. */
const BECAUSE: Readonly<Record<ToolsOffReason, string>> = {
  DO_NOT_TRACK: "DO_NOT_TRACK is set",
  NEXTLY_TELEMETRY_DISABLED: "NEXTLY_TELEMETRY_DISABLED is set",
  "machine-setting":
    "it is turned off on this machine (nextly telemetry enable turns it on)",
  ci: "this run is in CI",
  "deploy-build": "this run is a deploy build on a hosting platform",
};

/** What `status` answers: its `--json` result, `nextly.telemetry.status/1`. */
const STATUS = z.object({
  /** Whether a command run here now would send usage data. */
  on: z.boolean(),
  /** The rule that turned it off; null while it is on. */
  reason: z
    .enum([
      "DO_NOT_TRACK",
      "NEXTLY_TELEMETRY_DISABLED",
      "machine-setting",
      "ci",
      "deploy-build",
    ])
    .nullable(),
  /** That rule in words; null while it is on. */
  because: z.string().nullable(),
});

type TelemetryStatus = z.output<typeof STATUS>;

/**
 * Whether usage data is on for a command run here now, and if not, which rule decided: the same
 * guard and inputs a command's run reads, this process's environment (with the project's
 * environment files read) and the machine's own setting.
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

/** Takes no input: `--json` and `--dry-run` are the run's own controls. */
const NO_INPUT = z.object({});

const telemetryStatusOperation = defineOperation({
  id: "telemetry.status",
  version: 1,
  command: ["telemetry", "status"],
  aliases: [],
  summary: "Show whether telemetry is on, and the rule that decided",
  description:
    "Says whether a nextly command run here now would send anonymous usage data, and if not, which rule turned it off (DO_NOT_TRACK, NEXTLY_TELEMETRY_DISABLED, this machine's setting, CI, a deploy build). Reads only the environment and this machine's setting; sends nothing and changes nothing.",
  input: NO_INPUT,
  output: STATUS,
  level: "read",
  showsSiteData: false,
  effects: {
    destroys: false,
    idempotent: true,
    outside: false,
    spendsAi: false,
  },
  doors: ["local"],
  permission: PROJECT,
  dryRun: false,
  long: false,
  examples: [{ summary: "Whether telemetry is on, and why", input: {} }],
  exitCodes: [],
  source: { kind: "core" },
  stability: "experimental",
  run: () => Promise.resolve(telemetryStatus()),
  text: status => [telemetryStatusLine(status)],
});

/** What `enable`, `disable` and `reset` answer: the settings they set, one line each. */
const CHANGED = z.object({ set: z.array(z.string()) });

/** One change to this machine's telemetry setting. */
interface SettingChange {
  /** The words after `nextly telemetry`. */
  verb: "enable" | "disable" | "reset";
  summary: string;
  description: string;
  /**
   * How much harm it can do: `change` where the opposite command puts it back, `critical` where
   * nothing can, as for an anonymous ID replaced for good.
   */
  level: Extract<RiskLevel, "change" | "critical">;
  effects: OperationEffects;
  /** What it sets, as its plan and its result name each. */
  sets: readonly string[];
  apply: () => void;
  /** What a person reads once it is done. */
  done: string;
}

/** The operation that makes `change`: a plan naming what it sets, then the change. */
function settingOperation(change: SettingChange): OperationDefinition {
  return defineOperation({
    id: `telemetry.${change.verb}`,
    version: 1,
    command: ["telemetry", change.verb],
    aliases: [],
    summary: change.summary,
    description: change.description,
    input: NO_INPUT,
    output: CHANGED,
    // It changes only what the command line does on this machine; nobody else is reached.
    level: change.level,
    effects: change.effects,
    doors: ["local"],
    permission: PROJECT,
    dryRun: true,
    long: false,
    examples: [{ summary: change.summary, input: {} }],
    exitCodes: [],
    source: { kind: "core" },
    stability: "experimental",
    // Reads nothing: opening the machine's store writes it when there is none yet.
    plan: () =>
      Promise.resolve({
        steps: change.sets.map(target => `Set ${target}`),
        triggers: [],
        target: {},
      }),
    run: () => {
      change.apply();
      return Promise.resolve({ set: [...change.sets] });
    },
    text: () => [change.done],
  });
}

const SETTING_ONLY: OperationEffects = {
  destroys: false,
  idempotent: true,
  outside: false,
  spendsAi: false,
};

const telemetryEnableOperation = settingOperation({
  verb: "enable",
  summary: "Enable telemetry for this user",
  description:
    "Turns anonymous usage data on for this user on this machine. Sends nothing itself; a rule such as DO_NOT_TRACK still turns it off. `nextly telemetry disable` puts it back.",
  // `nextly telemetry disable` puts it back.
  level: "change",
  effects: SETTING_ONLY,
  sets: ["telemetry to enabled for this user"],
  apply: () => saveMachineUsageOn(),
  done: "Telemetry enabled. Thanks for helping improve Nextly.",
});

const telemetryDisableOperation = settingOperation({
  verb: "disable",
  summary: "Disable telemetry for this user",
  description:
    "Turns anonymous usage data off for this user on this machine, sending no last event. `nextly telemetry enable` puts it back.",
  // `nextly telemetry enable` puts it back.
  level: "change",
  effects: SETTING_ONLY,
  sets: ["telemetry to disabled for this user"],
  apply: () => saveMachineUsageOff(),
  done: "Telemetry disabled.",
});

// A reset replaces the whole stored setting with a fresh one, which is enabled and has not shown
// the notice: each of those is a change it makes, and the anonymous ID it replaces is gone.
const telemetryResetOperation = settingOperation({
  verb: "reset",
  summary: "Reset the anonymous ID and re-show the first-run notice",
  description:
    "Replaces this machine's anonymous usage-data ID with a new one, turns telemetry on for this user and shows the first-run notice again. The old ID is not kept. Sends nothing.",
  // Undo can't bring the old anonymous ID back, so it is critical.
  level: "critical",
  effects: { ...SETTING_ONLY, destroys: true, idempotent: false },
  sets: [
    "a new anonymous telemetry ID for this user",
    "telemetry to enabled for this user",
    "the first-run telemetry notice to show again",
  ],
  apply: () => resetMachineUsage(),
  done: "Telemetry consent reset. The first-run notice will show again.",
});

/** The telemetry group, as core's list holds it. */
export const TELEMETRY_OPERATIONS: readonly OperationDefinition[] = [
  telemetryStatusOperation,
  telemetryEnableOperation,
  telemetryDisableOperation,
  telemetryResetOperation,
];
