/**
 * What server code runs last in an entry's or a Single's write transaction,
 * on each attempt of it, told the record as it stood under the write's row
 * lock: an accepted suggestion taking itself out, a private file's upload
 * storing its checked copy and recording its row only while the upload is
 * still pending. What it throws undoes the write, and a
 * retried attempt's work rolls back with the attempt. It never runs where the
 * write fails before it, and possibly not where the write finds nothing to
 * write.
 *
 * Handed to the write under a symbol of this module's own, never as a named
 * field: the write's option types are published, and this stays off every one
 * of them, as no caller outside the package may state it. An object spread or
 * rest of the options carries it along, as each layer rebuilding them does.
 *
 * @internal
 * @module shared/lib/on-written
 */
import type { TransactionContext } from "@nextlyhq/adapter-drizzle/types";

/** What a write tells its `OnWritten` of the record it wrote. */
export interface Written {
  /**
   * The record as it stood when the write had taken its row's lock, before
   * it wrote: what the transaction commits over. Absent where the write did
   * not read it.
   */
  before?: Readonly<Record<string, unknown>>;
}

/** What a write runs last in its transaction. */
export type OnWritten = (
  tx: TransactionContext,
  written: Written
) => Promise<void>;

/** The key a write's options carry their `OnWritten` under. */
const ON_WRITTEN: unique symbol = Symbol("nextly.onWritten");

/** Options that may carry an `OnWritten`. */
type Carrying = { [ON_WRITTEN]?: OnWritten };

/** `options` carrying `onWritten`, as a copy; as they are without one. */
export function withOnWritten<O extends object>(
  options: O,
  onWritten: OnWritten | undefined
): O {
  if (onWritten === undefined) return options;
  const carrying: O & Carrying = { ...options, [ON_WRITTEN]: onWritten };
  return carrying;
}

/** The `OnWritten` `options` carry, where they carry one. */
export function onWrittenOf(options: object): OnWritten | undefined {
  return (options as Carrying)[ON_WRITTEN];
}
