import type { FolderRegister } from "../plugin-builder";

/**
 * Provider keys stored encrypted, shown only by their last four characters.
 *
 * Empty until this folder's work lands; the package's entry already calls it,
 * so adding to it never changes the entry.
 */
export const registerKeys: FolderRegister = () => {};
