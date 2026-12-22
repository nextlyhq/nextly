/**
 * Building one plugin's `ctx.notices`: recording and fixing its own Inbox
 * items, of the kinds it declared in `contributes.notices` and nothing else.
 *
 * The plugin says what happened and to whom; core decides who receives it.
 * A For-you item goes only to the people the plugin names who hold the
 * kind's audience permission and whom its `visible` lets see it. An alert
 * goes to everyone who holds that permission, and the plugin names nobody.
 * Either way the person whose act it reports is left out, and each item
 * follows every Inbox rule core's do, through the same notices service. A
 * new item's email is queued with it (`plugin-notice-email`), to go an hour
 * later if it is still unread.
 *
 * A call that fails rejects, and is logged with the plugin and the kind.
 * Nothing else is undone: outside the plugin's transaction each person's
 * item is written in a transaction of its own, so the plugin's own write
 * stands; inside it, the items stand or fall with the plugin's writes.
 *
 * Loads nothing of the notices service until a call needs it: the service
 * through the container, its module through `import()`. Every test that
 * loads a plugin's context loads this file, and the notices service reaches
 * the service registry.
 *
 * @module plugins/plugin-notices
 */
import type { TransactionContext } from "@nextlyhq/adapter-drizzle/types";

import { runDetachedFromRequest } from "../auth/caller-scope";
import { missingSchemaObject } from "../database/missing-column";
import { getService } from "../di/service-access";
import {
  noticeKindPlugin,
  registeredNoticeKind,
  type NoticeKind,
  type PluginActivityNoticeKind,
  type PluginOperationalNoticeKind,
} from "../domains/notices/notice-kinds";
import type { NoticesService } from "../domains/notices/notices-service";
import { NextlyError } from "../errors/nextly-error";
import { getNextlyLogger } from "../observability/logger";

import type { PluginTransaction } from "./database/plugin-database";
import { pluginTransactionInFlow } from "./database/plugin-transaction-in-flow";
import { linkedTransaction } from "./database/plugin-transaction-link";

/**
 * @experimental What every record of a plugin's Inbox item says: what it is
 * about, which occurrence, the kind's snapshot of it, and whose act it
 * reports.
 */
export interface PluginNoticeRecordFields<TData> {
  /** What it is about, of the kind's subject type. */
  subjectId: string;
  /**
   * Which occurrence: the same value again is the same item, so a repeat
   * writes nothing, or replaces the item when its snapshot changed.
   */
  occurrence: string;
  /** The kind's snapshot of the subject, checked against its schema. */
  data: TData;
  /**
   * The person whose act this reports, if a person's: they are never told
   * of their own act. Absent or `null` for the plugin's own work.
   */
  actor?: string | null;
}

/**
 * @experimental A For-you item for the people the plugin names. Only those
 * who hold the kind's audience permission, and whom its `visible` lets see
 * it, receive it.
 */
export interface PluginActivityNoticeInput<TData>
  extends PluginNoticeRecordFields<TData> {
  /** The people it is for, by user id. */
  to: readonly string[];
  /** Only an alert says what its repeat does. */
  onRepeat?: never;
  /**
   * Never in the plugin's transaction: whom it reaches is read first, and
   * each person's item is written on its own, so record it once the
   * plugin's transaction is over.
   */
  tx?: never;
}

/**
 * @experimental An alert: it goes to everyone who holds the kind's audience
 * permission, so the plugin names nobody. Never in the plugin's transaction:
 * the people who hold the permission are read first, and each is written on
 * their own.
 */
export interface PluginAlertNoticeInput<TData>
  extends PluginNoticeRecordFields<TData> {
  to?: never;
  tx?: never;
  /**
   * @experimental What a repeat does to the alert a person already has.
   * `"replace"`, the default, rewrites it when its snapshot changed (back on
   * top, unread) and leaves it alone when it is the same. `"reopen"` does the
   * same and also opens again an alert already fixed when the same report
   * comes back unchanged: for a standing condition, which can be over and
   * then back under the same occurrence, recorded again on every check.
   */
  onRepeat?: "replace" | "reopen";
}

/** @experimental What a plugin's record call did. */
export interface PluginNoticeRecordResult {
  /** How many people were given a new item, or a changed one. */
  recorded: number;
}

/**
 * @experimental Recording and fixing this plugin's own Inbox items, of the
 * kinds it declares in `contributes.notices`. A kind it didn't declare is
 * refused. Each call that fails rejects, and is logged with the plugin and
 * the kind; nothing else is undone, so the plugin's own write stands. A
 * record is never made in the plugin's transaction; a fix may be, with `tx`.
 */
export interface PluginNoticesApi {
  /** Record a For-you item for the people it names. */
  record<TData>(
    kind: PluginActivityNoticeKind<TData>,
    input: PluginActivityNoticeInput<TData>
  ): Promise<PluginNoticeRecordResult>;
  /** Record an alert for everyone who holds its audience. */
  record<TData>(
    kind: PluginOperationalNoticeKind<TData>,
    input: PluginAlertNoticeInput<TData>
  ): Promise<PluginNoticeRecordResult>;
  /**
   * Mark an alert fixed for everyone who has it: every open alert of the kind
   * about `subjectId`, or only those of `occurrence`.
   *
   * @returns how many alerts this call fixed
   */
  resolve<TData>(
    kind: PluginOperationalNoticeKind<TData>,
    input: { subjectId: string; occurrence?: string; tx?: PluginTransaction }
  ): Promise<number>;
}

/**
 * The `notices` a plugin's server context carries: present only for a plugin
 * that declares Inbox kinds, as `ctx.audit` is only for one that declares
 * audit kinds.
 */
export function pluginNoticesOf(
  plugin: { contributes?: { notices?: readonly unknown[] } } | undefined,
  /** The plugin's boot-time name, which its kinds were published under. */
  owner: string
): { notices?: PluginNoticesApi } {
  return plugin?.contributes?.notices?.length
    ? { notices: createPluginNotices(owner) }
    : {};
}

/** The `ctx.notices` of the plugin booted as `plugin`. */
function createPluginNotices(plugin: string): PluginNoticesApi {
  function record<TData>(
    kind: PluginActivityNoticeKind<TData>,
    input: PluginActivityNoticeInput<TData>
  ): Promise<PluginNoticeRecordResult>;
  function record<TData>(
    kind: PluginOperationalNoticeKind<TData>,
    input: PluginAlertNoticeInput<TData>
  ): Promise<PluginNoticeRecordResult>;
  function record(
    kind: unknown,
    input: RecordInput
  ): Promise<PluginNoticeRecordResult> {
    return logged(plugin, "record", kind, () =>
      recordOwn(ownKind(plugin, kind), input)
    );
  }

  return {
    record,
    resolve: (kind, input) =>
      logged(plugin, "resolve", kind, () =>
        resolveOwn(ownKind(plugin, kind), input)
      ),
  };
}

/** Run one of `plugin`'s calls, logging its failure with the plugin and kind. */
async function logged<R>(
  plugin: string,
  operation: "record" | "resolve",
  kind: unknown,
  work: () => Promise<R>
): Promise<R> {
  try {
    return await work();
  } catch (error) {
    getNextlyLogger().warn({
      kind: "plugin-notice-failed",
      message: `Plugin "${plugin}" could not ${operation} an Inbox item; its own work is not undone`,
      plugin,
      operation,
      noticeKind: keyOf(kind),
      error: error instanceof Error ? error.message : String(error),
      // A NextlyError's public message is generic for some codes; what
      // failed is in its log context.
      ...(NextlyError.is(error)
        ? {
            reason: error.logContext?.reason,
            detail: error.logContext?.detail ?? error.logMessage,
          }
        : {}),
    });
    throw error;
  }
}

/**
 * The registered kind behind `kind`, refused unless `plugin` declared it.
 * The registered one is used from here on, so what is written is judged by
 * the declaration the start checked.
 */
function ownKind(plugin: string, kind: unknown): NoticeKind<unknown> {
  const key = keyOf(kind);
  const registered = key === undefined ? undefined : registeredNoticeKind(key);
  if (
    key === undefined ||
    registered === undefined ||
    noticeKindPlugin(key) !== plugin
  ) {
    throw NextlyError.invalidInput({
      message: `The Inbox kind "${String(key)}" isn't one plugin "${plugin}" declares in contributes.notices.`,
      logContext: { plugin, noticeKind: key },
    });
  }
  return registered;
}

/** Fix an alert of a kind already found to be the plugin's own. */
async function resolveOwn(
  kind: NoticeKind<unknown>,
  input: { subjectId: string; occurrence?: string; tx?: PluginTransaction }
): Promise<number> {
  if (kind.intent !== "operational") {
    throw NextlyError.invalidInput({
      message: `The Inbox kind "${kind.key}" isn't an alert, so nothing of it is fixed.`,
      logContext: { noticeKind: kind.key },
    });
  }
  const link =
    input.tx === undefined
      ? outsidePluginTransaction(kind, "resolve")
      : writableLink(input.tx, "notices.resolve");
  const service = getService("noticesService");
  if (!(await readyOn(service, link))) return 0;
  const target = {
    kind,
    subjectId: input.subjectId,
    ...(input.occurrence === undefined ? {} : { occurrence: input.occurrence }),
  };
  if (link === undefined) return service.resolve(target);
  return link.run(tx => service.resolve(target, tx));
}

/** Either record input, as a call from plain JavaScript may pass it. */
type RecordInput = PluginNoticeRecordFields<unknown> & {
  to?: readonly string[];
  tx?: PluginTransaction;
  onRepeat?: unknown;
};

/** Record an item of a kind already found to be the plugin's own. */
async function recordOwn(
  kind: NoticeKind<unknown>,
  input: RecordInput
): Promise<PluginNoticeRecordResult> {
  const { checkedNoticeData, kindVisibleTo } = await import(
    "../domains/notices/notices-service"
  );
  const fields = {
    kind,
    subjectId: input.subjectId,
    occurrence: input.occurrence,
    data: input.data,
    actor: input.actor ?? null,
    // An alert's own choice of what a repeat does; core's default otherwise.
    ...repeatOf(kind, input),
  };
  // Refused before anyone is chosen, and before the table is asked about, so
  // a bad call fails the same on a site that hasn't run `nextly migrate` yet.
  checkedNoticeData({ ...fields, userId: "" });
  assertAddressing(kind, input);
  outsidePluginTransaction(kind, "record");
  const service = getService("noticesService");
  // Without the table (before `nextly migrate`), nothing is written.
  if (!(await service.ready())) return { recorded: 0 };
  // Every read before the first write: who holds the audience, and whom the
  // kind's `visible` lets see it.
  const people = await recipientsOf(kind, input, kindVisibleTo);
  const { enqueuePluginNoticeEmail } = await import(
    "../domains/notices/plugin-notice-email"
  );
  const writeFor =
    (userId: string) =>
    async (tx: TransactionContext): Promise<boolean> => {
      const result = await service.record({ ...fields, userId }, tx);
      // Queued once, for the item's first report. A changed repeat brings it
      // back unread without a second email: the email is about the item, and
      // sent under the item's id at most once.
      if (result.created && result.id !== null) {
        await enqueuePluginNoticeEmail(tx, kind, result.id, new Date());
      }
      return result.created || result.replaced === true;
    };
  let recorded = 0;
  const adapter = getService("adapter");
  for (const userId of people) {
    if (await adapter.transaction(writeFor(userId))) recorded += 1;
  }
  return { recorded };
}

/**
 * Who an item reaches: for an alert, everyone who holds its audience now; for
 * a For-you item, the people named who hold it and whom the kind's `visible`
 * lets see it, never the actor. Read on the pool, before any transaction:
 * the same question the list asks of each person.
 *
 * Each named person is judged as themselves, detached from the request the
 * record is made in: a kind's `visible` may ask the access rules about them,
 * and inside an API-key request a check naming no scope would take the key's
 * grants and roles for theirs, so a narrow key would hide the item from
 * everyone and a broad one would show it to someone the rules refuse. Only
 * this read-only question about someone other than the caller is detached;
 * the record itself is still made in the request.
 */
async function recipientsOf(
  kind: NoticeKind<unknown>,
  input: RecordInput,
  visibleTo: (
    kind: NoticeKind<unknown>,
    userId: string,
    recording: { subjectId: string; data: unknown }
  ) => Promise<boolean>
): Promise<string[]> {
  if (kind.intent === "operational") return holdersOf(kind);
  const people: string[] = [];
  for (const userId of new Set(input.to ?? [])) {
    if (userId === (input.actor ?? null)) continue;
    // Handed the item being recorded, so a kind can judge its subject.
    const recording = { subjectId: input.subjectId, data: input.data };
    if (
      await runDetachedFromRequest(() => visibleTo(kind, userId, recording))
    ) {
      people.push(userId);
    }
  }
  return people;
}

/** Whether `value` is one an alert may give `onRepeat`. */
function isAlertRepeat(value: unknown): value is "replace" | "reopen" {
  return value === "replace" || value === "reopen";
}

/**
 * What a record asks of a repeat: nothing, or an alert's `"replace"` or
 * `"reopen"`. Refused for a For-you item, which has no fixed state to open
 * again, and for any other value, so a call from plain JavaScript cannot ask
 * a repeat to be kept, which is core's alone.
 */
function repeatOf(
  kind: NoticeKind<unknown>,
  input: RecordInput
): { onRepeat?: "replace" | "reopen" } {
  const repeat = input.onRepeat;
  if (repeat === undefined) return {};
  if (kind.intent !== "operational" || !isAlertRepeat(repeat)) {
    throw NextlyError.invalidInput({
      message: `The Inbox kind "${kind.key}" takes "onRepeat" only as an alert, and only "replace" or "reopen".`,
      logContext: { noticeKind: kind.key },
    });
  }
  return { onRepeat: repeat };
}

/**
 * Refuse a record addressed the other intent's way: an alert names nobody and
 * takes no transaction, and a For-you item names its people.
 */
function assertAddressing(kind: NoticeKind<unknown>, input: RecordInput): void {
  // A record is never written in the plugin's transaction: whom it reaches is
  // read on the pool, which on a pool of one connection would wait for the
  // connection the plugin's transaction holds.
  if (input.tx !== undefined) {
    throw NextlyError.invalidInput({
      message: `The Inbox kind "${kind.key}" is recorded on its own, not in the plugin's transaction, so a record takes no "tx": record it once the transaction is over.`,
      logContext: { noticeKind: kind.key },
    });
  }
  if (kind.intent === "operational") {
    if (input.to !== undefined) {
      throw NextlyError.invalidInput({
        message: `The Inbox kind "${kind.key}" is an alert: it reaches everyone who holds its audience, so it takes no "to".`,
        logContext: { noticeKind: kind.key },
      });
    }
    return;
  }
  if (!Array.isArray(input.to)) {
    throw NextlyError.invalidInput({
      message: `The Inbox kind "${kind.key}" is for named people: pass them as "to".`,
      logContext: { noticeKind: kind.key },
    });
  }
}

/**
 * Refuse a call made inside any transaction the calling code runs in, unless
 * it passes that transaction's handle, which a record never does. That is a
 * plugin's own `ctx.db.transaction`, a handler bound to a transaction (an
 * in-transaction hook, a queued email's change), and core's own transaction
 * a plugin's hook runs in: the flow marker every binding of a plugin's
 * database sets, and the adapter's own frame for the rest. Its write would
 * otherwise go in a transaction of its own that joins the open one, landing
 * an item and its email inside work that may roll back; and a record reads
 * whom it reaches on the pool, which on a pool of one connection waits for
 * the connection the open transaction holds. A record is made once the
 * transaction is over; a fix inside one passes its `tx`.
 */
function outsidePluginTransaction(
  kind: NoticeKind<unknown>,
  operation: "record" | "resolve"
): undefined {
  if (!insideATransaction()) return undefined;
  throw NextlyError.invalidInput({
    message:
      operation === "record"
        ? `The Inbox kind "${kind.key}" was recorded inside a transaction: record it once the transaction is over, as a record reads whom it reaches first.`
        : `The Inbox kind "${kind.key}" was fixed inside a transaction without its "tx": pass the handle the ctx.db.transaction callback or in-transaction handler received, or fix it once the transaction is over.`,
    logContext: { noticeKind: kind.key, operation },
  });
}

/** Whether the calling code runs inside a transaction it can see. */
function insideATransaction(): boolean {
  return (
    pluginTransactionInFlow() !== undefined ||
    getService("adapter").inTransaction()
  );
}

/**
 * Whether the notices table can be written, asked where the write will go:
 * through the plugin's transaction when it gave one, contained in a savepoint
 * so a missing table fails only the probe, not the plugin's transaction; on
 * the pool otherwise. Never on another connection while the plugin's
 * transaction is open.
 */
async function readyOn(
  service: NoticesService,
  link: ReturnType<typeof writableLink> | undefined
): Promise<boolean> {
  if (link === undefined) return service.ready();
  // Only the probe's own failure reads as "not ready": a refusal from the
  // link itself, such as a transaction already over, is the caller's to see.
  return link
    .runContained(async tx => {
      try {
        return await service.readyWithin(tx);
      } catch (error) {
        // Only the table or a column `nextly migrate` adds being missing
        // means "not ready"; a timeout or a refused read is the failure it
        // is, and nothing is cached for either.
        if (missingSchemaObject(error) !== undefined) throw new TableNotReady();
        throw error;
      }
    })
    .catch((error: unknown) => {
      if (error instanceof TableNotReady) return false;
      throw error;
    });
}

/** The notices table couldn't be read through the plugin's transaction. */
class TableNotReady extends Error {}

/**
 * The plugin transaction behind `tx`, refused when it is a read-only snapshot
 * (`{ isolation: "snapshot" }`): the plugin's own writes through it are
 * refused, so a notice is too, on SQLite as on the dialects whose database
 * refuses it. Asked before anything is written.
 */
function writableLink(tx: PluginTransaction, operation: string) {
  const link = linkedTransaction(tx, operation);
  if (link.readOnly) {
    throw NextlyError.invalidInput({
      message:
        'A ctx.db.transaction opened with { isolation: "snapshot" } is read-only: record or fix an Inbox item in a transaction of your own.',
      logContext: { operation, reason: "write-in-snapshot-transaction" },
    });
  }
  return link;
}

/** Everyone who holds an alert's audience now. */
async function holdersOf(kind: NoticeKind<unknown>): Promise<string[]> {
  if (kind.audience === undefined) return [];
  const { audienceHolders } = await import(
    "../domains/notices/notice-audience"
  );
  return audienceHolders(getService("adapter"), kind.audience);
}

/** A kind's key as a call passed it, or `undefined`. */
function keyOf(kind: unknown): string | undefined {
  if (typeof kind !== "object" || kind === null) return undefined;
  const key: unknown = (kind as { key?: unknown }).key;
  return typeof key === "string" ? key : undefined;
}
