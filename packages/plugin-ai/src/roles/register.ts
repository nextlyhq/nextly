import type { FolderRegister } from "../plugin-builder";

/**
 * Model roles as the owner sets them in the AI settings, beside those in the config.
 *
 * Empty until this folder's work lands; the package's entry already calls it,
 * so adding to it never changes the entry.
 */
export const registerRoles: FolderRegister = () => {};
