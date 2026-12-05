import type { FolderRegister } from "../plugin-builder";

/**
 * The run pipeline: the request a task sends, the checks around it and the result it writes.
 *
 * Empty until this folder's work lands; the package's entry already calls it,
 * so adding to it never changes the entry.
 */
export const registerPipeline: FolderRegister = () => {};
