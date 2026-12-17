/**
 * A plugin's events: emitting them, and its durable events.
 */

import type { DurableHandler } from "../../domains/plugin-events/subscribers";
import type { EventBus, EventName } from "../../events/event-bus";
import type { PluginTransaction } from "../database/plugin-database";

/** @experimental Where a plugin's event is delivered from. */
export interface PluginEmitOptions {
  /**
   * The handle `ctx.db.transaction` passes its callback: the event is
   * delivered once that transaction commits, and never if it rolls back,
   * from whichever code emits it. A handle whose transaction has ended is
   * refused; emit without `tx` after the transaction returns.
   */
  tx?: PluginTransaction;
}

/**
 * @public A plugin's events: the event bus's methods, with an `emit` that
 * waits for the work that emitted it to commit (see `PluginContext.events`).
 */
export type PluginEvents = Omit<EventBus, "emit"> & {
  emit<P = unknown>(
    name: EventName,
    payload: P,
    options?: PluginEmitOptions
  ): void;
};

/**
 * @experimental A plugin's durable events, beside its bus on `ctx.events`.
 * A type of its own, so `PluginEvents` stays what it was.
 */
export interface PluginDurableEvents {
  /**
   * @experimental Record one of this plugin's durable events (declared
   * `durable: true` in `contributes.events`) with the work that emits it, by
   * the rule `emit` follows: with `{ tx }`, in that plugin transaction; else
   * in the transaction the calling code is in; else in one of its own. Every
   * `onDurable` subscriber registered when it is dispatched then receives it,
   * at least once, retried with backoff, across restarts. Resolves with the
   * event's id, which a subscriber de-duplicates on.
   */
  emitDurable(
    name: EventName,
    payload: Record<string, unknown>,
    options?: PluginEmitOptions
  ): Promise<{ id: string }>;
  /**
   * @experimental Subscribe to a durable event as `subscriber`, a name
   * unique within this plugin: what a waiting delivery is owed to, so it
   * reaches this handler after a restart however subscribers were added or
   * reordered. The handler may run again for one event; de-duplicate on
   * `event.id`.
   */
  onDurable(name: EventName, subscriber: string, handler: DurableHandler): void;
}
