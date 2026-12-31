/**
 * What the plugin's server side and its admin pages both name: imported by the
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

/** What the pages are told of the plugin's options. */
export interface McpClientConfig {
  /** The MCP endpoint's path, under which sign-in answers. */
  readonly endpoint: string;
}

/**
 * The Settings group the AI apps page is hosted in: the one core's Access page
 * stands in, and the AI package's pages.
 */
export const AI_GROUP = { id: "ai", label: "AI", after: "people" } as const;

/** Settings › AI › AI apps, the last of its group. */
export const AI_APPS_PAGE = {
  path: "apps",
  label: "AI apps",
  icon: "LayoutGrid",
  // After the AI package's pages (10 to 30) and any that names no order (100).
  order: 1000,
  component: "@nextlyhq/plugin-mcp/admin#AiAppsPage",
} as const;

/** Where the site's AI access level is set, and what is connected is listed. */
export const ACCESS_PAGE = "/admin/settings/ai/access";

/** Where a person makes an API key. */
export const API_KEYS_PAGE = "/admin/settings/api-keys";

/** The one read of the AI apps page, in the plugin's namespace. */
export const AI_APPS_ROUTE = "/ai-apps-page";

/** The line of `nextly.config.ts` that turns signing in on. */
export const SIGN_IN_LINE =
  'auth: { aiAppPassPlugins: ["@nextlyhq/plugin-mcp"] },';

/** What AI apps may do at most on the site now. */
export type AppsMay =
  | "read"
  /** At Full too: an AI app is allowed drafts at most. */
  | "draft"
  /** AI access is off. */
  | "nothing"
  /** Agents are paused. */
  | "paused"
  /** The setting can't be read. */
  | "unread";

/** What the tools the MCP endpoint serves let an AI app do. */
export interface ToolsDo {
  /** Find entries and read them. */
  readonly readContent: boolean;
  /** Look through the media library. */
  readonly listMedia: boolean;
  /** Submit a document for a person to review. */
  readonly submitForReview: boolean;
  /** Create drafts and change them. */
  readonly writeDrafts: boolean;
  readonly uploadMedia: boolean;
}

/** What the AI apps page draws. */
export type AiAppsFacts = {
  /** Whether the person asking manages AI access. */
  readonly manages: boolean;
  /**
   * The MCP endpoint's whole address at the site's configured one
   * (`NEXT_PUBLIC_APP_URL`), and never at the request's. Null where none is
   * configured, or an app can't reach the endpoint there.
   */
  readonly address: string | null;
  readonly may: AppsMay;
  readonly tools: ToolsDo;
} & (
  | {
      /** AI apps can't sign in to the site: they connect with a key. */
      readonly signIn: "off";
    }
  | {
      readonly signIn: "on";
      /** Whether the person's role may connect an app; null where unread. */
      readonly mayConnect: boolean | null;
      /**
       * How many connections stand: everybody's for a person who manages AI
       * access, their own for anyone else. Null where they can't be read.
       */
      readonly connected: number | null;
    }
);
