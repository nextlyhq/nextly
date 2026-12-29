/**
 * What protects the MCP endpoint: the protected resource's metadata, at the
 * endpoint's own path after this one, from the MCP plugin. It answers 404 for
 * any other path, and while the plugin serves no sign-in.
 */
import { protectedResourceRoute } from "@nextlyhq/plugin-mcp/next";
import { createDynamicHandlers } from "nextly/runtime";

import nextlyConfig from "../../../../../nextly.config";

export const { GET, OPTIONS } = protectedResourceRoute(
  createDynamicHandlers({ config: nextlyConfig })
);
