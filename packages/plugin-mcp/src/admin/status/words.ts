/**
 * Every word of Settings › AI › AI apps but the apps' own steps
 * (`connect/app-steps.ts`). No app is named here: names stand only in the
 * dialog that says how to connect each.
 *
 * @module admin/status/words
 */
import type { AiAppsFacts, AppsMay } from "../contract";
import { levelWords } from "../level-words";

export const TITLE = "AI apps";
export const FROM = "MCP plugin";
export const INTRO = "AI apps that connect to your live site.";

export const CONNECT = "Connect";
export const CONNECT_AN_APP = "Connect an AI app";
export const ABOUT_CONNECTING =
  "Give the app this site’s address, then follow its steps.";

/** Beside the button and in its dialog, while no app could get in. */
export const WAITS: Readonly<Partial<Record<AppsMay, string>>> = {
  nothing:
    "Connecting will wait until someone who manages AI access turns it on.",
  paused:
    "Connecting will wait until someone who manages AI access lets agents go on.",
};
export const ROLE_MAY_NOT =
  "Your role can’t connect AI apps by signing in. Ask someone who manages AI access.";

export const NO_ADDRESS =
  "There is no address to give an app yet. A developer sets `NEXT_PUBLIC_APP_URL` to this site’s address: https, or http on their own computer. Where the plugin names `allowedHosts`, the address’s host has to be among them.";

/**
 * Said in a dialog where the admin is open on another address (`here`) than the
 * one apps use, each as its URL: a preview can keep keys and apps of its own.
 */
export function otherAddress(main: URL, here: URL): string {
  const open = `You’re on another address of this site. Apps use \`${main.origin}\`, so open the admin there to make a key or add an app.`;
  return main.hostname === here.hostname
    ? open
    : `${open} For an app with a key to use this one, a developer names both hosts in the plugin’s \`allowedHosts\`: \`${main.hostname}\` and \`${here.hostname}\`.`;
}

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
  readonly level: string;
} = {
  address:
    "Sets `NEXT_PUBLIC_APP_URL` to the site’s address, where it isn’t set: https, or http on their own computer.",
  files: "Adds",
  filesLink: "the two route files",
  line: "Adds this line to `nextly.config.ts`, or its list to the `auth` there:",
  migrate:
    "Runs `nextly migrate`, then deploys. In production the site doesn’t start before that.",
  level: "Has someone who manages AI access choose Read only or Drafts in",
};
export const FILES_DOCS =
  "https://nextlyhq.com/docs/plugins/mcp#the-two-route-files-experimental";
export const ASK_SOMEONE = "Someone who manages AI access can see how.";

export const APP_SETTINGS = "AI app settings";
export const MAY_DO = "What AI apps may do";
export const FOLLOWS = "Follows the site’s AI access level, set in";
export const ACCESS = "Access";

/** What AI apps may do now, where it is no level. */
const NO_LEVEL = {
  nothing: "Nothing. AI access is Off.",
  paused: "Nothing while agents are paused.",
  unread: "The site’s AI access can’t be read right now.",
} as const;
/** What AI apps may do now, a level by what the endpoint's tools do at it. */
export const mayDo = ({
  may,
  tools,
}: Pick<AiAppsFacts, "may" | "tools">): string =>
  may === "read" || may === "draft"
    ? `${levelWords(may, tools).name}.`
    : NO_LEVEL[may];
/** In place of a level, where every app brings a key and the level leaves it be. */
export const AS_THE_KEY = "What the app’s key allows.";
/**
 * What the level is for an app that brings a key. Off shuts an agent's key out
 * everywhere. At Read only it is the endpoint alone that takes no change from
 * one, and above that nothing holds any key back but its own permissions.
 */
export const WITH_A_KEY_AT: Readonly<
  Record<Exclude<AppsMay, "unread">, string>
> = {
  read: "At the address apps connect to, a key marked as an agent’s can change nothing. Elsewhere on this site, such as in its REST API, that key keeps its own permissions. A key that isn’t marked keeps them everywhere.",
  draft:
    "This is for apps that sign in. An app with a key can do what its key allows.",
  nothing:
    "A key marked as an agent’s is refused everywhere on this site. A key that isn’t marked keeps its own permissions.",
  paused:
    "A key marked as an agent’s is refused everywhere on this site. A key that isn’t marked keeps its own permissions.",
};
/** Under {@link AS_THE_KEY}. */
export const ABOUT_THE_KEY =
  "At this level every key keeps its own permissions.";

export const CONNECTED_APPS = "Connected AI apps";
export const COUNT_UNREAD = "Connected AI apps can’t be counted right now.";
export const NONE_SIGNED_IN = "No AI app is connected by signing in.";
export const LISTED = "They are listed in Access, where you can revoke them.";
export const KEYS_LISTED =
  "Keys marked as an agent’s are listed in Access, where you can revoke them.";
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
export const ABOUT_NAME =
  "Up to 80 characters. People see it when they allow the app.";
export const RETURN_ADDRESSES = "Return addresses";
export const ABOUT_RETURN_ADDRESSES =
  "One on each line, 10 at most, each up to 255 characters: https, or http on the person’s own computer.";
/** Which of several addresses a refusal is about. */
export const atLine = (line: number, message: string): string =>
  `Line ${String(line)}: ${message}`;
export const ADD = "Add app";
export const ADDING = "Adding…";
export const CANCEL = "Cancel";
export const NOT_ADDED = "The app couldn’t be added. Try again.";
/** The app may be there: adding it again finds it. */
export const ADD_UNANSWERED =
  "The site’s answer didn’t arrive, so the app may have been added. Choose Add app again: the same name and addresses never make a second app.";
export const isAdded = (name: string): string => `${name} is added`;
export const PASTE_CLIENT_ID =
  "Paste this client ID into the app. There is no secret: leave that field empty.";
export const CLIENT_ID = "Client ID";
export const DONE = "Done";

export const ADDED_BY_HAND = "Apps added by hand";
export const RETURNS_TO = "Returns to";
export const REMOVE = "Remove";
export const REMOVING = "Removing…";
export const KEEP = "Keep it";
export const askToRemove = (name: string): string => `Remove ${name}?`;
export const WHAT_REMOVING_DOES =
  "Everyone’s connections to it end at once, and its client ID never works again.";
export const isRemoved = (name: string): string => `${name} is removed.`;
export const NOT_REMOVED = "The app couldn’t be removed. Try again.";
/** The app may be gone: removing it again changes nothing more. */
export const REMOVE_UNANSWERED =
  "The site’s answer didn’t arrive, so the app may be removed already. Choose Remove again to be sure.";
export const LIST_UNREAD = "The apps added by hand couldn’t be loaded.";
export const onlyNewest = (most: number): string =>
  `The ${String(most)} newest are listed. Remove some to see older ones.`;

export const COPY = "Copy";
export const COPIED = "Copied";
export const NOT_COPIED = "Couldn’t copy. Select it and copy it yourself.";

export const LOADING = "Loading…";
export const UNREADABLE = "This page couldn’t be loaded.";
export const UNANSWERED =
  "The site’s answer didn’t arrive. Check your connection, then try again.";
export const NO_RIGHTS =
  "You need a role on this site to see how AI apps connect.";
export const TRY_AGAIN = "Try again";
export const TRYING_AGAIN = "Trying again…";
