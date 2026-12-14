import type { FolderRegister } from "../plugin-builder";

/**
 * The package's operations, for the CLI and the agent door.
 *
 * Empty until this folder's work lands; the package's entry already calls it,
 * so adding to it never changes the entry.
 */
export const registerOperations: FolderRegister = () => {};
