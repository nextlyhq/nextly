import type { FolderRegister } from "../plugin-builder";

/**
 * Provider keys saved in the AI settings, which this version doesn't have:
 * every key is read from the server's environment.
 *
 * Empty until saved keys arrive; the package's entry already calls it, so
 * adding to it never changes the entry.
 */
export const registerKeys: FolderRegister = () => {};
