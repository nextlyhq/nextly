/**
 * The role service: the one answer, for a running site, to what it is.
 *
 * It answers the role and where it came from, the database's stamp, whether
 * the site is held and why, the host's identity for this deploy's project,
 * and the safety defaults of the role. Every feature that behaves by role
 * asks it; none reads the environment itself, and nothing can write what it
 * answers.
 *
 * The answer is decided once, at the first ask after the database connects,
 * and kept for as long as the site runs on that database: a start asks it as
 * one of its steps, and a send that comes first asks it too, so no send is
 * ever made before it. Deciding writes the stamp where the database has none
 * (`stamp/store`), never in `next build`, and never while the role is in
 * doubt.
 *
 * The site starts held when:
 * - `NEXTLY_SITE_ROLE` holds a value that is not a role;
 * - its role differs from the database's stamp (a copy of production's
 *   database started as staging; a database stamped `production` by its
 *   server, started under `next dev`): the stamp is left as it is;
 * - both say `production`, under another project of the same host (a copy
 *   deployed to a second project);
 * - the stamp is there in a form this release cannot read.
 * Acting on held mode belongs to the features that send.
 *
 * @module domains/environments/role/service
 * @experimental
 */

import { isDeepStrictEqual } from "node:util";

import type { DatabaseAddressInput } from "../../../shared/lib/database-place";
import type { Logger } from "../../../shared/types";
import { safetyDefaultsFor, type SafetyDefaults } from "../defaults";
import { storageFingerprint } from "../stamp/fingerprint";
import type { SiteStamp } from "../stamp/shape";
import {
  readSiteRecord,
  writeFirstStamp,
  type StampMeta,
  type StoredSiteRecord,
} from "../stamp/store";

import {
  hostProjectOf,
  type HostProject,
  type RoleEnvironment,
} from "./host-signals";
import { SITE_ROLES, type RoleSource, type SiteRole } from "./roles";
import { decideRole, type RoleDecision } from "./rule";

/** Why a site started held. @experimental */
export type HeldReason =
  | {
      kind: "unknown-role-value";
      /** `NEXTLY_SITE_ROLE` as written. */
      value: string;
      allowed: readonly SiteRole[];
    }
  | { kind: "differs-from-stamp"; stamped: SiteRole; role: SiteRole }
  | {
      kind: "another-host-project";
      stamped: HostProject;
      current: HostProject;
    }
  | { kind: "stamp-unreadable" };

/** What the role service answers. @experimental */
export interface SiteRoleState {
  readonly role: SiteRole;
  readonly source: RoleSource;
  /** What decided the role, in a log line's words. */
  readonly because: string;
  /** The database's stamp, or null where it has none yet. */
  readonly stamp: SiteStamp | null;
  readonly held: boolean;
  readonly heldReason: HeldReason | null;
  /** The host's identity for this deploy's project, where the host gives one. */
  readonly hostProject: HostProject | null;
  /** The role's safety defaults. */
  readonly defaults: Readonly<SafetyDefaults>;
  /** Whether this decision wrote the database's first stamp. */
  readonly stampedNow: boolean;
}

/** What a decision reads, and how it may write. */
export interface SiteRoleInputs {
  meta: StampMeta;
  env: RoleEnvironment;
  database: DatabaseAddressInput;
  productionStart: boolean;
  /**
   * Whether a decision may write the database's first stamp. Asked only for
   * a role that is not in doubt, and never in `next build`.
   */
  mayStamp: (decision: RoleDecision) => boolean;
  /** What writes the stamp: the site's start, or `nextly migrate`. */
  stampedBy: SiteStamp["stampedBy"];
  /** The site ID to stamp beside, made where the database has none. */
  siteId: () => Promise<string | null>;
  /** Where the site keeps its media (`MediaStorage.locationDescription`), or null. */
  storageLocation: () => string | null;
  now: () => Date;
}

/** Why a site with this decision, stored record and project starts held, or null. */
function heldReasonOf(
  decision: RoleDecision,
  found: StoredSiteRecord,
  hostProject: HostProject | null
): HeldReason | null {
  if (decision.unknownValue !== undefined) {
    return {
      kind: "unknown-role-value",
      value: decision.unknownValue,
      allowed: SITE_ROLES,
    };
  }
  if (found.kind === "unreadable") return { kind: "stamp-unreadable" };
  const stamp = found.kind === "present" ? found.record.stamp : null;
  if (stamp === null) return null;
  if (stamp.role !== decision.role) {
    return {
      kind: "differs-from-stamp",
      stamped: stamp.role,
      role: decision.role,
    };
  }
  return stamp.role === "production"
    ? anotherProject(stamp.hostProject, hostProject)
    : null;
}

/**
 * Held where a production stamp names a project of the same host other than
 * this deploy's. Nothing to compare where either side names none: such a
 * host relies on `NEXTLY_SITE_ROLE`.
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
  inputs: SiteRoleInputs,
  decision: RoleDecision,
  hostProject: HostProject | null
): Promise<SiteStamp> {
  const location = inputs.storageLocation();
  return {
    role: decision.role,
    roleSource: decision.source,
    siteId: await inputs.siteId(),
    stampedAt: inputs.now().toISOString(),
    stampedBy: inputs.stampedBy,
    hostProject,
    storageFingerprint: location === null ? null : storageFingerprint(location),
    adoptedFrom: null,
  };
}

/**
 * Decide the site's role from `inputs`, read the stamp, write the first one
 * where the database has none and the role is not in doubt, and say whether
 * the site is held.
 *
 * @experimental
 */
export async function decideSiteRole(
  inputs: SiteRoleInputs
): Promise<SiteRoleState> {
  const decision = decideRole(inputs);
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
    // landed first, carries its own time and may carry another role.
    stampedNow =
      found.kind === "present" && isDeepStrictEqual(found.record.stamp, stamp);
  }
  const heldReason = heldReasonOf(decision, found, hostProject);
  // Frozen through and through: every reader shares this one answer, so none
  // may change what another reads.
  return deepFrozen({
    role: decision.role,
    source: decision.source,
    because: decision.because,
    stamp: found.kind === "present" ? found.record.stamp : null,
    held: heldReason !== null,
    heldReason,
    hostProject,
    defaults: safetyDefaultsFor(decision.role),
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

/** Where a role came from, as a log line says it. */
function sourceText(state: SiteRoleState): string {
  if (state.source === "config") return "from NEXTLY_SITE_ROLE";
  if (state.source === "host") return `from the host (${state.because})`;
  return `from where the database is (${state.because})`;
}

/** What a held site's log line says of why. */
function heldText(reason: HeldReason): string {
  switch (reason.kind) {
    case "unknown-role-value":
      return `NEXTLY_SITE_ROLE is "${reason.value}", which isn't a role. The roles are ${reason.allowed.join(", ")}.`;
    case "differs-from-stamp":
      return `This database is stamped ${reason.stamped}; this start says ${reason.role}. The stamp is unchanged.`;
    case "another-host-project":
      return `This database is stamped production by another ${reason.stamped.host} project.`;
    case "stamp-unreadable":
      return "This database's stamp can't be read by this release.";
  }
}

/**
 * The start-up log's lines for `state`: the role and where it came from,
 * what the stamp says, and, for a held site, why it is held.
 *
 * @experimental
 */
export function logSiteRole(
  state: SiteRoleState,
  logger: Pick<Logger, "info" | "warn">
): void {
  const stampLine = state.stampedNow
    ? "; this start stamped the database with it"
    : state.stamp !== null && state.stamp.role === state.role
      ? "; the database's stamp agrees"
      : "";
  logger.info(`Site role: ${state.role}, ${sourceText(state)}${stampLine}.`);
  if (state.heldReason !== null) {
    logger.warn(`${heldText(state.heldReason)} The site started held.`);
  }
}
