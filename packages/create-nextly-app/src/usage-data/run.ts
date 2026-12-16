/**
 * One installer run's usage data: whether it is on, decided once before
 * anything could open a connection; the line said about it before the first
 * question; and the events, each sent as it happens. An event is sent at
 * once without waiting for it, and never cut off while the run goes on, so
 * the questions never wait on the network and a slow first connection still
 * gets through. The closing event is sent by `end`, which is the only wait:
 * at most 2 seconds for it and every send still in flight together, after
 * which whatever is unanswered is given up on.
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
import {
  DONE_LINE,
  DONE_LINE_DEBUG,
  OFF_LINE,
  START_LINE,
  START_LINE_NO_TERMINAL,
} from "./notice";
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
  /** A shorter wait at the end than the 2 seconds. */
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

/**
 * The done screen's line about the run in progress's usage data: the
 * project's own off switch, what debug mode did instead, or none.
 */
export function usageDoneLine(): string | undefined {
  return active?.doneLine;
}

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
    deps.settingsFolder ? { cwd: deps.settingsFolder } : {},
    debugMode(deps.env ?? process.env),
    endWaitOf(deps.timeoutMs)
  );
}

/**
 * Whether `NEXTLY_TELEMETRY_DEBUG` asks to print each event instead of
 * sending it: `1` or `true`, as the session reads it (a test holds the two
 * together). A debug run sends nothing, so the done screen says nothing was
 * sent; its project still keeps its install ID, as every new project does.
 *
 * @experimental
 */
export function debugMode(
  env: Readonly<Record<string, string | undefined>>
): boolean {
  const value = env.NEXTLY_TELEMETRY_DEBUG?.trim().toLowerCase();
  return value === "1" || value === "true";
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

/**
 * The longest the end of a run waits, for its closing event and every send
 * still in flight together. A send made as the run goes has no wait of its
 * own: it never holds the run up, so it is left to finish until then.
 */
const END_WAIT_MS = 2000;

/** The end's wait: the 2 seconds, or a test's shorter one. */
function endWaitOf(timeoutMs: number | undefined): number {
  return Math.min(Math.max(0, timeoutMs ?? END_WAIT_MS), END_WAIT_MS);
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
  /**
   * A random ID for this install, made for every run, on or off: kept in the
   * new project's `.env` either way, and sent only while usage data is on.
   */
  readonly installId: string;
  private readonly startedAt = Date.now();
  private step: InstallStep = "project";
  private readonly sent = new Set<InstallSection>();
  private closed = false;
  private ending: Promise<void> | undefined;
  /** Sends started and not yet answered (or given up on). */
  private readonly sending = new Set<Promise<void>>();
  /** Aborted once the end has waited: every send still unanswered stops. */
  private readonly giveUp = new AbortController();

  constructor(
    private readonly session: ToolsUsageSession<"installer"> | undefined,
    state: UsageState,
    private readonly store: { cwd?: string } = {},
    /** Debug mode: each event is printed, none sent. */
    private readonly debug = false,
    /** How long `end` waits, at most. */
    private readonly endWaitMs: number = END_WAIT_MS
  ) {
    this.stateNow = state;
    this.installId = newRandomId();
  }

  /** Whether usage data is sent for this run now, and if not, why not. */
  get state(): UsageState {
    return this.stateNow;
  }

  /** "on" or "off", as the `--json` result says it. */
  get field(): "on" | "off" {
    return this.stateNow.on ? "on" : "off";
  }

  /**
   * Captures an event with the install ID and starts sending it now. It has
   * no timer of its own, so a slow first connection is not cut off part-way;
   * only the end gives up on it, once its 2 seconds are spent.
   */
  send<K extends InstallerEvent>(
    event: K,
    properties: UsageEventProperties<K>
  ): void {
    if (!this.capture(event, properties) || !this.session) return;
    // Not awaited: the questions go on while it is sent. The end waits for
    // it too, since a flush finds nothing queued once an earlier one took it.
    const sent = this.session.flush({ until: this.giveUp.signal });
    this.sending.add(sent);
    void sent.then(() => this.sending.delete(sent));
  }

  /** Captures an event with the install ID, if usage data is on; true if so. */
  private capture<K extends InstallerEvent>(
    event: K,
    properties: UsageEventProperties<K>
  ): boolean {
    if (!this.stateNow.on || !this.session) return false;
    this.session.capture(event, { ...properties, install_id: this.installId });
    return true;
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
   * The lines the new project's `.env` gets: always the install ID, on or
   * off, debug mode included, and beside it the "no" of a person who said
   * it (`--no-telemetry`, the review's row, the machine's setting or either
   * variable). A run off only because it ran in CI or a deploy build is no
   * one's "no", so it gets the ID alone. The ID is sent only while usage
   * data is on, by the installer and later by the site.
   */
  envLines(): UsageEnvLines {
    return {
      installId: this.installId,
      startOff: switchStartsOff(this.stateNow),
    };
  }

  /**
   * The done screen's line about usage data: the project's own off switch
   * while it is on, what debug mode did instead, or nothing once it is off.
   */
  get doneLine(): string | undefined {
    if (!this.stateNow.on) return undefined;
    return this.debug ? DONE_LINE_DEBUG : DONE_LINE;
  }

  /** The closing event of a finished install, once. */
  completed(plan: SetupPlan): void {
    if (this.closed) return;
    this.closed = true;
    // Sent by `end`, on the run's own 2 seconds.
    this.capture("install_completed", {
      duration_ms: this.elapsed(),
      ...planAnswers(plan),
    });
  }

  /** The closing event of an install that did not finish, once. */
  failed(failure: InstallFailure): void {
    if (this.closed) return;
    this.closed = true;
    // Sent by `end`, on the run's own 2 seconds.
    this.capture("install_failed", {
      step: failure.step ?? this.step,
      error_code: failure.error_code,
      duration_ms: this.elapsed(),
    });
  }

  /**
   * Sends the closing event and waits for it and anything still being sent,
   * at most 2 seconds in all, then gives up on whatever is unanswered, so no
   * request keeps the process open, and ends the run's usage data. Never
   * rejects; said nothing about, whatever the network did.
   */
  end(): Promise<void> {
    this.ending ??= (async () => {
      if (this.session) {
        const closing = this.session.flush({ until: this.giveUp.signal });
        let timer: ReturnType<typeof setTimeout> | undefined;
        const outOfTime = new Promise<void>(resolve => {
          timer = setTimeout(resolve, this.endWaitMs);
        });
        await Promise.race([
          Promise.all([...this.sending, closing]),
          outOfTime,
        ]);
        clearTimeout(timer);
        this.giveUp.abort();
      }
      if (active === this) active = undefined;
    })();
    return this.ending;
  }

  private elapsed(): number {
    return Math.max(0, Math.round(Date.now() - this.startedAt));
  }
}
