/**
 * Every word of Settings › AI › AI apps but the apps' own steps
 * (`connect/app-steps.ts`). No app is named here: names stand only in the
 * dialog that says how to connect each.
 *
 * @module admin/status/words
 */
import type { AppsMay } from "../contract";

export const TITLE = "AI apps";
export const FROM = "MCP plugin";
export const INTRO = "AI apps that connect to your live site.";

export const CONNECT = "Connect";
export const CONNECT_AN_APP = "Connect an AI app";
export const ABOUT_CONNECTING =
  "Give the app this site’s address, then follow its steps.";

/** Beside the button and in its dialog, while no app could get in. */
export const WAITS: Readonly<Partial<Record<AppsMay, string>>> = {
  nothing: "Connecting will wait until an owner turns AI access on.",
  paused: "Connecting will wait until an owner lets agents go on.",
};
export const ROLE_MAY_NOT =
  "Your role can’t connect AI apps. Ask someone who manages AI access.";

export const NO_ADDRESS =
  "No app can reach this site yet: the MCP endpoint doesn’t answer at an https address of its own. A developer sets NEXT_PUBLIC_APP_URL to the site’s address and, where the plugin names allowedHosts, adds the site’s host there.";

/** Said where the admin is open on another address than the one apps use. */
export const otherAddress = (address: string): string =>
  `You’re on another address of this site. Apps must use the main one: ${address}`;

export const DIALOG_INTRO =
  "Copy this site’s address into the app, then follow its steps.";
export const ADDRESS = "This site’s address for AI apps";
export const APPS = "Apps";
export const WITH_A_KEY = "This app connects with an API key.";
export const OPEN_API_KEYS = "Open API Keys";
/** Said to a screen reader with a link that does. */
export const NEW_TAB = "(opens in a new tab)";

export const SIGN_IN_OFF = "Signing in is off";
export const ABOUT_SIGN_IN_OFF =
  "AI apps can’t sign in to this site. Until that is on, an app connects with an API key.";
export const TURN_ON = "To turn it on, a developer:";
export const TURN_ON_STEPS: {
  readonly address: string;
  readonly files: string;
  readonly filesLink: string;
  readonly line: string;
  readonly migrate: string;
} = {
  address:
    "Sets `NEXT_PUBLIC_APP_URL` to the site’s https address, where it isn’t set.",
  files: "Adds",
  filesLink: "the two route files",
  line: "Adds this line to `nextly.config.ts`, or its list to the `auth` there:",
  migrate:
    "Runs `nextly migrate`, then deploys. In production the site doesn’t start before that.",
};
export const FILES_DOCS =
  "https://nextlyhq.com/docs/plugins/mcp#the-two-route-files-experimental";
export const ASK_SOMEONE = "Someone who manages AI access can see how.";

export const APP_SETTINGS = "AI app settings";
export const MAY_DO = "What AI apps may do";
export const FOLLOWS = "Follows the site’s AI access level, set in";
export const ACCESS = "Access";

/** What AI apps may do now. */
export const MAY: Readonly<Record<AppsMay, string>> = {
  read: "Read only.",
  draft: "Read and write drafts.",
  nothing: "Nothing. AI access is Off.",
  paused: "Nothing while agents are paused.",
  unread: "The site’s AI access can’t be read right now.",
};
/** In place of a level, for apps that all bring a key. */
export const AS_THE_KEY = "What the app’s key allows.";
export const ABOUT_THE_KEY =
  "An agent’s key keeps its own permissions, and is refused while AI access is Off or agents are paused.";

export const CONNECTED_APPS = "Connected AI apps";
export const COUNT_UNREAD = "Connected AI apps can’t be counted right now.";
export const NONE_SIGNED_IN = "No AI app is connected by signing in.";
export const LISTED =
  "They are listed in Access with everything else that can reach the site, where you can revoke them.";
export const KEYS_LISTED =
  "Keys made for agents are listed in Access with everything else that can reach the site.";
export const SEE_THEM = "See them in Access";

/** How many are connected: the whole site's, or the reader's own. */
export function connected(count: number, manages: boolean): string {
  if (manages) {
    if (count === 0) return "No AI app is connected yet.";
    return count === 1
      ? "1 AI app is connected."
      : `${String(count)} AI apps are connected.`;
  }
  if (count === 0) return "You haven’t connected an AI app yet.";
  return count === 1
    ? "You have 1 AI app connected."
    : `You have ${String(count)} AI apps connected.`;
}

export const ADD_BY_HAND = "Add an app by hand";
export const ABOUT_BY_HAND =
  "For an app that asks you for a client ID. This site makes one to paste into it.";
export const BY_HAND_INTRO =
  "The app’s own steps give the address it returns to after signing in.";
export const NAME = "Name";
export const ABOUT_NAME = "People see it when they allow the app.";
export const RETURN_ADDRESSES = "Return addresses";
export const ABOUT_RETURN_ADDRESSES =
  "One on each line, 10 at most: https, or http on the person’s own computer.";
export const ADD = "Add app";
export const ADDING = "Adding…";
export const CANCEL = "Cancel";
export const NOT_ADDED = "The app couldn’t be added. Try again.";
export const isAdded = (name: string): string => `${name} is added`;
export const PASTE_CLIENT_ID =
  "Paste this client ID into the app. There is no secret: leave that field empty.";
export const CLIENT_ID = "Client ID";
export const DONE = "Done";

export const COPY = "Copy";
export const COPIED = "Copied";
export const NOT_COPIED = "Couldn’t copy. Select it and copy it yourself.";

export const LOADING = "Loading…";
export const UNREADABLE = "This page couldn’t be loaded.";
export const NO_RIGHTS =
  "You need a role on this site to see how AI apps connect.";
export const TRY_AGAIN = "Try again";
