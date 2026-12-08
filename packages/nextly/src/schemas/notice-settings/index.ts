/**
 * The notice settings table, per dialect.
 *
 * @module schemas/notice-settings
 */
import type { SupportedDialect } from "@nextlyhq/adapter-drizzle/types";

import { loadedDialect } from "../../database/dialect-tables";

export { NOTICE_SETTINGS_TABLE } from "./table-name";

export function noticeSettingsTables(dialect: SupportedDialect) {
  // The loaded dialect's own tables, so only that dialect's files are
  // imported; `createAdapter` loads them.
  const { nextlyNoticeSettings } = loadedDialect(dialect).tables;
  return { nextlyNoticeSettings };
}
