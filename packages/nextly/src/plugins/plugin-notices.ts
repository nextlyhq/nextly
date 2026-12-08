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

import { getService } from "../di/service-access";
import {
  noticeKindPlugin,
  registeredNoticeKind,
  type NoticeKind,
  type PluginActivityNoticeKind,
  type PluginOperationalNoticeKind,
} from "../domains/notices/notice-kinds";
import { NextlyError } from "../errors/nextly-error";
import { getNextlyLogger } from "../observability/logger";

import type { PluginTransaction } from "./database/plugin-database";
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
  /**
   * The handle a `ctx.db.transaction` callback received, so the items stand
   * or fall with the plugin's own write. Without it, each is written on its
   * own, and a failure leaves the plugin's write standing.
   */
  tx?: PluginTransaction;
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
 * the kind; nothing else is undone, so the plugin's own write stands unless
 * it passed its transaction.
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

/** The `ctx.notices` of the plugin booted as `plugin`. */
export function createPluginNotices(plugin: string): PluginNoticesApi {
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
  const service = getService("noticesService");
  if (!(await service.ready())) return 0;
  const target = {
    kind,
    subjectId: input.subjectId,
    ...(input.occurrence === undefined ? {} : { occurrence: input.occurrence }),
  };
  if (input.tx === undefined) return service.resolve(target);
  return linkedTransaction(input.tx, "notices.resolve").run(tx =>
    service.resolve(target, tx)
  );
}

/** Either record input, as a call from plain JavaScript may pass it. */
type RecordInput = PluginNoticeRecordFields<unknown> & {
  to?: readonly string[];
  tx?: PluginTransaction;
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
  };
  // Refused before anyone is chosen, so a bad call fails whoever it names.
  checkedNoticeData({ ...fields, userId: "" });
  const service = getService("noticesService");
  // Without the table (before `nextly migrate`), nothing is written.
  if (!(await service.ready())) return { recorded: 0 };
  const people = await recipientsOf(kind, input, kindVisibleTo);
  const { enqueuePluginNoticeEmail } = await import(
    "../domains/notices/plugin-notice-email"
  );
  const writeFor =
    (userId: string) =>
    async (tx: TransactionContext): Promise<boolean> => {
      const result = await service.record({ ...fields, userId }, tx);
      if (result.created && result.id !== null) {
        await enqueuePluginNoticeEmail(tx, kind, result.id, new Date());
      }
      return result.created || result.replaced === true;
    };
  let recorded = 0;
  if (input.tx !== undefined) {
    const link = linkedTransaction(input.tx, "notices.record");
    for (const userId of people) {
      if (await link.run(writeFor(userId))) recorded += 1;
    }
    return { recorded };
  }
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
 */
async function recipientsOf(
  kind: NoticeKind<unknown>,
  input: RecordInput,
  visibleTo: (kind: NoticeKind<unknown>, userId: string) => Promise<boolean>
): Promise<string[]> {
  if (kind.intent === "operational") {
    if (input.to !== undefined || input.tx !== undefined) {
      throw NextlyError.invalidInput({
        message: `The Inbox kind "${kind.key}" is an alert: it reaches everyone who holds its audience, so it takes neither "to" nor "tx".`,
        logContext: { noticeKind: kind.key },
      });
    }
    return holdersOf(kind);
  }
  if (!Array.isArray(input.to)) {
    throw NextlyError.invalidInput({
      message: `The Inbox kind "${kind.key}" is for named people: pass them as "to".`,
      logContext: { noticeKind: kind.key },
    });
  }
  const people: string[] = [];
  for (const userId of new Set(input.to)) {
    if (userId === (input.actor ?? null)) continue;
    if (await visibleTo(kind, userId)) people.push(userId);
  }
  return people;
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
