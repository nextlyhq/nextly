import type {
  PluginAuditApi,
  PluginContext,
  PluginDatabase,
  PluginTransaction,
} from "@nextlyhq/plugin-sdk";

import type { AccountsCore } from "../core/ports";
import type { AccountsSettings } from "../settings";
import type { SessionLimits } from "../storage/sessions";

import type { InvitationData } from "./invitations";
import type { AccountsMail } from "./mail";
import type { PasswordPacer } from "./pacer";

/** What every flow is given: the plugin's database, core's helpers, the site's settings, mail and a clock. */
export interface FlowDeps {
  readonly db: PluginDatabase;
  readonly dialect: PluginContext["dialect"];
  readonly core: AccountsCore;
  readonly settings: AccountsSettings;
  readonly mail: AccountsMail;
  /** What the flows tell other plugins, best-effort, after their work commits. */
  readonly events: AccountsEvents;
  /** Core's record of the plugin's people, told of each account deleted. */
  readonly principals: AccountPrincipals;
  /**
   * Core's audit log, where the site's own code's actions on an account are
   * recorded; absent on a core that lends the plugin none, which refuses
   * those actions rather than take them unrecorded.
   */
  readonly audit?: PluginAuditApi;
  /** Password checks, timed, and waits as long as one takes. */
  readonly pacer: PasswordPacer;
  readonly logger: {
    warn(message: string, context?: Record<string, unknown>): void;
  };
  readonly now: () => Date;
}

/**
 * The events the flows emit, with what each carries. Core requires a
 * plugin's events to begin with its own name.
 */
export interface AccountsEventPayloads {
  /**
   * An account is gone: other plugins remove or anonymise what they hold for
   * it. Durable: subscribe with `ctx.events.onDurable` to be handed it at
   * least once, retried after a handler fails or the server stops. What a
   * handler does must be safe to run twice for the same account: the same
   * event can come again, and an uninstall stopped part-way and run again
   * announces its accounts again under new event ids, so de-duplicating on
   * the event's id alone is not enough. A plain `ctx.events.on` listener
   * hears it once, best-effort.
   */
  "nextlyhq-plugin-accounts.account.deleted": { accountId: string };
  /** Staff, or the site's own code, deactivated an account: it signs in nowhere until reactivated. */
  "nextlyhq-plugin-accounts.account.deactivated": { accountId: string };
  /** Staff, or the site's own code, reactivated a deactivated account. */
  "nextlyhq-plugin-accounts.account.reactivated": { accountId: string };
  /**
   * An invitation was accepted and its account made: the site's own code
   * ties the account to its records by the data it invited with.
   */
  "nextlyhq-plugin-accounts.invitation.accepted": {
    accountId: string;
    data: InvitationData | null;
  };
}

/** The events the plugin declares, one per name it emits. */
export const ACCOUNTS_EVENTS: readonly [
  "nextlyhq-plugin-accounts.account.deleted",
  "nextlyhq-plugin-accounts.account.deactivated",
  "nextlyhq-plugin-accounts.account.reactivated",
  "nextlyhq-plugin-accounts.invitation.accepted",
] = [
  "nextlyhq-plugin-accounts.account.deleted",
  "nextlyhq-plugin-accounts.account.deactivated",
  "nextlyhq-plugin-accounts.account.reactivated",
  "nextlyhq-plugin-accounts.invitation.accepted",
] as const satisfies ReadonlyArray<keyof AccountsEventPayloads>;

/**
 * The events the plugin declares durable: each is recorded with the work
 * that emits it and handed to every `onDurable` subscriber at least once.
 */
export const ACCOUNTS_DURABLE_EVENTS: readonly [
  "nextlyhq-plugin-accounts.account.deleted",
] = [
  "nextlyhq-plugin-accounts.account.deleted",
] as const satisfies ReadonlyArray<(typeof ACCOUNTS_EVENTS)[number]>;

export type AccountsDurableEvent = (typeof ACCOUNTS_DURABLE_EVENTS)[number];

/** Whether `name` is one of the events the plugin declares durable. */
export function isDurableEvent(name: string): name is AccountsDurableEvent {
  return (ACCOUNTS_DURABLE_EVENTS as readonly string[]).includes(name);
}

export interface AccountsEvents {
  /** Tells the process's listeners once the work commits, best-effort. */
  emit<K extends keyof AccountsEventPayloads>(
    name: K,
    payload: AccountsEventPayloads[K]
  ): void;
  /**
   * Records a durable event in `tx`, the transaction doing the work it
   * reports, so it commits or rolls back with that work and then reaches
   * every durable subscriber at least once.
   */
  emitDurable<K extends AccountsDurableEvent>(
    name: K,
    payload: AccountsEventPayloads[K],
    options: { tx: PluginTransaction }
  ): Promise<{ id: string }>;
}

export const MINUTE = 60_000;
export const HOUR: number = 60 * MINUTE;
export const DAY: number = 24 * HOUR;

/** How long a session lasts, from the site's settings. */
export function sessionLimits(
  settings: Pick<AccountsSettings, "session">
): SessionLimits {
  return {
    idleMs: settings.session.idleHours * HOUR,
    absoluteMs: settings.session.absoluteDays * DAY,
    perAccount: settings.session.perAccount,
  };
}

/**
 * Core's record of the plugin's people. An account deleted is reported in
 * the transaction that deletes it, so core erases it from the audit trail
 * with the deletion: both commit, or neither.
 */
export interface AccountPrincipals {
  reportDeleted(accountId: string, tx: PluginTransaction): Promise<void>;
}
