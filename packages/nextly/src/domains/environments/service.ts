/**
 * The environment service: the one answer, for a running site, to what it is.
 *
 * It answers the environment and where it came from, the database's stamp,
 * whether the site is held and why, the host's identity for this deploy's
 * project, and the environment's safety defaults. Every feature that behaves
 * by environment asks it; none reads the process's variables itself, and
 * nothing can write what it answers.
 *
 * The answer is decided once, at the first ask after the database connects,
 * and kept for as long as the site runs on that database: a start asks it as
 * one of its steps, and a send that comes first asks it too, so no send is
 * ever made before it. Deciding writes the stamp where the database has none
 * (`stamp/store`), never in `next build`, and never while the environment is
 * in doubt.
 *
 * The site starts held when:
 * - `NEXTLY_ENV` holds a value that is not an environment;
 * - its environment differs from the database's stamp (production's database,
 *   or a copy of it, started as staging, a Vercel preview included; a database
 *   stamped `production` by its server, started under `next dev`): the stamp
 *   is left as it is;
 * - both say `production`, under another project of the same host (a copy
 *   deployed to a second project);
 * - the stamp is there in a form this release cannot read.
 * Acting on held mode belongs to the features that send.
 *
 * @module domains/environments/service
 * @experimental
 */

import { isDeepStrictEqual } from "node:util";

import type { DatabaseAddressInput } from "../../shared/lib/database-place";
import type { Logger } from "../../shared/types";

import {
  safetyDefaultsFor,
  type SafetyDefaultOverrides,
  type SafetyDefaults,
} from "./defaults";
import {
  SITE_ENVIRONMENTS,
  type EnvironmentSource,
  type SiteEnvironment,
} from "./environments";
import {
  hostProjectOf,
  type EnvironmentVariables,
  type HostProject,
} from "./host-signals";
import { decideEnvironment, type EnvironmentDecision } from "./rule";
import { storageFingerprint } from "./stamp/fingerprint";
import type { SiteStamp } from "./stamp/shape";
import {
  readSiteRecord,
  writeFirstStamp,
  type StampMeta,
  type StoredSiteRecord,
} from "./stamp/store";

/** Why a site started held. @experimental */
export type HeldReason =
  | {
      kind: "unknown-environment-value";
      /** `NEXTLY_ENV` as written. */
      value: string;
      allowed: readonly SiteEnvironment[];
    }
  | {
      kind: "differs-from-stamp";
      stamped: SiteEnvironment;
      environment: SiteEnvironment;
    }
  | {
      kind: "another-host-project";
      stamped: HostProject;
      current: HostProject;
    }
  | { kind: "stamp-unreadable" };

/** What the environment service answers. @experimental */
export interface SiteEnvironmentState {
  readonly environment: SiteEnvironment;
  readonly source: EnvironmentSource;
  /** What decided the environment, in a log line's words. */
  readonly because: string;
  /** The database's stamp, or null where it has none yet. */
  readonly stamp: SiteStamp | null;
  readonly held: boolean;
  readonly heldReason: HeldReason | null;
  /** The host's identity for this deploy's project, where the host gives one. */
  readonly hostProject: HostProject | null;
  /**
   * The environment's safety defaults, with the changes the site's config
   * makes to them (`admin.environment.defaults`).
   */
  readonly defaults: Readonly<SafetyDefaults>;
  /** Whether this decision wrote the database's first stamp. */
  readonly stampedNow: boolean;
}

/** What a decision reads, and how it may write. */
export interface SiteEnvironmentInputs {
  meta: StampMeta;
  env: EnvironmentVariables;
  database: DatabaseAddressInput;
  productionStart: boolean;
  /**
   * Whether a decision may write the database's first stamp. Asked only for
   * an environment that is not in doubt, and never in `next build`.
   */
  mayStamp: (decision: EnvironmentDecision) => boolean;
  /** What writes the stamp: the site's start, or `nextly migrate`. */
  stampedBy: SiteStamp["stampedBy"];
  /** The site ID to stamp beside, made where the database has none. */
  siteId: () => Promise<string | null>;
  /** Where the site keeps its media (`MediaStorage.locationDescription`), or null. */
  storageLocation: () => string | null;
  /** The fingerprint of the database this decision reads (`databaseFingerprint`). */
  databaseFingerprint: () => Promise<string | null>;
  now: () => Date;
  /**
   * The site config's changes to the environments' safety defaults
   * (`admin.environment.defaults`), merged into the answer's defaults.
   */
  defaultOverrides?: SafetyDefaultOverrides;
}

/** Why a site with this decision, stored record and project starts held, or null. */
function heldReasonOf(
  decision: EnvironmentDecision,
  found: StoredSiteRecord,
  hostProject: HostProject | null
): HeldReason | null {
  if (decision.unknownValue !== undefined) {
    return {
      kind: "unknown-environment-value",
      value: decision.unknownValue,
      allowed: SITE_ENVIRONMENTS,
    };
  }
  if (found.kind === "unreadable") return { kind: "stamp-unreadable" };
  const stamp = found.kind === "present" ? found.record.stamp : null;
  if (stamp === null) return null;
  if (stamp.environment !== decision.environment) {
    return {
      kind: "differs-from-stamp",
      stamped: stamp.environment,
      environment: decision.environment,
    };
  }
  return stamp.environment === "production"
    ? anotherProject(stamp.hostProject, hostProject)
    : null;
}

/**
 * Held where a production stamp names a project of the same host other than
 * this deploy's. Nothing to compare where either side names none: such a
 * host relies on `NEXTLY_ENV`.
 */
function anotherProject(
  stamped: HostProject | null,
  current: HostProject | null
): HeldReason | null {
  if (stamped === null || current === null) return null;
  return stamped.host === current.host && stamped.id !== current.id
    ? { kind: "another-host-project", stamped, current }
    : null;
}

/** The stamp a first start or migrate writes for `decision`. */
async function stampFor(
  inputs: SiteEnvironmentInputs,
  decision: EnvironmentDecision,
  hostProject: HostProject | null
): Promise<SiteStamp> {
  const location = inputs.storageLocation();
  return {
    environment: decision.environment,
    environmentSource: decision.source,
    siteId: await inputs.siteId(),
    stampedAt: inputs.now().toISOString(),
    stampedBy: inputs.stampedBy,
    hostProject,
    storageFingerprint: location === null ? null : storageFingerprint(location),
    databaseFingerprint: await inputs.databaseFingerprint(),
    adoptedFrom: null,
  };
}

/**
 * Decide the site's environment from `inputs`, read the stamp, write the
 * first one where the database has none and the environment is not in doubt, and say whether
 * the site is held.
 *
 * @experimental
 */
export async function decideSiteEnvironment(
  inputs: SiteEnvironmentInputs
): Promise<SiteEnvironmentState> {
  const decision = decideEnvironment(inputs);
  const hostProject = hostProjectOf(inputs.env);
  let found = await readSiteRecord(inputs.meta);
  let stampedNow = false;
  const unstamped =
    found.kind === "absent" ||
    (found.kind === "present" && found.record.stamp === null);
  if (
    unstamped &&
    decision.unknownValue === undefined &&
    inputs.mayStamp(decision)
  ) {
    const stamp = await stampFor(inputs, decision, hostProject);
    found = await writeFirstStamp(inputs.meta, stamp);
    // Ours only where the stamp that landed is this one: another start's,
    // landed first, carries its own time and may carry another environment.
    stampedNow =
      found.kind === "present" && isDeepStrictEqual(found.record.stamp, stamp);
  }
  const heldReason = heldReasonOf(decision, found, hostProject);
  // Frozen through and through: every reader shares this one answer, so none
  // may change what another reads.
  return deepFrozen({
    environment: decision.environment,
    source: decision.source,
    because: decision.because,
    stamp: found.kind === "present" ? found.record.stamp : null,
    held: heldReason !== null,
    heldReason,
    hostProject,
    defaults: safetyDefaultsFor(decision.environment, inputs.defaultOverrides),
    stampedNow,
  });
}

/** `value` with it and every object inside it frozen. */
function deepFrozen<T>(value: T): T {
  if (value !== null && typeof value === "object" && !Object.isFrozen(value)) {
    for (const inner of Object.values(value)) deepFrozen(inner);
    Object.freeze(value);
  }
  return value;
}

/** Where an environment came from, as a log line says it. */
function sourceText(state: SiteEnvironmentState): string {
  if (state.source === "config") return "from NEXTLY_ENV";
  if (state.source === "host") return `from the host (${state.because})`;
  return `from where the database is (${state.because})`;
}

/** What a held site's log line says of why. */
function heldText(reason: HeldReason): string {
  switch (reason.kind) {
    case "unknown-environment-value":
      return `NEXTLY_ENV is "${reason.value}", which isn't an environment. The environments are ${reason.allowed.join(", ")}.`;
    case "differs-from-stamp":
      return `This database is stamped ${reason.stamped}; this start says ${reason.environment}. The stamp is unchanged.`;
    case "another-host-project":
      return `This database is stamped production by another ${reason.stamped.host} project.`;
    case "stamp-unreadable":
      return "This database's stamp can't be read by this release.";
  }
}

/**
 * The start-up log's lines for `state`: the environment and where it came from,
 * what the stamp says, and, for a held site, why it is held.
 *
 * @experimental
 */
export function logSiteEnvironment(
  state: SiteEnvironmentState,
  logger: Pick<Logger, "info" | "warn">
): void {
  const stampLine = state.stampedNow
    ? "; this start stamped the database with it"
    : state.stamp !== null && state.stamp.environment === state.environment
      ? "; the database's stamp agrees"
      : "";
  logger.info(
    `Site environment: ${state.environment}, ${sourceText(state)}${stampLine}.`
  );
  if (state.heldReason !== null) {
    logger.warn(`${heldText(state.heldReason)} The site started held.`);
  }
}
