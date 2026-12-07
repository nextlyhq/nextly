/**
 * One installer run's usage data: whether it is on, decided once before
 * anything could open a connection; the line said about it before the first
 * question; and the events, each sent as it happens. A capture is sent at
 * once without waiting for it (`flush` never rejects and all of a run's
 * sends share one 2-second budget), so the questions never wait on the
 * network; only the end of the run waits, through `end`.
 *
 * Turned off part-way (the review's row), the run sends nothing more, its
 * closing event included. `--no-telemetry` opens no session at all, so
 * nothing in the run can reach the network.
 *
 * @experimental
 */
import { existsSync } from "node:fs";
import path from "node:path";

import {
  newRandomId,
  openToolsUsage,
  pageLabelFrom,
  readMachineUsage,
  resolveToolsUsage,
  saveMachineUsageOff,
  type INSTALL_ERROR_CODES,
  type INSTALL_STEPS,
  type ToolsUsageSession,
  type UsageEventProperties,
} from "@nextlyhq/telemetry";
import { nextlySettingsFolder } from "@nextlyhq/telemetry/settings-folder";

import type { UsageEnvLines } from "../generators/env";
import type { SetupPlan } from "../plan/values";

import {
  planAnswers,
  sectionAnswers,
  sectionsOf,
  type InstallSection,
} from "./answers";
import { OFF_LINE, START_LINE, START_LINE_NO_TERMINAL } from "./notice";
import { switchStartsOff, type UsageState } from "./start-switch";

/** Where an install stopped. */
export type InstallStep = (typeof INSTALL_STEPS)[number];
/** Why an install stopped, as a fixed code. */
export type InstallErrorCode = (typeof INSTALL_ERROR_CODES)[number];

/** What a run that did not finish ended with. */
export interface InstallFailure {
  /** Where it stopped; the step the run had reached when left out. */
  step?: InstallStep;
  error_code: InstallErrorCode;
}

/**
 * What a run's usage data is opened with. Each part defaults to the real
 * one; tests pass their own, so nothing a test does reaches the network or
 * the person's own settings.
 */
export interface UsageDeps {
  /** The environment the guard reads. Defaults to `process.env`. */
  env?: Readonly<Record<string, string | undefined>>;
  /** The ingest address. */
  endpoint?: string;
  /** The network call. */
  fetch?: typeof fetch;
  /** A shorter send budget than the 2 seconds. */
  timeoutMs?: number;
  /** The folder the machine's setting is kept in, instead of the person's. */
  settingsFolder?: string;
  /** Where debug mode prints each event. */
  debugWrite?: (line: string) => void;
  /** Where the lines about usage data are said. Defaults to standard error. */
  say?: (line: string) => void;
}

export interface StartOptions {
  /** The installer's own version, sent as the Nextly version. */
  version: string;
  /** `--no-telemetry`: nothing is sent, and "off" is saved on this machine. */
  noTelemetry: boolean;
  /** Whether a person is at a terminal, sent with `install_started`. */
  terminal: boolean;
  /** Whether the run asks its questions there, which picks the start line. */
  asks: boolean;
  /** The page the install command was copied from (`--from`), if given. */
  from?: string;
}

/** The run in progress, which the creation code and the exit path read. */
let active: InstallUsage | undefined;

/** The usage data of the run in progress, if one has started. */
export function activeInstall(): InstallUsage | undefined {
  return active;
}

/**
 * Opens a run's usage data, says the line about it, and sends
 * `install_started`. Off by a rule, the run says nothing: "sends" would not
 * be true. `--no-telemetry` opens nothing, saves "off" on this machine and
 * says so in one line.
 *
 * @experimental
 */
export function startInstall(
  options: StartOptions,
  deps: UsageDeps = {}
): InstallUsage {
  const say = deps.say ?? ((line: string) => process.stderr.write(`${line}\n`));
  const store = deps.settingsFolder ? { cwd: deps.settingsFolder } : {};
  let usage: InstallUsage;
  if (options.noTelemetry) {
    saveMachineUsageOff(store);
    say(OFF_LINE);
    usage = new InstallUsage(undefined, {
      on: false,
      reason: "no-telemetry",
      personSaidNo: true,
    });
  } else {
    usage = openInstall(options.version, deps);
    // The line comes before the first event is captured, so nothing can be
    // sent before it has been said.
    if (usage.state.on) say(options.asks ? START_LINE : START_LINE_NO_TERMINAL);
  }
  active = usage;
  usage.send("install_started", {
    from: pageLabelFrom(options.from),
    terminal: options.terminal,
  });
  return usage;
}

/** The run's session, opened on the machine's setting and the guard's rules. */
function openInstall(version: string, deps: UsageDeps): InstallUsage {
  const machine = machineSetting(deps);
  const session = openToolsUsage({
    source: "installer",
    nextlyVersion: version,
    distinctId: machine.anonymousId,
    machineEnabled: machine.enabled,
    ...definedOf({
      env: deps.env,
      endpoint: deps.endpoint,
      fetch: deps.fetch,
      timeoutMs: deps.timeoutMs,
      debugWrite: deps.debugWrite,
    }),
  });
  const { decision } = session;
  return new InstallUsage(
    session,
    decision.on
      ? { on: true }
      : {
          on: false,
          reason: decision.reason,
          personSaidNo: decision.personSaidNo,
        },
    deps.settingsFolder ? { cwd: deps.settingsFolder } : {}
  );
}

/** The values that are set, so a spread never passes an `undefined`. */
function definedOf<T extends object>(values: T): Partial<T> {
  return Object.fromEntries(
    Object.entries(values).filter(([, value]) => value !== undefined)
  ) as Partial<T>;
}

/**
 * The file the machine's setting is kept in, inside its settings folder: the
 * one the store `nextly telemetry enable | disable` writes, which names it
 * `config.json`.
 */
function machineFile(settingsFolder: string | undefined): string {
  return path.join(settingsFolder ?? nextlySettingsFolder(), "config.json");
}

/**
 * The machine's setting and id. Reading the store makes it, with a new id,
 * when the machine has none; a run the environment already turns off (either
 * variable, CI, a deploy build) needs neither, so on a machine with no
 * setting saved it writes nothing and reads as the default, on. A saved
 * setting is read whatever the environment says: a machine turned off makes
 * the run a person's "no".
 */
function machineSetting(deps: UsageDeps): {
  enabled: boolean;
  anonymousId: string;
} {
  const env = deps.env ?? process.env;
  const saved = existsSync(machineFile(deps.settingsFolder));
  if (!saved && !resolveToolsUsage({ env, machineEnabled: true }).on) {
    // Off whatever the machine says: no id is needed, as nothing is sent.
    return { enabled: true, anonymousId: "" };
  }
  return readMachineUsage(
    deps.settingsFolder ? { cwd: deps.settingsFolder } : {}
  );
}

type InstallerEvent =
  | "install_started"
  | "install_step"
  | "install_completed"
  | "install_failed";

/**
 * One run's usage data. Every event goes through `send`, which drops it once
 * usage data is off, so a capture can never follow a "no".
 *
 * @experimental
 */
export class InstallUsage {
  private stateNow: UsageState;
  /** Made only for a run that sends: a run that was off makes none. */
  readonly installId: string | undefined;
  private readonly startedAt = Date.now();
  private step: InstallStep = "project";
  private readonly sent = new Set<InstallSection>();
  private closed = false;
  private ending: Promise<void> | undefined;
  /** Sends started and not yet answered (or given up on). */
  private readonly sending = new Set<Promise<void>>();

  constructor(
    private readonly session: ToolsUsageSession<"installer"> | undefined,
    state: UsageState,
    private readonly store: { cwd?: string } = {}
  ) {
    this.stateNow = state;
    this.installId = state.on ? newRandomId() : undefined;
  }

  /** Whether usage data is sent for this run now, and if not, why not. */
  get state(): UsageState {
    return this.stateNow;
  }

  /** "on" or "off", as the `--json` result says it. */
  get field(): "on" | "off" {
    return this.stateNow.on ? "on" : "off";
  }

  /** Captures an event with the install ID, and starts sending it now. */
  send<K extends InstallerEvent>(
    event: K,
    properties: UsageEventProperties<K>
  ): void {
    if (!this.stateNow.on || !this.session) return;
    this.session.capture(event, {
      ...properties,
      ...(this.installId ? { install_id: this.installId } : {}),
    });
    // Not awaited: the questions go on while it is sent. The end waits for
    // it, since a flush finds nothing queued once an earlier one took it.
    const sent = this.session.flush();
    this.sending.add(sent);
    void sent.then(() => this.sending.delete(sent));
  }

  /**
   * Sends a section's answer, once per run: going back through a section,
   * or changing it on the review, sends nothing more. The final answers go
   * with `install_completed`.
   */
  section(section: InstallSection, plan: SetupPlan): void {
    if (this.sent.has(section)) return;
    this.sent.add(section);
    const order = sectionsOf(plan);
    const next = order[order.indexOf(section) + 1];
    if (next && this.step === section) this.step = next;
    this.send("install_step", { section, ...sectionAnswers(section, plan) });
  }

  /** Sends each section the plan answers that was not sent yet. */
  sections(plan: SetupPlan): void {
    for (const section of sectionsOf(plan)) this.section(section, plan);
  }

  /** Where the run is now, for a stop that doesn't say. */
  reach(step: InstallStep): void {
    this.step = step;
  }

  /**
   * Turns usage data off for the rest of the run, from the review's row:
   * saved off on this machine, as `nextly telemetry disable` does. Nothing
   * more is sent, the closing event included.
   */
  turnOff(): void {
    if (!this.stateNow.on) return;
    saveMachineUsageOff(this.store);
    this.stateNow = { on: false, reason: "review", personSaidNo: true };
  }

  /**
   * The lines the new project's `.env` gets: the install ID while usage
   * data is on, and the "no" of a person who said it (`--no-telemetry`, the
   * review's row, the machine's setting or either variable). A run turned
   * off on the review keeps no ID: it links nothing from then on. Nothing
   * for a run off only because it ran in CI or a deploy build.
   */
  envLines(): UsageEnvLines | undefined {
    const startOff = switchStartsOff(this.stateNow);
    const installId = this.stateNow.on ? this.installId : undefined;
    if (!startOff && !installId) return undefined;
    return { ...(installId ? { installId } : {}), startOff };
  }

  /** The closing event of a finished install, once. */
  completed(plan: SetupPlan): void {
    if (this.closed) return;
    this.closed = true;
    this.send("install_completed", {
      duration_ms: this.elapsed(),
      ...planAnswers(plan),
    });
  }

  /** The closing event of an install that did not finish, once. */
  failed(failure: InstallFailure): void {
    if (this.closed) return;
    this.closed = true;
    this.send("install_failed", {
      step: failure.step ?? this.step,
      error_code: failure.error_code,
      duration_ms: this.elapsed(),
    });
  }

  /**
   * Waits for what is still being sent, at most what is left of the run's
   * 2 seconds, and ends the run's usage data. Never rejects; said nothing
   * about, whatever the network did.
   */
  end(): Promise<void> {
    this.ending ??= (async () => {
      if (this.session) {
        await Promise.all([...this.sending, this.session.flush()]);
      }
      if (active === this) active = undefined;
    })();
    return this.ending;
  }

  private elapsed(): number {
    return Math.max(0, Math.round(Date.now() - this.startedAt));
  }
}
