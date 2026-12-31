import type { FolderRegister } from "../plugin-builder";

import { versionOriginsArchiveTable } from "./archive";
import { versionRoutes } from "./routes";

/** The record of what AI made an entry's versions with: its route, and its place in a backup. */
export const registerVersions: FolderRegister = builder => {
  builder.contribute({
    routes: versionRoutes(),
    archive: { tables: { version_origins: versionOriginsArchiveTable } },
  });
};
