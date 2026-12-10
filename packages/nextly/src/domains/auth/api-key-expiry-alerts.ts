/**
 * The regular check behind the API key expiry alert: a sweep, so every run of
 * the site's jobs asks it, at the runner's own instant.
 *
 * Each run:
 *
 * 1. closes the open alerts whose key is no longer a problem (revoked, gone,
 *    without an expiry, or moved past 14 days), by the rule the kind's own
 *    `resolve` reads, so an alert closes whether or not anyone opens the
 *    Inbox. First, so a long run of writes never keeps a fixed key's alert
 *    open.
 * 2. reads the active keys whose expiry is 14 days away or less, expired ones
 *    included, and records each one's alert for its owner (while their
 *    account is active) and for every super admin, each their own. A person
 *    who has it already at that stage is left alone; reaching the next stage
 *    rewrites it, unread again. A person made super admin since receives it.
 *
 * Each closing and each write starts only while the jobs pass has time left,
 * so a site with many keys near or past their expiry is worked through over
 * several passes, each picking up where the last stopped, rather than in one
 * invocation the host may end part way.
 *
 * Revoking a key closes its alert straight after the revoke
 * ({@link closeApiKeyExpiryAlert}); step 2 and the kind's `resolve` close it
 * if that did not.
 *
 * @module domains/auth/api-key-expiry-alerts
 */
import type { DrizzleAdapter } from "@nextlyhq/adapter-drizzle";

import { container } from "../../di/container";
import { NOTICES_TABLE } from "../../schemas/notices/table-name";
import { SUPER_ADMIN_SLUG } from "../../services/access/super-admin";
import { isSuperAdmin } from "../../services/lib/permissions";
import { userIdMatchFor } from "../../services/lib/user-id-match";
import type { Logger } from "../../services/shared";
import { consoleLogger } from "../../shared/types";
import { defineJob, type JobDefinition } from "../jobs/job-registry";
import { remainingPassMs } from "../jobs/remaining-pass";
import type { NoticesService } from "../notices/notices-service";

import {
  API_KEY_EXPIRY_NOTICE,
  API_KEYS_TABLE,
  apiKeysNoLongerExpiring,
  type ApiKeyExpiryNoticeData,
  expiryStage,
  FIRST_MARK_MS,
  idChunks,
  isStoredTrue,
  storedInstant,
} from "./api-key-expiry-notice";
import { RoleInheritanceService } from "./services/role-inheritance-service";
import { RoleService } from "./services/role-service";

/** The registered slug. Stated once so the registry and its tests agree. */
export const API_KEY_EXPIRY_ALERTS_JOB = "api-keys:expiry-alerts";

/**
 * The occurrence every alert of a key is recorded under: one alert per key and
 * person for the key's whole life, rewritten as it moves from stage to stage,
 * and reopened by a later expiry since its snapshot then differs.
 */
const OCCURRENCE = "expiry";

/** What the check reads and writes through. */
export interface ApiKeyExpiryAlertsDeps {
  adapter: DrizzleAdapter;
  notices: NoticesService;
}

/** What one run of the check did. */
export interface ApiKeyExpiryAlertsResult {
  /** Alerts created or rewritten. */
  recorded: number;
  /** Alerts closed, for everyone who held them. */
  closed: number;
  /** Whether the run got through all of it before its time ran out. */
  finished: boolean;
}

/** How a run is bounded: it starts nothing more once `hasTime` says no. */
export interface ApiKeyExpiryAlertsOptions {
  hasTime?: () => boolean;
}

/**
 * The account among `accounts` that `userId` names, compared as the database
 * compares user ids: a key's row on MySQL may spell its owner's id in another
 * case and still be theirs. The exact spelling first, so the comparison runs
 * only for a key whose owner is not found by it.
 */
function accountNamed(
  accounts: ReadonlySet<string>,
  userId: string,
  dialect: string | undefined
): string | undefined {
  if (accounts.has(userId)) return userId;
  const sameUser = userIdMatchFor(dialect);
  for (const account of accounts) {
    if (sameUser(userId, account)) return account;
  }
  return undefined;
}

/**
 * The accounts among `ids` that are active, read in one statement per 500.
 * An account deleted since is not among them.
 */
async function activeAccounts(
  adapter: DrizzleAdapter,
  ids: readonly string[]
): Promise<Set<string>> {
  const active = new Set<string>();
  for (const run of idChunks([...new Set(ids)])) {
    const rows = await adapter.select<{ id: unknown; isActive: unknown }>(
      "users",
      {
        columns: ["id", "isActive"],
        where: { and: [{ column: "id", op: "IN", value: run }] },
      }
    );
    for (const row of rows)
      if (isStoredTrue(row.isActive)) active.add(String(row.id));
  }
  return active;
}

/**
 * The people assigned role `roleId` or a role inheriting it, whatever their
 * account's state: the one reading of who holds a role through inheritance,
 * so every list of a role's people counts the same assignments.
 */
export async function roleHolders(
  adapter: DrizzleAdapter,
  roleId: string,
  log: Logger
): Promise<Set<string>> {
  const roleIds = [
    roleId,
    ...(await new RoleInheritanceService(adapter, log).listAncestorRolesOfAll([
      roleId,
    ])),
  ];
  const holders = new Set<string>();
  for (const run of idChunks(roleIds)) {
    const rows = await adapter.select<{ userId: unknown }>("user_roles", {
      columns: ["userId"],
      where: { and: [{ column: "roleId", op: "IN", value: run }] },
    });
    for (const row of rows) holders.add(String(row.userId));
  }
  return holders;
}

/**
 * Every active super admin now: the people holding the super-admin role, or a
 * role inheriting it, each confirmed by the same super-admin decision every
 * access check asks, so a role assignment no longer in force counts for
 * nothing.
 */
export async function superAdmins(adapter: DrizzleAdapter): Promise<string[]> {
  const log = container.has("logger")
    ? container.get<Logger>("logger")
    : consoleLogger;
  const role = await new RoleService(adapter, log).findRoleIdBySlug(
    SUPER_ADMIN_SLUG
  );
  if (role === null) return [];
  const candidates = await roleHolders(adapter, role.id, log);
  const active = await activeAccounts(adapter, [...candidates]);
  // One decision per candidate, and the candidates are only the holders of a
  // role that confers super-admin, so a handful; each answer is the cached
  // one every access check reads, so the check and access never disagree.
  const admins: string[] = [];
  for (const id of active) if (await isSuperAdmin(id)) admins.push(id);
  return admins;
}

/** The active keys expiring 14 days after `now` or sooner, expired ones too. */
async function keysNearExpiry(
  adapter: DrizzleAdapter,
  now: Date
): Promise<{ id: string; name: string; userId: string; expiresAt: Date }[]> {
  const rows = await adapter.select<{
    id: unknown;
    name: unknown;
    userId: unknown;
    expiresAt: unknown;
  }>(API_KEYS_TABLE, {
    columns: ["id", "name", "userId", "expiresAt"],
    where: {
      and: [
        { column: "isActive", op: "=", value: true },
        { column: "expiresAt", op: "IS NOT NULL" },
        {
          column: "expiresAt",
          op: "<=",
          value: new Date(now.getTime() + FIRST_MARK_MS),
        },
      ],
    },
  });
  const keys: { id: string; name: string; userId: string; expiresAt: Date }[] =
    [];
  for (const row of rows) {
    const expiresAt = storedInstant(row.expiresAt);
    if (expiresAt === null) continue;
    keys.push({
      id: String(row.id),
      name: String(row.name),
      userId: String(row.userId),
      expiresAt,
    });
  }
  return keys;
}

/**
 * The keys with an open expiry alert, each once. Read by the alerts' subject,
 * the column pair the notices table indexes, so the read covers this kind's
 * rows and not every notice.
 */
async function keysWithOpenAlerts(adapter: DrizzleAdapter): Promise<string[]> {
  const rows = await adapter.select<{ subjectId: unknown }>(NOTICES_TABLE, {
    columns: ["subjectId"],
    where: {
      and: [
        {
          column: "subjectType",
          op: "=",
          value: API_KEY_EXPIRY_NOTICE.subjectType,
        },
        { column: "kind", op: "=", value: API_KEY_EXPIRY_NOTICE.key },
        { column: "resolvedAt", op: "IS NULL" },
      ],
    },
  });
  return [...new Set(rows.map(row => String(row.subjectId)))];
}

/** What an alert reports, stage and expiry, as one comparable value. */
function report(stage: unknown, expiresAt: unknown): string {
  return `${String(stage)}|${String(expiresAt)}`;
}

/**
 * What a stored snapshot reports: its JSON text on SQLite, a value elsewhere.
 * A snapshot it cannot read, malformed text included, reports nothing a check
 * would write, so the check writes it again rather than one bad row stopping
 * every run.
 */
function storedReport(value: unknown): string {
  let parsed: unknown = value;
  if (typeof value === "string") {
    try {
      parsed = JSON.parse(value);
    } catch {
      return "";
    }
  }
  if (typeof parsed !== "object" || parsed === null) return "";
  return report(
    "stage" in parsed ? parsed.stage : undefined,
    "expiresAt" in parsed ? parsed.expiresAt : undefined
  );
}

/** One person's alert about one key, as a map key. */
function personKey(userId: string, keyId: string): string {
  return `${userId}\u0000${keyId}`;
}

/**
 * What each person's alert about these keys reports now, stage and expiry, by
 * {@link personKey}: one read per 500 keys through the subject index. The
 * check writes only where this differs, so a run that finds every alert as it
 * left it writes nothing, however many keys stay near or past their expiry.
 */
async function reportedNow(
  adapter: DrizzleAdapter,
  keyIds: readonly string[]
): Promise<Map<string, string>> {
  const reported = new Map<string, string>();
  for (const run of idChunks(keyIds)) {
    const rows = await adapter.select<{
      userId: unknown;
      subjectId: unknown;
      data: unknown;
    }>(NOTICES_TABLE, {
      columns: ["userId", "subjectId", "data"],
      where: {
        and: [
          {
            column: "subjectType",
            op: "=",
            value: API_KEY_EXPIRY_NOTICE.subjectType,
          },
          { column: "subjectId", op: "IN", value: run },
          { column: "kind", op: "=", value: API_KEY_EXPIRY_NOTICE.key },
        ],
      },
    });
    for (const row of rows) {
      reported.set(
        personKey(String(row.userId), String(row.subjectId)),
        storedReport(row.data)
      );
    }
  }
  return reported;
}

/** A key near its expiry, as `keysNearExpiry` reads it. */
type NearKey = Awaited<ReturnType<typeof keysNearExpiry>>[number];

/** One person's alert about one key, as the run is to write it. */
interface AlertToWrite {
  userId: string;
  keyId: string;
  data: ApiKeyExpiryNoticeData;
}

/**
 * The alerts a run owes at `now`: for each key, its super admins and its
 * owner (while their account is active), less those who have it already at
 * this stage and expiry. Read, not written, so the writes that follow can be
 * stopped between any two.
 */
async function alertsToWrite(
  adapter: DrizzleAdapter,
  keys: readonly NearKey[],
  now: Date
): Promise<AlertToWrite[]> {
  const admins = await superAdmins(adapter);
  const owners = await activeAccounts(
    adapter,
    keys.map(key => key.userId)
  );
  const reported = await reportedNow(
    adapter,
    keys.map(key => key.id)
  );
  const owed: AlertToWrite[] = [];
  for (const key of keys) {
    const stage = expiryStage(key.expiresAt, now);
    if (stage === null) continue;
    const data = {
      name: key.name,
      expiresAt: key.expiresAt.toISOString(),
      stage,
    };
    const people = new Set(admins);
    // Recorded under the account's own spelling of its id, the one the
    // owner's Inbox is read by.
    const owner = accountNamed(owners, key.userId, adapter.dialect);
    if (owner !== undefined) people.add(owner);
    const reporting = report(stage, data.expiresAt);
    for (const userId of people) {
      if (reported.get(personKey(userId, key.id)) !== reporting) {
        owed.push({ userId, keyId: key.id, data });
      }
    }
  }
  return owed;
}

/**
 * One run of the check at `now`: close the alerts whose key is no longer a
 * problem, then record the alerts of keys near their expiry. Read and written
 * on the pool, one person at a time, as an alert for many people is.
 *
 * A person's alert is written only when it is new to them, or its stage or
 * the key's expiry changed: renaming a key alone does not bring its alert
 * back unread, and the new name shows from the next stage. So a run stopped
 * by `hasTime` loses nothing: the next one skips what this one wrote.
 */
export async function recordApiKeyExpiryAlerts(
  deps: ApiKeyExpiryAlertsDeps,
  now: Date,
  options: ApiKeyExpiryAlertsOptions = {}
): Promise<ApiKeyExpiryAlertsResult> {
  const hasTime = options.hasTime ?? (() => true);
  const result: ApiKeyExpiryAlertsResult = {
    recorded: 0,
    closed: 0,
    finished: false,
  };
  if (!(await deps.notices.ready())) return result;

  const open = await keysWithOpenAlerts(deps.adapter);
  for (const keyId of await apiKeysNoLongerExpiring(deps.adapter, open, now)) {
    if (!hasTime()) return result;
    result.closed += await deps.notices.resolve({
      kind: API_KEY_EXPIRY_NOTICE,
      subjectId: keyId,
    });
  }

  const keys = await keysNearExpiry(deps.adapter, now);
  const owed =
    keys.length > 0 ? await alertsToWrite(deps.adapter, keys, now) : [];
  for (const alert of owed) {
    if (!hasTime()) return result;
    const written = await deps.notices.record({
      kind: API_KEY_EXPIRY_NOTICE,
      userId: alert.userId,
      subjectId: alert.keyId,
      occurrence: OCCURRENCE,
      data: alert.data,
      // The site's own check, not anyone's act.
      actor: null,
    });
    if (written.created || written.replaced === true) result.recorded += 1;
  }
  result.finished = true;
  return result;
}

/**
 * Close a revoked key's expiry alert for everyone who received it, straight
 * after the revoke. A failure is logged, by the key's id and name alone, and
 * never undoes or fails the revoke: the key is refused either way, and the
 * regular check and the kind's `resolve` close the alert later.
 */
export async function closeApiKeyExpiryAlert(
  key: { id: string; name: string },
  logger: Pick<Logger, "warn">
): Promise<void> {
  if (!container.has("noticesService")) return;
  try {
    await container.get<NoticesService>("noticesService").resolve({
      kind: API_KEY_EXPIRY_NOTICE,
      subjectId: key.id,
    });
  } catch (error) {
    logger.warn(
      "A revoked API key's expiry alert could not be closed; the next jobs run closes it",
      {
        keyId: key.id,
        keyName: key.name,
        error: error instanceof Error ? error.message : String(error),
      }
    );
  }
}

/**
 * The check as a job: a sweep, since an expiry mark passes at an instant with
 * no request attached, so a trigger keeps one queued and every jobs run asks
 * it, at the runner's own `now`. It stops starting work when the pass's time
 * is spent: the time left is a duration from the runner's own clock, so it
 * is counted down on this one. The notices service is the one registered
 * when it runs; without one, there is nothing to record into.
 */
export function createApiKeyExpiryAlertsJob(
  adapter: DrizzleAdapter
): JobDefinition {
  return defineJob({
    slug: API_KEY_EXPIRY_ALERTS_JOB,
    sweep: true,
    handler: async (_input, context) => {
      if (!container.has("noticesService")) return;
      const stopAt = Date.now() + remainingPassMs(context);
      await recordApiKeyExpiryAlerts(
        {
          adapter,
          notices: container.get<NoticesService>("noticesService"),
        },
        context.now,
        { hasTime: () => Date.now() < stopAt }
      );
    },
  });
}
