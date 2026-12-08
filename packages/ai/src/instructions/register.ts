import type { FolderRegister } from "../plugin-builder";

/**
 * The owner's instructions: brand voice, protected terms, per-collection and per-field notes.
 *
 * Empty until this folder's work lands; the package's entry already calls it,
 * so adding to it never changes the entry.
 */
export const registerInstructions: FolderRegister = () => {};
