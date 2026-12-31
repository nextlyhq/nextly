/**
 * Telling plugins that a Single was created, deleted or renamed, or saved for
 * the first time.
 *
 * One function for every place one of these happens, so each tells
 * plugins the same way: every handler registered for the change's kind runs
 * inside the change's transaction, where a handler that throws rolls the
 * change back, and the event waits for the outermost commit, never emitted for
 * a change that was rolled back.
 */
import type { DrizzleAdapter } from "@nextlyhq/adapter-drizzle";
import type { TransactionContext } from "@nextlyhq/adapter-drizzle/types";

import { safeEmit } from "../../../events/domain-events";
import {
  SingleEvents,
  type SingleCreatedPayload,
  type SingleDeletedPayload,
  type SingleFirstSavedPayload,
  type SingleRenamedPayload,
} from "../../../events/event-names";
import { getActiveHookRegistry } from "../../../hooks/hook-registry";
import type { SingleChange } from "../../../hooks/types";
import {
  afterCommit,
  type AfterCommitAdapter,
} from "../../../shared/lib/run-adapter-transaction";
import { REGISTRY_TABLES } from "../../versions/history-locks";

/**
 * Tell plugins of one change, from inside the transaction that makes it.
 *
 * `adapter` must be the one whose transaction `tx` is: it holds the event
 * until that transaction's outermost commit. `onCall` is called before each
 * handler runs, so a caller that retries a busy transaction can tell that
 * plugin code has run and must not be run again.
 */
export async function tellSingleChange(
  change: SingleChange,
  tx: TransactionContext,
  adapter: AfterCommitAdapter,
  onCall: () => void = () => undefined
): Promise<void> {
  for (const { handler } of getActiveHookRegistry().singleChangeEntries()) {
    if (handler.kind !== change.kind) continue;
    onCall();
    await handler.inTransaction(change, tx);
  }
  const [name, payload] = eventOf(change);
  await afterCommit(adapter, () => safeEmit(name, payload));
}

/** The event a change is announced by, and its payload. */
function eventOf(
  change: SingleChange
): [
  string,
  (
    | SingleCreatedPayload
    | SingleDeletedPayload
    | SingleFirstSavedPayload
    | SingleRenamedPayload
  ),
] {
  switch (change.kind) {
    case "created":
      return [SingleEvents.Created, { slug: change.slug }];
    case "deleted":
      return [SingleEvents.Deleted, { slug: change.slug }];
    case "firstSaved":
      return [SingleEvents.FirstSaved, { slug: change.slug, id: change.id }];
    case "renamed":
      return [
        SingleEvents.Renamed,
        { slug: { ...change.slug }, label: { ...change.label } },
      ];
  }
}

/** The Singles registered, each slug with the label its row holds. */
export type RegisteredSingles = ReadonlyMap<string, string>;

/**
 * The Singles registered, read on `tx`'s own connection, or `undefined` while
 * the registry table does not exist (a migration that makes it has not run
 * yet). Asked first, so the read never fails inside `tx`, which on PostgreSQL
 * would abort the transaction.
 */
export async function registeredSingles(
  adapter: Pick<DrizzleAdapter, "tableExistsThrough">,
  tx: TransactionContext
): Promise<RegisteredSingles | undefined> {
  const table = REGISTRY_TABLES.single;
  if (table === undefined || !(await adapter.tableExistsThrough(tx, table))) {
    return undefined;
  }
  const rows = await tx.select<{ slug: string; label: string }>(table, {
    columns: ["slug", "label"],
  });
  return new Map(rows.map(row => [row.slug, row.label]));
}

/**
 * Tell plugins what a unit of SQL did to the registered Singles, by event
 * alone, once the unit's transaction commits: `single.created` for a slug in
 * `after` and not in `before`, `single.renamed` for one whose label differs. A
 * row written again with the label it had is no change. A migration file's own
 * statements run no plugin code inside them, so no hook runs here: the events
 * are held by `adapter` until the outermost commit, dropped if the unit rolls
 * back, and a listener that fails is the event bus's to report, never the
 * migration's.
 */
export async function announceSinglesChangedBy(
  adapter: AfterCommitAdapter,
  before: RegisteredSingles,
  after: RegisteredSingles
): Promise<void> {
  const changes = [...after].flatMap(([slug, label]): SingleChange[] => {
    const from = before.get(slug);
    if (from === undefined) return [{ kind: "created", slug }];
    if (from === label) return [];
    return [
      {
        kind: "renamed",
        slug: { from: slug, to: slug },
        label: { from, to: label },
      },
    ];
  });
  if (changes.length === 0) return;
  await afterCommit(adapter, () => {
    for (const change of changes) safeEmit(...eventOf(change));
  });
}
