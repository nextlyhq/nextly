/**
 * The `nextly agents setup` codes' cases: each calls the builder the command raises the code with,
 * for a project installed with pnpm at nextly 0.0.2-alpha.95.
 *
 * @module cli/__tests__/error-cases/agents
 */
import {
  agentsConfigOutsideProject,
  agentsFileNotWritten,
  agentsInstallFailed,
  agentsNotAProject,
  agentsSetupNeedsApproval,
  agentsToolUnknown,
} from "../../errors/areas/agents";

import type { ErrorCases } from "./types";

const INSTALL = "pnpm add -D --save-exact @nextlyhq/plugin-mcp@0.0.2-alpha.95";

export const AGENTS_CASES = {
  AGENTS_SETUP_NEEDS_APPROVAL: () =>
    agentsSetupNeedsApproval("terminal", "nextly agents setup --yes"),
  AGENTS_TOOL_UNKNOWN: () =>
    agentsToolUnknown(["windsurf"], ["claude-code", "cursor", "codex"]),
  AGENTS_NOT_A_PROJECT: () => agentsNotAProject("/home/sara/notes"),
  AGENTS_CONFIG_OUTSIDE_PROJECT: () =>
    agentsConfigOutsideProject("../shared/nextly.config.ts", "flag"),
  AGENTS_INSTALL_FAILED: () => agentsInstallFailed(INSTALL, 1),
  AGENTS_FILE_NOT_WRITTEN: () =>
    agentsFileNotWritten(".claude/settings.json", [".mcp.json"]),
} satisfies ErrorCases;
