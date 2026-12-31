import type { FolderRegister } from "../plugin-builder";

/**
 * AI jobs over many entries, with their progress, cancel and resume.
 *
 * Empty until this folder's work lands; the package's entry already calls it,
 * so adding to it never changes the entry.
 */
export const registerBulk: FolderRegister = () => {};
