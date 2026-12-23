/**
 * Each person's notification settings: per kind, whether its items show in
 * their Inbox ("In the app") and whether its email is sent to them ("Email").
 *
 * A kind declares its defaults (`channels`); a person's own choice is stored
 * only where it differs from them, one row per person and kind, and within
 * it only the switch they changed (and the other where a rule below showed
 * it otherwise than stored): the other is null and follows the kind's
 * default, so a default that changes later moves everyone who did not choose
 * that switch themselves. A switch set back to its default is null again, and
 * a row with both null is removed, not kept. A stored choice for a kind no
 * longer registered, or one the person may no longer receive, is never read:
 * the kinds asked about are always the person's own receivable ones.
 *
 * Two rules hold whatever is stored:
 *
 * - A kind that can never be emailed (`email: "never"`) has its Email off,
 *   and one whose email always goes (`email: "always"`) has it on.
 * - A critical kind never has both off: the one left on is locked, and a
 *   write that would turn both off is refused. A critical kind that can never
 *   be emailed is therefore always in the app.
 * - On a site that cannot send email, a critical kind is always in the app:
 *   its Email reaches nobody, so In the app is locked on and a write turning
 *   it off is refused. Where the site sends email, this rule changes nothing.
 *   The same holds for one critical kind while its own site switch over its
 *   email reads `off` (the kind's `siteEmail`, such as "Email system
 *   alerts"): its email goes to nobody then either.
 *
 * @module domains/notices/notice-settings
 */
import { isDatabaseError } from "@nextlyhq/adapter-drizzle/types";
import { z } from "zod";

import { NextlyError } from "../../errors";
import { NOTICE_SETTINGS_TABLE } from "../../schemas/notice-settings/table-name";
import { uuidV7 } from "../../utils/uuid-v7";
import type { VersionsWhere, VersionsWhereCondition } from "../versions/db-api";

import {
  isCriticalKind,
  noticeEmailTiming,
  noticeKindSource,
  type NoticeEmailTiming,
  type NoticeKind,
  type NoticeSiteEmail,
  type NoticeSource,
} from "./notice-kinds";
import { tabOfIntent, type NoticeTab } from "./notice-query";
import { siteSendsEmail } from "./site-sends-email";

/** A person's two switches for one kind. */
export interface NoticeChoice {
  inApp: boolean;
  email: boolean;
}

/** What is stored of a person's choice: null where they follow the default. */
interface StoredChoice {
  inApp: boolean | null;
  email: boolean | null;
}

/**
 * One row of a person's notification settings, as the section shows it.
 *
 * @experimental
 */
export interface NoticeSetting {
  /** The kind's key. */
  kind: string;
  label: string;
  /** The Inbox tab its items are listed in, which the section groups by. */
  tab: NoticeTab;
  critical: boolean;
  /** The person's switches now: their choice, or the kind's defaults. */
  inApp: boolean;
  email: boolean;
  /** The kind's own defaults, which "Reset to defaults" returns to. */
  defaults: NoticeChoice;
  /**
   * Whether the person set either switch themselves, so "Reset to defaults"
   * has something to undo: true even where a later default now matches
   * what they chose, since their choice still stands over it.
   */
  overridden: boolean;
  /** When its email goes, or `null` for a kind that is never emailed. */
  emailTiming: NoticeEmailTiming | null;
  /** The switches the person cannot change now, and why is the kind's. */
  locked: { inApp: boolean; email: boolean };
  /**
   * Why Email is locked on, for a kind whose email always goes, in the
   * kind's own words; `null` for every other kind.
   */
  emailAlwaysReason: string | null;
  /** The site's own switch over its email, where the kind's area has one. */
  siteEmail: NoticeSiteEmail;
  /**
   * The plugin the kind comes from, which the section lists it under, or
   * `null` for one of core's.
   *
   * @experimental
   */
  source: NoticeSource | null;
}

/**
 * A change to one kind's switches: either or both.
 *
 * @experimental
 */
export type NoticeSettingChange = Partial<NoticeChoice>;

/**
 * A change's two switches as a caller outside the process's types sends
 * them, REST and the Direct API alike: each optional, and a boolean.
 */
export const NOTICE_SETTING_SWITCHES = {
  inApp: z.boolean().optional(),
  email: z.boolean().optional(),
};

/** Whether a change names a switch, without which it saves nothing. */
export function namesASwitch(change: NoticeSettingChange): boolean {
  return change.inApp !== undefined || change.email !== undefined;
}

/** What the settings read and write through. */
export interface NoticeSettingsDb {
  tableExists(table: string): Promise<boolean>;
  select<T = unknown>(
    table: string,
    options?: { where?: VersionsWhere; columns?: string[] }
  ): Promise<T[]>;
  upsert<T = unknown>(
    table: string,
    data: Record<string, unknown>,
    options: { conflictColumns: string[]; updateColumns?: string[] }
  ): Promise<T>;
  updateCount(
    table: string,
    data: Record<string, unknown>,
    where: VersionsWhere
  ): Promise<number>;
  delete(table: string, where: VersionsWhere): Promise<number>;
}

/** What a kind declares, filled in: the defaults a person starts from. */
function channelDefaults(kind: NoticeKind<unknown>): {
  defaults: NoticeChoice;
  emailTiming: NoticeEmailTiming | null;
} {
  const channels = kind.channels ?? {};
  const email = emailUnderRule(
    kind,
    typeof channels.email === "boolean" ? channels.email : true
  );
  return {
    // The declared defaults under the same rules a choice is held to, so a
    // kind declared both off and critical starts, and resets, in the app.
    defaults: {
      inApp: isCriticalKind(kind) && !email ? true : (channels.inApp ?? true),
      email,
    },
    // The timing the email follows, so the words beside the switch are its own.
    emailTiming: noticeEmailTiming(kind),
  };
}

/**
 * Email as a kind's own rule leaves `chosen`: off for a kind never emailed,
 * on for one always emailed, and as chosen for any other.
 */
function emailUnderRule(kind: NoticeKind<unknown>, chosen: boolean): boolean {
  const rule = kind.channels?.email;
  if (rule === "never") return false;
  if (rule === "always") return true;
  return chosen;
}

/**
 * The switches as they stand for a kind: the person's stored choice over the
 * defaults, with the rules applied, so a row stored before a kind became
 * never-emailed or critical, or before the site stopped sending email, still
 * reads as the rules allow. `sendsEmail` is whether the kind's email can go
 * on this site ({@link kindEmailCanGo}): it moves only a critical kind's In
 * the app, so `true` reads every other kind the same as the real answer
 * would.
 */
function effective(
  kind: NoticeKind<unknown>,
  stored: StoredChoice | undefined,
  sendsEmail: boolean
): NoticeChoice {
  const { defaults } = channelDefaults(kind);
  // Each switch the person set, and the kind's default for the other.
  const choice: NoticeChoice = {
    inApp: stored?.inApp ?? defaults.inApp,
    email: stored?.email ?? defaults.email,
  };
  const email = emailUnderRule(kind, choice.email);
  // Never both off for a critical kind, nor only Email on where no email
  // goes: in the app is the one kept.
  const inApp =
    isCriticalKind(kind) && (!email || !sendsEmail) ? true : choice.inApp;
  return { inApp, email };
}

/**
 * Which switches cannot change now: Email on a kind never emailed, and on a
 * critical kind the one still on when the other is off, and In the app
 * where its email cannot go (`sendsEmail`, as {@link effective} reads it).
 */
function lockedOf(
  kind: NoticeKind<unknown>,
  choice: NoticeChoice,
  sendsEmail: boolean
): NoticeSetting["locked"] {
  const never = kind.channels?.email === "never";
  const always = kind.channels?.email === "always";
  const critical = isCriticalKind(kind);
  return {
    inApp: critical && (!choice.email || !sendsEmail),
    email: never || always || (critical && !choice.inApp),
  };
}

/**
 * Whether a kind's email can go on this site at all, for the rules a
 * critical kind is held to: the site sends email (`sendsEmail`), and the
 * kind's own site switch (`site`) is not off. A kind that is not critical is
 * read the same either way, so its switch is not asked.
 */
function kindEmailCanGo(
  kind: NoticeKind<unknown>,
  sendsEmail: boolean,
  site: NoticeSiteEmail
): boolean {
  return sendsEmail && !(isCriticalKind(kind) && site === "off");
}

/**
 * {@link kindEmailCanGo}, asking the kind's site switch only where it can
 * change the answer: a critical kind, on a site that sends email.
 */
async function kindEmailCanGoNow(
  kind: NoticeKind<unknown>,
  sendsEmail: boolean
): Promise<boolean> {
  if (!sendsEmail || !isCriticalKind(kind)) return sendsEmail;
  return kindEmailCanGo(kind, sendsEmail, await siteEmailOf(kind));
}

/** A setting row as the section shows it. */
async function settingOf(
  kind: NoticeKind<unknown>,
  stored: StoredChoice | undefined,
  sendsEmail: boolean
): Promise<NoticeSetting> {
  const { defaults, emailTiming } = channelDefaults(kind);
  const site = await siteEmailOf(kind);
  // Whether its email can go at all: on a site that sends email, a critical
  // kind whose own site switch is off is still held in the app.
  const canGo = kindEmailCanGo(kind, sendsEmail, site);
  const choice = effective(kind, stored, canGo);
  return {
    kind: kind.key,
    label: kind.label,
    tab: tabOfIntent(kind.intent),
    critical: isCriticalKind(kind),
    ...choice,
    defaults,
    overridden:
      stored !== undefined && (stored.inApp !== null || stored.email !== null),
    emailTiming,
    locked: lockedOf(kind, choice, canGo),
    emailAlwaysReason:
      kind.channels?.email === "always"
        ? (kind.channels.emailAlwaysReason ?? null)
        : null,
    siteEmail: site,
    source: await noticeKindSource(kind.key),
  };
}

/**
 * The site's switch over a kind's email, as its area reports it; "on" where
 * it has none, or where it cannot say now, so one unhealthy area never takes
 * the section down. The one reading the settings and the email both ask.
 */
export async function siteEmailOf(
  kind: NoticeKind<unknown>
): Promise<NoticeSiteEmail> {
  if (kind.siteEmail === undefined) return "on";
  try {
    return await kind.siteEmail();
  } catch {
    return "on";
  }
}

/** A stored row, its booleans as each driver answers them. */
interface StoredRow {
  kind: unknown;
  inApp: unknown;
  email: unknown;
}

/**
 * A person's notification settings: reading them, saving one kind's change,
 * and resetting them all. Always for the one person named, and only ever over
 * the kinds the caller hands in, which are that person's receivable ones.
 */
export class NoticeSettings {
  /** Once seen, the table stays; absence is probed again on each call. */
  private tableKnownPresent = false;

  /** Whether the site can send email, asked only where it decides something. */
  private readonly siteSendsEmail: () => Promise<boolean>;

  constructor(
    private readonly db: NoticeSettingsDb,
    deps: { siteSendsEmail?: () => Promise<boolean> } = {}
  ) {
    this.siteSendsEmail = deps.siteSendsEmail ?? siteSendsEmail;
  }

  /**
   * Whether the site sends email, for reading these kinds: asked only where
   * one is critical, the only kind its answer moves, and `true` otherwise,
   * which reads the others the same.
   */
  private async sendsEmailFor(
    kinds: readonly NoticeKind<unknown>[]
  ): Promise<boolean> {
    return kinds.some(kind => isCriticalKind(kind))
      ? this.siteSendsEmail()
      : true;
  }

  /** This person's stored choices, by kind; none before `nextly migrate`. */
  async stored(userId: string): Promise<Map<string, StoredChoice>> {
    if (!(await this.tablePresent())) return new Map();
    const rows = await this.db.select<StoredRow>(NOTICE_SETTINGS_TABLE, {
      columns: ["kind", "inApp", "email"],
      where: { and: [{ column: "userId", op: "=", value: userId }] },
    });
    return new Map(
      rows.map(row => [
        String(row.kind),
        { inApp: storedSwitch(row.inApp), email: storedSwitch(row.email) },
      ])
    );
  }

  /** Each of these kinds as the person's section shows it, in their order. */
  async list(
    userId: string,
    kinds: readonly NoticeKind<unknown>[],
    /** Whether the site sends email, where the caller has asked already. */
    sendsEmail?: boolean
  ): Promise<NoticeSetting[]> {
    const stored = await this.stored(userId);
    const sending = sendsEmail ?? (await this.sendsEmailFor(kinds));
    return Promise.all(
      kinds.map(kind => settingOf(kind, stored.get(kind.key), sending))
    );
  }

  /**
   * The keys among `kinds` whose items show in this person's Inbox: In the
   * app on, by their choice or the kind's default, or by the rules (a
   * critical kind on a site that sends no email).
   */
  async shownInApp(
    userId: string,
    kinds: readonly NoticeKind<unknown>[]
  ): Promise<NoticeKind<unknown>[]> {
    const stored = await this.stored(userId);
    const shownWhere = (sendsEmail: boolean): NoticeKind<unknown>[] =>
      kinds.filter(
        kind => effective(kind, stored.get(kind.key), sendsEmail).inApp
      );
    // Read first as though every kind's email can go; the site, and each
    // critical kind's own site switch, are asked only where that hides a
    // critical kind, the one case their answer can bring back, so the
    // Inbox's counts and lists rarely wait on them.
    const shown = shownWhere(true);
    const hidesCritical = kinds.some(
      kind => isCriticalKind(kind) && !shown.includes(kind)
    );
    if (!hidesCritical) return shown;
    const sendsEmail = await this.siteSendsEmail();
    const again: NoticeKind<unknown>[] = [];
    for (const kind of kinds) {
      const canGo = await kindEmailCanGoNow(kind, sendsEmail);
      if (effective(kind, stored.get(kind.key), canGo).inApp) again.push(kind);
    }
    return again;
  }

  /** Whether this person's Email is on for a kind. */
  async emailOn(userId: string, kind: NoticeKind<unknown>): Promise<boolean> {
    const stored = await this.stored(userId);
    // Email reads the same whether the site sends email or not: only In
    // the app moves with it, so the site is not asked.
    return effective(kind, stored.get(kind.key), true).email;
  }

  /**
   * Save one kind's change for this person, refusing what the rules forbid:
   * Email on for a kind never emailed, Email off for one always emailed,
   * both off for a critical kind, and In the app off for a critical kind
   * where the site sends no email.
   * A switch set to its default is stored as null and follows it; a row
   * following both defaults is removed rather than stored.
   *
   * Two changes of one row at once can meet inside MySQL: one's upsert and
   * the other's removal of the row take locks on the same unique key, and the
   * database ends one as a deadlock ("try restarting transaction"). The change
   * is then run again from its read, up to `DEADLOCK_ATTEMPTS` times: it reads
   * what the other wrote and is judged against it, and each statement it sends
   * is safe to send again. Any other failure is passed on as thrown.
   *
   * @returns the kind's row as it now stands
   */
  async update(
    userId: string,
    kind: NoticeKind<unknown>,
    change: NoticeSettingChange
  ): Promise<NoticeSetting> {
    return untilNoDeadlock(() => this.updateOnce(userId, kind, change));
  }

  /** One attempt of `update`: read, check, write, then settle the row. */
  private async updateOnce(
    userId: string,
    kind: NoticeKind<unknown>,
    change: NoticeSettingChange
  ): Promise<NoticeSetting> {
    if (!(await this.tablePresent())) {
      throw NextlyError.conflict({
        message:
          "Notification settings can't be saved until the site is migrated.",
        logContext: { reason: "notice-settings-table-missing" },
      });
    }
    const named = namedSwitches(change);
    const stored = (await this.stored(userId)).get(kind.key);
    const sendsEmail = await this.sendsEmailFor([kind]);
    const canGo = await kindEmailCanGoNow(kind, sendsEmail);
    const shown = effective(kind, stored, canGo);
    refuseForbidden(
      kind,
      { ...shown, ...named },
      {
        sendsEmail,
        canGo,
      }
    );
    const { defaults } = channelDefaults(kind);
    const written = writtenOf(named, stored, shown, defaults);
    const row = {
      id: uuidV7(),
      userId,
      kind: kind.key,
      inApp: null,
      email: null,
      ...written,
      updatedAt: new Date(),
    };
    await this.db.upsert(NOTICE_SETTINGS_TABLE, row, {
      conflictColumns: ["userId", "kind"],
      updateColumns: [...Object.keys(written), "updatedAt"],
    });
    await this.settle(userId, kind, defaults);
    // What now stands, read back, since another change may have landed.
    const after = await this.stored(userId);
    return settingOf(kind, after.get(kind.key), sendsEmail);
  }

  /**
   * The row after a write, as the rules hold it whatever else landed: a
   * critical kind back in the app where both now stand off, and a row
   * following both defaults removed.
   */
  private async settle(
    userId: string,
    kind: NoticeKind<unknown>,
    defaults: NoticeChoice
  ): Promise<void> {
    // Each change was checked against the row as it was read, so two quick
    // changes to a critical kind (In the app off, Email off) can each pass
    // and together leave both off. One conditional statement puts In the
    // app back on, the switch the rules keep, judged on the switches as they
    // stand, a null one by its default.
    if (isCriticalKind(kind)) {
      await this.db.updateCount(
        NOTICE_SETTINGS_TABLE,
        { inApp: defaults.inApp ? null : true },
        {
          and: [
            ownRow(userId, kind.key),
            switchOff("inApp", defaults.inApp),
            switchOff("email", defaults.email),
          ],
        }
      );
    }
    // A row now following both defaults is removed, by one conditional
    // statement, so a change to the other switch landing meanwhile is
    // never taken with it.
    await this.db.delete(NOTICE_SETTINGS_TABLE, {
      and: [
        ownRow(userId, kind.key),
        { column: "inApp", op: "IS NULL" },
        { column: "email", op: "IS NULL" },
      ],
    });
  }

  /**
   * Every one of this person's choices removed, so every kind is back at its
   * defaults ("Reset to defaults").
   *
   * @returns how many stored choices were removed
   */
  async reset(userId: string): Promise<number> {
    if (!(await this.tablePresent())) return 0;
    // A reset meeting a change of one of the rows can deadlock as two
    // changes can; its one statement is safe to send again.
    return untilNoDeadlock(() =>
      this.db.delete(NOTICE_SETTINGS_TABLE, {
        and: [{ column: "userId", op: "=", value: userId }],
      })
    );
  }

  private async tablePresent(): Promise<boolean> {
    if (this.tableKnownPresent) return true;
    // Only an answered "no" is absence. A probe that fails is passed on, so
    // the caller fails and retries: read as absent, the kind's defaults
    // would stand in for the person's choices, and the email job would send
    // an email they turned off.
    const present = await this.db.tableExists(NOTICE_SETTINGS_TABLE);
    if (present) this.tableKnownPresent = true;
    return present;
  }
}

/** How many times a change the database ended as a deadlock is run. */
const DEADLOCK_ATTEMPTS = 3;

/**
 * `work` run again while the database ends it as a deadlock, up to
 * {@link DEADLOCK_ATTEMPTS} times; any other failure, or the last, is thrown.
 */
async function untilNoDeadlock<T>(work: () => Promise<T>): Promise<T> {
  for (let attempt = 1; ; attempt++) {
    try {
      return await work();
    } catch (error) {
      if (attempt >= DEADLOCK_ATTEMPTS || !isDeadlock(error)) throw error;
    }
  }
}

/** Whether a statement failed because the database ended it as a deadlock. */
function isDeadlock(error: unknown): boolean {
  return isDatabaseError(error) && error.kind === "deadlock";
}

/** The one stored row of this person for this kind. */
function ownRow(userId: string, kind: string): VersionsWhere {
  return {
    and: [
      { column: "userId", op: "=", value: userId },
      { column: "kind", op: "=", value: kind },
    ],
  };
}

/**
 * Only the switches a change names, as booleans: an absent or undefined one
 * keeps the value it has.
 */
function namedSwitches(change: NoticeSettingChange): Partial<NoticeChoice> {
  const named: Partial<NoticeChoice> = {};
  if (typeof change.inApp === "boolean") named.inApp = change.inApp;
  if (typeof change.email === "boolean") named.email = change.email;
  return named;
}

/**
 * What a change stores. The named switches are written, and the other only
 * where the rules show it otherwise than it stands stored (a critical kind
 * keeping In the app on over a stored off), so the person keeps what they
 * saw rather than a stored value coming back once the rule no longer holds.
 * A switch the rules leave alone is not written, so two quick changes to
 * one kind's two switches both hold, whichever lands last. A switch at the
 * kind's default is stored as null, following the default from then on.
 */
function writtenOf(
  named: Partial<NoticeChoice>,
  stored: StoredChoice | undefined,
  shown: NoticeChoice,
  defaults: NoticeChoice
): Partial<StoredChoice> {
  const written: Partial<StoredChoice> = {};
  for (const key of ["inApp", "email"] as const) {
    const value = named[key] ?? shown[key];
    const standing = stored?.[key] ?? defaults[key];
    if (named[key] === undefined && shown[key] === standing) continue;
    written[key] = value === defaults[key] ? null : value;
  }
  return written;
}

/**
 * Refuse a choice the kind's rules do not allow: `sendsEmail` saying whether
 * the site can send email at all, and `canGo` whether this kind's email can
 * (the site sends email and the kind's own site switch is not off).
 */
function refuseForbidden(
  kind: NoticeKind<unknown>,
  next: NoticeChoice,
  { sendsEmail, canGo }: { sendsEmail: boolean; canGo: boolean }
): void {
  if (kind.channels?.email === "never" && next.email) {
    throw NextlyError.conflict({
      message: "This kind of notification can't be emailed.",
      logContext: { reason: "notice-setting-never-emailed", kind: kind.key },
    });
  }
  if (kind.channels?.email === "always" && !next.email) {
    throw NextlyError.conflict({
      message: "This kind of notification is always emailed.",
      logContext: { reason: "notice-setting-always-emailed", kind: kind.key },
    });
  }
  // Asked before both off: where no email goes, In the app off alone would
  // leave a critical kind reaching nobody, whatever Email says.
  if (isCriticalKind(kind) && !next.inApp && !sendsEmail) {
    throw NextlyError.conflict({
      message:
        "A critical alert always reaches your Inbox while email isn't set up on this site.",
      logContext: {
        reason: "notice-setting-critical-no-email",
        kind: kind.key,
      },
    });
  }
  // The same, where the site sends email but has turned this kind's email
  // off: In the app is the one way it reaches the person.
  if (isCriticalKind(kind) && !next.inApp && !canGo) {
    throw NextlyError.conflict({
      message:
        "A critical alert always reaches your Inbox while its email is turned off for this site.",
      logContext: {
        reason: "notice-setting-critical-site-email-off",
        kind: kind.key,
      },
    });
  }
  if (isCriticalKind(kind) && !next.inApp && !next.email) {
    throw NextlyError.conflict({
      message: "Critical alerts always reach you one way.",
      logContext: {
        reason: "notice-setting-critical-both-off",
        kind: kind.key,
      },
    });
  }
}

/** A stored boolean, whichever way its driver answers it. */
function truthy(value: unknown): boolean {
  return value === true || value === 1 || value === "1" || value === "true";
}

/** A stored switch: null where the person follows the kind's default. */
function storedSwitch(value: unknown): boolean | null {
  return value === null || value === undefined ? null : truthy(value);
}

/**
 * Where a stored switch stands off: stored off, or null with a default that
 * is off.
 */
function switchOff(
  column: keyof NoticeChoice,
  defaultOn: boolean
): VersionsWhere {
  const off: VersionsWhereCondition = { column, op: "=", value: false };
  return defaultOn ? { and: [off] } : { or: [off, { column, op: "IS NULL" }] };
}
