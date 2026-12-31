/**
 * The words of "Who may connect AI apps", kept together so the page and its
 * tests read one copy. The choices' names are core's own
 * (`nextly/ai-contract`). Each is an export of its own, read as
 * `WHO_MAY_CONNECT_WORDS.name`: a name on an object would be shipped with every
 * sentence, and again wherever one is used.
 *
 * @module components/features/ai-access/who-may-connect-words
 */
import { AI_APP_CONNECTORS_LABELS } from "nextly/ai-contract";

import type { WhoMayConnect } from "@admin/services/aiAccessApi";

/** Names as a sentence lists them: "Admin, Author, Editor and Viewer". */
const listed = (names: readonly string[]): string =>
  new Intl.ListFormat("en-GB", { type: "conjunction" }).format(names);

const whoOf = (who: WhoMayConnect): string => AI_APP_CONNECTORS_LABELS[who];

export const label = "Who may connect AI apps";
export const scope =
  "An app works as the person who connects it, and never does more than they can.";

/** What each choice means; the built-in roles by the names the site has. */
export const line = (who: WhoMayConnect, builtIn: readonly string[]): string =>
  ({
    default:
      builtIn.length === 0
        ? "This site has no built-in roles, so only super admins can connect an AI app."
        : `${listed(builtIn)}.`,
    chosen: "Only the roles you tick. You can include your own.",
    "super-admins": "Nobody else can connect an AI app.",
  })[who];

export const keys =
  "Use the arrow keys to move between the choices and Space to choose one.";
export const builtInRoles = "Built-in roles";
export const ownRoles = "Your own roles";
export const customers = "If customers have a role here, leave it unticked.";
export const save = "Save roles";
export const notSavedYet = "Not saved yet.";
export const tickOne = "Tick at least one role, or choose Super admins only.";
export const leftOut = (roles: readonly string[]): string =>
  `Left out: ${listed(roles)}.`;
export const leftOutMeans = (who: WhoMayConnect, count: number): string => {
  const roles = count === 1 ? "this role" : "these roles";
  return who === "chosen"
    ? `People with only ${roles} can’t connect an AI app until you tick their role.`
    : `People with only ${roles} can’t connect an AI app. To let them, pick Chosen roles and tick theirs.`;
};
export const superAdminsAlways = "Super admins always can.";
export const appsStop =
  "Apps that people connected before they were left out stop working, and work again once they may.";
export const unreadable =
  "This setting can’t be read right now, so nobody can connect an AI app. Choose again to set it.";
export const loading = "Loading…";
export const loadFailed = "Who may connect AI apps could not be loaded.";
export const saved = (to: WhoMayConnect): string =>
  `Who may connect AI apps set to ${whoOf(to)}`;
export const savedMore = "Every owner gets an email.";
export const overtaken = (now: WhoMayConnect): string =>
  `Not saved: somebody else set this to ${whoOf(now)} meanwhile. Choose again if you still want to change it.`;
export const overtakenUnread =
  "Not saved: this was changed meanwhile. Choose again if you still want to change it.";
export const unconfirmed = (now: WhoMayConnect): string =>
  `Your change could not be confirmed. This is now ${whoOf(now)}.`;
