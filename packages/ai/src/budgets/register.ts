import type { FolderRegister } from "../plugin-builder";

/**
 * Spending limits for the site, a person and a task, checked before a run.
 *
 * Empty until this folder's work lands; the package's entry already calls it,
 * so adding to it never changes the entry.
 */
export const registerBudgets: FolderRegister = () => {};
