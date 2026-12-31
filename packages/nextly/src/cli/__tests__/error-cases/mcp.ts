/**
 * The `nextly mcp` codes' cases: each calls the builder the command raises
 * the code with, for a project installed with pnpm at nextly 0.0.2-alpha.95.
 *
 * @module cli/__tests__/error-cases/mcp
 */
import {
  mcpAITurnedOff,
  mcpInstallFailed,
  mcpLiveDatabase,
  mcpPackageMissing,
  mcpPackageVersion,
} from "../../errors/areas/mcp";

import type { ErrorCases } from "./types";

const INSTALL = "pnpm add -D --save-exact @nextlyhq/plugin-mcp@0.0.2-alpha.95";

export const MCP_CASES = {
  MCP_AI_TURNED_OFF: () => mcpAITurnedOff("environment"),
  MCP_PACKAGE_MISSING: () => mcpPackageMissing(INSTALL),
  MCP_PACKAGE_VERSION: () => mcpPackageVersion("0.0.2-alpha.94", INSTALL),
  MCP_INSTALL_FAILED: () => mcpInstallFailed(INSTALL, 1),
  MCP_LIVE_DATABASE: () =>
    mcpLiveDatabase("db.example.com:5432/shop · PostgreSQL"),
} satisfies ErrorCases;
