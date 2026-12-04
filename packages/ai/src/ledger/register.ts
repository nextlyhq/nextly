import type { FolderRegister } from "../plugin-builder";

/**
 * The usage ledger: one row per run, and the monthly totals it rolls into.
 *
 * Empty until this folder's work lands; the package's entry already calls it,
 * so adding to it never changes the entry.
 */
export const registerLedger: FolderRegister = () => {};
