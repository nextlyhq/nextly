import { detectArch, detectOs, detectPackageManager } from "../environment.js";

import { detectAgent, type DetectAgentOptions } from "./agent.js";
import { buildProject } from "./build-stamp.js";
import { nodeMajor } from "./builders.js";
import {
  type SITE_ENVIRONMENTS,
  CATALOG_VERSION,
  DISTINCT_ID_PATTERNS,
  type ToolsSource,
  type UsageEventFor,
  type UsageEventProperties,
  type UsageSource,
} from "./catalog.js";
import { isSwitchedOn, type Env } from "./env-flags.js";
import { resolveSiteUsage, type SiteDecision } from "./guard-site.js";
import { resolveToolsUsage, type ToolsDecision } from "./guard-tools.js";
import {
  createSender,
  type FlushOptions,
  type Sender,
  type SenderOptions,
  type UsageProject,
  type WireEvent,
} from "./sender.js";
import { basePropertiesFor, checkEvent } from "./validate.js";

// A run's usage data, from the guard's decision to the last flush. The
// decision is made once, when the session opens, from the environment and the
// stored setting alone, before anything could open a connection. A session
// that is off never creates a sender, so nothing in it can reach the network.
//
// Each event gets the base properties of its source here, never from the
// caller, and is checked against the catalog before it is queued.
//
// `NEXTLY_TELEMETRY_DEBUG=1` prints each event that would be sent and sends
// nothing: to standard error from the installer and the CLI, to the server
// log from a site. Only a published release sends to the production project,
// and `NEXTLY_TELEMETRY_PROJECT=test` sends even a release's run to the test
// project; every other build sends to the test project (`build-stamp.ts`).

export interface UsageSession<E extends string, D> {
  /** Whether usage data is on for this run, and if not, which rule said so. */
  readonly decision: D;
  capture<K extends E & UsageEventFor<UsageSource>>(
    event: K,
    properties: UsageEventProperties<K>
  ): void;
  /**
   * Sends what was captured. At most 2 seconds across the run's flushes, or,
   * given `timeoutMs`, at most that for this flush alone, which leaves the
   * run's 2 seconds untouched. Given `until`, it waits until that signal
   * aborts, with no timer of its own (see `FlushOptions`). Never rejects.
   */
  flush(options?: FlushOptions): Promise<void>;
  /**
   * Sends what was captured before this process exits, waiting synchronously
   * for at most what is left of the run's 2 seconds: for a process `exit`
   * listener, where nothing can be awaited. Never throws.
   */
  flushBeforeExit(): void;
}

interface CommonOptions {
  /** The running Nextly version (the installer's own, in the installer). */
  nextlyVersion: string;
  /** Defaults to `process.env`. */
  env?: Env;
  /** For tests: the ingest address. */
  endpoint?: string;
  /** For tests: the network call. */
  fetch?: typeof fetch;
  /** For tests: a shorter send budget. */
  timeoutMs?: number;
  /** For tests: what sends `flushBeforeExit`'s request. */
  sendBeforeExit?: SenderOptions["sendBeforeExit"];
  /** Where debug mode prints. Defaults by source (see above). */
  debugWrite?: (line: string) => void;
  /** For tests: the clock. */
  now?: () => Date;
}

export interface ToolsUsageOptions<S extends ToolsSource = ToolsSource>
  extends CommonOptions {
  /** Which tool runs: its session accepts only that tool's events. */
  source: S;
  /** The machine's random id (`readMachineUsage().anonymousId`). */
  distinctId: string;
  /** The machine's own setting (`readMachineUsage().enabled`). */
  machineEnabled: boolean;
  /** For tests: agent detection's file check. */
  agentFileExists?: DetectAgentOptions["fileExists"];
}

export interface SiteUsageOptions extends CommonOptions {
  /** The site's random site ID. */
  siteId: string;
  /** The site's environment, as its environment service answers it. */
  environment: (typeof SITE_ENVIRONMENTS)[number];
  /** The site's "Share anonymous usage data" switch. */
  switchOn: boolean;
}

export type ToolsUsageSession<S extends ToolsSource = ToolsSource> =
  UsageSession<UsageEventFor<S>, ToolsDecision>;
export type SiteUsageSession = UsageSession<
  UsageEventFor<"site">,
  SiteDecision
>;

/**
 * The line debug mode prints for one event, naming the project it would go
 * to, so the run's mark can be checked where it is printed.
 */
function debugLine(
  project: UsageProject,
  event: string,
  properties: object
): string {
  return `nextly usage data (debug, not sent, project ${project}): ${event} ${JSON.stringify(properties)}`;
}

/**
 * Whether the run is in debug mode, which prints what it would send and
 * sends nothing.
 *
 * @experimental
 */
export function usageDebug(env: Env): boolean {
  return isSwitchedOn(env.NEXTLY_TELEMETRY_DEBUG);
}

/**
 * The PostHog project a run's events go to: the one place that decides it.
 * Production only from a published release (`build-stamp.ts`), and the test
 * project from every other build. `NEXTLY_TELEMETRY_PROJECT=test` sends even
 * a release's run to the test project; no value of it sends an unreleased
 * build's events to production.
 */
function usageProject(env: Env): UsageProject {
  return env.NEXTLY_TELEMETRY_PROJECT?.trim().toLowerCase() === "test"
    ? "test"
    : buildProject();
}

function inertSession<D>(decision: D): UsageSession<never, D> {
  return {
    decision,
    capture() {
      // Off: nothing is recorded, so nothing can be sent.
    },
    flush: () => Promise.resolve(),
    flushBeforeExit() {
      // Off: nothing was recorded.
    },
  };
}

/**
 * The sender for a live session, or null in debug mode, which never creates
 * one so it cannot send by mistake.
 */
function senderFor(env: Env, opts: CommonOptions): Sender | null {
  if (usageDebug(env)) return null;
  return createSender({
    project: usageProject(env),
    ...(opts.endpoint ? { endpoint: opts.endpoint } : {}),
    ...(opts.fetch ? { fetch: opts.fetch } : {}),
    ...(opts.timeoutMs !== undefined ? { timeoutMs: opts.timeoutMs } : {}),
    ...(opts.sendBeforeExit ? { sendBeforeExit: opts.sendBeforeExit } : {}),
  });
}

/** A machine's id from the tools, a site's from a site: never the other. */
function isSourceId(source: UsageSource, id: string): boolean {
  return new RegExp(
    DISTINCT_ID_PATTERNS[source === "site" ? "site" : "tools"]
  ).test(id);
}

/**
 * A caller's properties without any base property, which is the session's
 * alone, or null when plain JavaScript passed something that is not an
 * object.
 */
function callerProperties(
  properties: unknown,
  baseKeys: ReadonlySet<string>
): Record<string, unknown> | null {
  if (typeof properties !== "object" || properties === null) return null;
  return Object.fromEntries(
    Object.entries(properties).filter(([key]) => !baseKeys.has(key))
  );
}

function liveSession<E extends string, D>(
  source: UsageSource,
  decision: D,
  distinctId: string,
  base: Record<string, unknown>,
  opts: CommonOptions,
  defaultDebugWrite: (line: string) => void
): UsageSession<E, D> {
  const env = opts.env ?? process.env;
  const sender = senderFor(env, opts);
  const project = usageProject(env);
  const debugWrite = opts.debugWrite ?? defaultDebugWrite;
  const now = opts.now ?? (() => new Date());
  const validId = isSourceId(source, distinctId);
  // Every base property is the session's alone: a caller's value for one, even
  // an optional one the session left out (`agent` on a person's run), is
  // dropped rather than merged.
  const baseSpec = basePropertiesFor(source);
  const baseKeys = new Set([
    ...Object.keys(baseSpec.required),
    ...Object.keys(baseSpec.optional),
  ]);

  return {
    decision,
    capture(event, properties) {
      if (!validId) return;
      const own = callerProperties(properties, baseKeys);
      if (!own) return;
      const checked = checkEvent(source, event, { ...own, ...base });
      if (!checked) return;
      if (!sender) {
        debugWrite(debugLine(project, event, checked));
        return;
      }
      const wire: WireEvent = {
        event,
        distinct_id: distinctId,
        properties: checked,
        timestamp: now().toISOString(),
      };
      sender.enqueue(wire);
    },
    flush: options => (sender ? sender.flush(options) : Promise.resolve()),
    flushBeforeExit: () => sender?.flushBeforeExit(),
  };
}

/** Opens the installer's or the CLI's usage data for one run. */
export function openToolsUsage<S extends ToolsSource>(
  opts: ToolsUsageOptions<S>
): ToolsUsageSession<S> {
  const env = opts.env ?? process.env;
  const decision = resolveToolsUsage({
    env,
    machineEnabled: opts.machineEnabled,
  });
  if (!decision.on) return inertSession(decision);

  const runBy = detectAgent(
    env,
    opts.agentFileExists ? { fileExists: opts.agentFileExists } : {}
  );
  const base: Record<string, unknown> = {
    source: opts.source,
    catalog_version: CATALOG_VERSION,
    nextly_version: opts.nextlyVersion,
    run_by: runBy.run_by,
    ...(runBy.agent ? { agent: runBy.agent } : {}),
    os: detectOs(),
    arch: detectArch(),
    package_manager: detectPackageManager(env),
    node_major: nodeMajor(process.versions.node),
  };
  return liveSession(opts.source, decision, opts.distinctId, base, opts, line =>
    process.stderr.write(`${line}\n`)
  );
}

/** Opens a running site's usage data. */
export function openSiteUsage(opts: SiteUsageOptions): SiteUsageSession {
  const env = opts.env ?? process.env;
  const decision = resolveSiteUsage({ env, switchOn: opts.switchOn });
  if (!decision.on) return inertSession(decision);

  const base: Record<string, unknown> = {
    source: "site",
    catalog_version: CATALOG_VERSION,
    nextly_version: opts.nextlyVersion,
    environment: opts.environment,
  };
  return liveSession("site", decision, opts.siteId, base, opts, line =>
    console.log(line)
  );
}
