/**
 * What the plugin's server side and its admin page both name: imported by the
 * browser, so it imports nothing.
 *
 * @module admin/contract
 */

/** The plugin's package name, as its page names it to reach its routes. */
export const MCP_PLUGIN = "@nextlyhq/plugin-mcp";

/** The page on which a person allows an AI app, as the plugin declares it. */
export const CONSENT_PAGE = {
  path: "connect",
  component: "@nextlyhq/plugin-mcp/admin#ConsentPage",
} as const;

/**
 * Where that page is: core's address for a page of this plugin's that nobody
 * may frame.
 */
export const CONSENT_PAGE_ADDRESS = "/admin/alone/nextlyhq-plugin-mcp/connect";

/** What the page is told of the plugin's options. */
export interface McpClientConfig {
  /** The MCP endpoint's path, under which sign-in answers. */
  readonly endpoint: string;
}
