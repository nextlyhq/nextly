/**
 * The site's "Email system alerts" setting: whether the people who receive
 * system alerts (`system-alerts`) are also emailed them. On unless someone
 * turns it off.
 *
 * Off stops the email only: every system alert is still recorded in each
 * holder's Inbox. It is the quiet switch for a staging or test site.
 *
 * Two inputs, kept apart:
 *
 * - the stored setting, `system-alerts.emails` in `nextly_meta`, with when
 *   and by whom it last changed; nothing is stored until a person changes it,
 *   so a new or upgraded site reads on. The key is one of the site's own
 *   (`domains/meta/site-own-keys`), so an export, an import or a site-to-site
 *   copy of content never carries it;
 * - the environment override, `NEXTLY_SYSTEM_ALERT_EMAILS`, read where the
 *   site is deployed. `off` turns the emails off whatever is stored, and
 *   wins: a staging site often runs on a copy of production's database, which
 *   carries production's setting with it, and only the environment is the
 *   staging site's own. `on`, or no value, leaves it to the setting. Any
 *   other value is a mistake, warned about once per value and otherwise
 *   ignored, so the setting decides. The override is reported beside the
 *   stored setting and never written into it: removing the variable gives
 *   back whatever the setting held.
 *
 * @module domains/notices/system-alert-emails
 * @experimental
 */

import { z } from "zod";

import type { RequestActor } from "../../auth/request-actor";
import { NextlyError } from "../../errors/nextly-error";
import { getNextlyLogger } from "../../observability/logger";
import type { MetaEntry } from "../meta/services/meta-service";
import {
  changeStoredSwitch,
  type StoredSwitchChangeDeps,
} from "../meta/stored-switch";

type Env = Readonly<Record<string, string | undefined>>;

/**
 * The environment variable that turns system alert emails off where the site
 * is deployed.
 */
const SYSTEM_ALERT_EMAILS_VARIABLE = "NEXTLY_SYSTEM_ALERT_EMAILS";

/** The variable, as the state names what holds the setting off. */
export type SystemAlertEmailsLock = typeof SYSTEM_ALERT_EMAILS_VARIABLE;

/**
 * The start of every `nextly_meta` key system alerts keep, which makes each a
 * key of the site's own.
 *
 * @experimental
 */
export const SYSTEM_ALERTS_META_PREFIX = "system-alerts.";

/** The stored setting's key. */
const SYSTEM_ALERT_EMAILS_KEY = `${SYSTEM_ALERTS_META_PREFIX}emails`;

/**
 * The values that turn the emails off: `off`, and the other spellings of "no"
 * a deployment's environment commonly carries.
 */
const OFF_VALUES = ["off", "false", "0", "no"] as const;
const TURNS_OFF: ReadonlySet<string> = new Set(OFF_VALUES);

/**
 * The override's accepted values, parsed at the boundary: trimmed and in any
 * case. Each of {@link OFF_VALUES} turns the emails off; `on`, `true`, `1`
 * and `yes` leave them to the setting.
 */
const OverrideValue = z
  .string()
  .trim()
  .toLowerCase()
  .pipe(z.enum([...OFF_VALUES, "on", "true", "1", "yes"]));

/**
 * The stored record, parsed at the database boundary. `changeId` is the
 * change that wrote it, random per attempt, so a change can tell its own
 * write from another's that stored the same values in the same instant.
 */
const StoredSetting = z.object({
  changeId: z.string(),
  enabled: z.boolean(),
  changedAt: z.string(),
  changedBy: z.object({ type: z.string(), id: z.string() }).nullable(),
});
type StoredSetting = z.infer<typeof StoredSetting>;

/**
 * How the setting reads: whether system alert emails go now, the stored
 * setting, the variable holding them off, and when the setting last changed.
 * Never who: the activity row names them, to whoever may read settings.
 *
 * @experimental
 */
export interface SystemAlertEmailsState {
  /** Whether the emails go now: the setting, unless the override is `off`. */
  enabled: boolean;
  /** The stored setting, on where nothing is stored. */
  setting: boolean;
  lockedBy: SystemAlertEmailsLock | null;
  changedAt: string | null;
}

/**
 * What the setting is read through: its key's entry, asked for as `unknown`
 * because the value is parsed here ({@link StoredSetting}). The site's meta
 * store is one.
 *
 * @experimental
 */
export interface SystemAlertEmailsReader {
  getEntry(key: string): Promise<MetaEntry>;
}

/** The invalid values already warned about, so each is warned about once. */
const warnedValues = new Set<string>();

/**
 * The override as the environment sets it: `off` for any of the values that
 * turn the emails off ({@link OFF_VALUES}), or `null` where it leaves them to
 * the setting (no value, an empty one, `on` or another spelling of yes, or a
 * value it does not accept, which is warned about once).
 *
 * @experimental
 */
export function systemAlertEmailsOverride(env: Env): "off" | null {
  const raw = env[SYSTEM_ALERT_EMAILS_VARIABLE];
  if (raw === undefined || raw.trim() === "") return null;
  const parsed = OverrideValue.safeParse(raw);
  if (parsed.success) return TURNS_OFF.has(parsed.data) ? "off" : null;
  if (!warnedValues.has(raw)) {
    warnedValues.add(raw);
    getNextlyLogger().warn({
      kind: "system-alert-emails-invalid-override",
      message: `${SYSTEM_ALERT_EMAILS_VARIABLE} accepts "off", "false", "0" or "no" to turn system alert emails off, and "on", "true", "1" or "yes" to leave them to the setting; its value is ignored, so the "Email system alerts" setting decides.`,
    });
  }
  return null;
}

/** For tests only: warn about every invalid value again. */
export function forgetSystemAlertEmailsWarningsForTests(): void {
  warnedValues.clear();
}

/** The stored record, or `null` for no row or a value this never wrote. */
function storedSettingOf(entry: MetaEntry): StoredSetting | null {
  if (!entry.present) return null;
  const parsed = StoredSetting.safeParse(entry.value);
  return parsed.success ? parsed.data : null;
}

/** How a stored record (or its absence) reads under the override. */
function stateOf(
  stored: StoredSetting | null,
  lockedBy: SystemAlertEmailsLock | null
): SystemAlertEmailsState {
  const setting = stored?.enabled ?? true;
  return {
    enabled: lockedBy === null && setting,
    setting,
    lockedBy,
    changedAt: stored?.changedAt ?? null,
  };
}

/** The variable holding the emails off, or `null`. */
function lockOf(env: Env): SystemAlertEmailsLock | null {
  return systemAlertEmailsOverride(env) === "off"
    ? SYSTEM_ALERT_EMAILS_VARIABLE
    : null;
}

/**
 * How the setting reads now. Under the override the emails are off whatever
 * is stored; the stored setting is still read, and reported as it stands, so
 * the screen can show what removing the variable would give back.
 *
 * @experimental
 */
export async function readSystemAlertEmails(
  meta: SystemAlertEmailsReader,
  env: Env
): Promise<SystemAlertEmailsState> {
  const lockedBy = lockOf(env);
  const entry = await meta.getEntry(SYSTEM_ALERT_EMAILS_KEY);
  return stateOf(storedSettingOf(entry), lockedBy);
}

/**
 * Whether system alert emails go now: off under the override, with no read;
 * otherwise the stored setting. The one answer the alerts' site email switch
 * and the setting's own screen both come from.
 *
 * @experimental
 */
export async function systemAlertEmailsOn(
  meta: SystemAlertEmailsReader,
  env: Env
): Promise<boolean> {
  if (lockOf(env) !== null) return false;
  return (await readSystemAlertEmails(meta, env)).enabled;
}

/**
 * What {@link changeSystemAlertEmails} reads and writes through: what every
 * stored switch's change does (`meta/stored-switch`).
 *
 * @experimental
 */
export type SystemAlertEmailsChangeDeps = StoredSwitchChangeDeps;

/**
 * Turn the setting on or off for `actor`.
 *
 * Refused while the override holds the emails off, before anything is read
 * or written: the setting would not apply until the variable is removed, and
 * a change that seems to do nothing is worse than one refused with its
 * reason.
 *
 * The setting and its activity row are one transaction, run as every stored
 * switch's change is (`changeStoredSwitch`): two changes at once cannot both
 * win, and a setting already as asked changes and records nothing.
 *
 * @experimental
 */
export async function changeSystemAlertEmails(
  deps: SystemAlertEmailsChangeDeps,
  input: { enabled: boolean; actor: RequestActor; env: Env; now?: Date }
): Promise<{ changed: boolean; state: SystemAlertEmailsState }> {
  const lockedBy = lockOf(input.env);
  if (lockedBy !== null) {
    throw NextlyError.conflict({
      reason: "state",
      message: `System alert emails are off because ${lockedBy}=off is set where the site is deployed, so this setting can't be changed here.`,
      logContext: { lockedBy, requested: input.enabled },
    });
  }
  return changeStoredSwitch(
    deps,
    {
      key: SYSTEM_ALERT_EMAILS_KEY,
      storedOf: storedSettingOf,
      // Unlocked, `enabled` is the stored setting, which a change moves.
      stateOf: stored => stateOf(stored, null),
      recordOf: (change): StoredSetting => change,
    },
    input
  );
}
