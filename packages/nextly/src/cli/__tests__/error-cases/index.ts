/**
 * Every code's case, one per code: the type check fails when a code has none.
 *
 * @module cli/__tests__/error-cases
 */
import type { CliErrorCode } from "../../errors";

import { AGENTS_CASES } from "./agents";
import { AI_CASES } from "./ai";
import { COMMAND_CASES } from "./commands";
import { CONFIG_CASES } from "./config";
import { CONTENT_CASES } from "./content";
import { DATABASE_CASES } from "./database";
import { GENERAL_CASES } from "./general";
import { LOCAL_OWNER_CASES } from "./local-owner";
import { MCP_CASES } from "./mcp";
import { MIGRATE_CREATE_CASES } from "./migrate-create";
import { MIGRATION_CASES } from "./migrations";
import { OPERATION_CASES } from "./operations";
import { PLUGIN_CONFIG_CASES } from "./plugin-config";
import { PLUGIN_CASES } from "./plugins";
import { SCHEMA_CASES } from "./schema";
import { SIGN_IN_CASES } from "./sign-in";
import { SITE_CASES } from "./sites";
import { SYNC_CASES } from "./sync";
import { UPGRADE_CASES } from "./upgrade";
import type { ErrorCase } from "./types";

export const ERROR_CASES = {
  ...CONFIG_CASES,
  ...DATABASE_CASES,
  ...MIGRATION_CASES,
  ...MIGRATE_CREATE_CASES,
  ...SCHEMA_CASES,
  ...SYNC_CASES,
  ...PLUGIN_CASES,
  ...PLUGIN_CONFIG_CASES,
  ...UPGRADE_CASES,
  ...COMMAND_CASES,
  ...LOCAL_OWNER_CASES,
  ...OPERATION_CASES,
  ...SIGN_IN_CASES,
  ...SITE_CASES,
  ...AI_CASES,
  ...MCP_CASES,
  ...AGENTS_CASES,
  ...CONTENT_CASES,
  ...GENERAL_CASES,
} satisfies Record<CliErrorCode, ErrorCase>;

export { PROJECT } from "./types";
