import type { FolderRegister } from "../plugin-builder";

/**
 * Answers kept for a task's repeated input, so a repeat costs nothing.
 *
 * Empty until this folder's work lands; the package's entry already calls it,
 * so adding to it never changes the entry.
 */
export const registerCache: FolderRegister = () => {};
