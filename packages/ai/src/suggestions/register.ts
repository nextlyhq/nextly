import type { FolderRegister } from "../plugin-builder";

/**
 * AI suggestions waiting for a person to accept or dismiss them.
 *
 * Empty until this folder's work lands; the package's entry already calls it,
 * so adding to it never changes the entry.
 */
export const registerSuggestions: FolderRegister = () => {};
