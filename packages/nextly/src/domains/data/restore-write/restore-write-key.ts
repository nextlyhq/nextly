/**
 * The key the restore write's seams ask for.
 *
 * The seams are methods on the collection and Single mutation services, and a
 * plugin holds those services' facades, so a method's being left off every
 * facade, route and SDK type is a promise rather than a boundary: the
 * services are plain objects at runtime. Each seam therefore refuses a call
 * that does not hand it this key, and the key is a symbol only this module
 * makes. Nothing exports it from the package, so code outside core cannot
 * reach it, and a restore that skips the import engine's permission and
 * approval checks cannot be made from there.
 *
 * @module domains/data/restore-write/restore-write-key
 */
import { NextlyError } from "../../../errors/nextly-error";

const RESTORE_WRITE_KEY: unique symbol = Symbol("nextly.restore-write");

/** The key's type: the one symbol above, which nothing else is. */
export type RestoreWriteKey = typeof RESTORE_WRITE_KEY;

/** The key, for the restore write to hand its seams. */
export function restoreWriteKey(): RestoreWriteKey {
  return RESTORE_WRITE_KEY;
}

/**
 * Refuse a seam call made without the key: the caller is not the restore
 * write. Asked first, before the seam reads or writes anything.
 */
export function assertRestoreWriteKey(key: unknown): void {
  if (key === RESTORE_WRITE_KEY) return;
  throw NextlyError.forbidden({
    logContext: { reason: "restore-write-without-key" },
  });
}
