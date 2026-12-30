/**
 * Telling plugins that a Single was created, deleted or renamed.
 *
 * One function for every place a Single's registration changes, so each tells
 * plugins the same way: every handler registered for the change's kind runs
 * inside the change's transaction, where a handler that throws rolls the
 * change back, and the event waits for the outermost commit, never emitted for
 * a change that was rolled back.
 */
import type { TransactionContext } from "@nextlyhq/adapter-drizzle/types";

import { safeEmit } from "../../../events/domain-events";
import {
  SingleEvents,
  type SingleCreatedPayload,
  type SingleDeletedPayload,
  type SingleRenamedPayload,
} from "../../../events/event-names";
import { getActiveHookRegistry } from "../../../hooks/hook-registry";
import type { SingleChange } from "../../../hooks/types";
import {
  afterCommit,
  type AfterCommitAdapter,
} from "../../../shared/lib/run-adapter-transaction";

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
  SingleCreatedPayload | SingleDeletedPayload | SingleRenamedPayload,
] {
  switch (change.kind) {
    case "created":
      return [SingleEvents.Created, { slug: change.slug }];
    case "deleted":
      return [SingleEvents.Deleted, { slug: change.slug }];
    case "renamed":
      return [
        SingleEvents.Renamed,
        { slug: { ...change.slug }, label: { ...change.label } },
      ];
  }
}
