/**
 * Whether the site blocks the app that is signing in. Asked when the consent
 * page opens, again once an allowed app's pass is made, and before a code or
 * token is used. A block that can't be read counts as one that may be there:
 * nobody connects the app and no token is given for now, and nothing ends.
 *
 * @module oauth/sign-in/blocked
 */
import type { PluginContext } from "@nextlyhq/plugin-sdk";

import { blockOf, type BlockedApp } from "../../blocks/blocked-apps";

import { signInError } from "./errors";

type Asking = Pick<PluginContext, "db" | "logger">;

/** The app's block, null for none, or `unknown` where it can't be read. */
export async function blockState(
  ctx: Asking,
  clientId: string
): Promise<BlockedApp | null | "unknown"> {
  try {
    return await blockOf(ctx.db, clientId);
  } catch (error) {
    ctx.logger.error("Whether an AI app is blocked can't be read", {
      reason: "mcp-sign-in-block-unread",
      error: error instanceof Error ? error.message : String(error),
    });
    return "unknown";
  }
}

/**
 * Go on only for an app the site doesn't block.
 *
 * @throws `MCP_SIGN_IN_APP_BLOCKED`, naming the app as its block does, or
 *   `MCP_SIGN_IN_TRY_AGAIN` where the block can't be read
 */
export async function refuseBlocked(
  ctx: Asking,
  clientId: string
): Promise<void> {
  const block = await blockState(ctx, clientId);
  if (block === null) return;
  if (block === "unknown") {
    throw signInError("MCP_SIGN_IN_TRY_AGAIN", "block-unread");
  }
  throw signInError("MCP_SIGN_IN_APP_BLOCKED", "client-blocked", {
    name: block.name,
  });
}
