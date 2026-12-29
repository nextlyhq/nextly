/**
 * Where an AI app finds out how to sign in to this site: the authorization
 * server's metadata, from the MCP plugin. It answers 404 while the plugin
 * serves no sign-in.
 */
import { authorizationServerRoute } from "@nextlyhq/plugin-mcp/next";
import { createDynamicHandlers } from "nextly/runtime";

import nextlyConfig from "../../../../nextly.config";

export const { GET, OPTIONS } = authorizationServerRoute(
  createDynamicHandlers({ config: nextlyConfig })
);
