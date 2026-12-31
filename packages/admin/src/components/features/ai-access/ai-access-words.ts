/**
 * The words of Settings › AI › Access, kept together so the page and its
 * tests read one copy. The levels' names are core's own (`nextly/ai-contract`).
 * Each is an export of its own, read as `AI_ACCESS_WORDS.name`: a name on an object would be
 * shipped with every sentence, and again wherever one is used.
 *
 * @module components/features/ai-access/ai-access-words
 */
import { AI_ACCESS_LEVEL_LABELS, type AIAccessLevel } from "nextly/ai-contract";

/** What each level lets agents do, as the page says it beside the level. */
export const AI_ACCESS_LEVEL_LINES: Readonly<Record<AIAccessLevel, string>> = {
  off: "No agent or AI app can reach this site. The command line can't reach the live site either.",
  "read-only":
    "Agents can read content, media and settings. They change nothing.",
  drafts:
    "Agents can also create and edit drafts and upload media. Nothing goes live.",
  full: "Agents can do what their person can. Publishing, changes to people, roles and keys, and sending data out or changing security settings wait for that person's approval. Deleting for good is refused on a live site.",
};

const nameOf = (level: AIAccessLevel): string => AI_ACCESS_LEVEL_LABELS[level];

export const title = "AI access";
export const introStart =
  "AI tools that can work on your site. Everything they do is in the";
export const introLog = "Activity log";
export const section = "Access";
export const label = "What agents may do";
export const scope =
  "For coding agents and AI apps. An agent's API key is shut out at Off; at every other level it keeps its own permissions.";
export const told = "Each change is logged and emailed to every owner.";
export const foot =
  "Agents never do more than the person they work for. AI apps get at most Drafts for now.";
export const keys =
  "Use the arrow keys to move between the levels and Space to choose one.";
export const readOnly = "Only people who manage AI access can change this.";
export const loading = "Loading…";
export const loadFailed = "AI access could not be loaded.";
export const retry = "Try again";
export const saved = (to: AIAccessLevel) => `AI access set to ${nameOf(to)}`;
export const savedMore = (from: AIAccessLevel) =>
  `Changed from ${nameOf(from)}. Every owner gets an email.`;
export const notSaved = "Not saved.";
export const overtaken = (now: AIAccessLevel) =>
  `Not saved: somebody else set AI access to ${nameOf(now)} meanwhile. Choose again if you still want to change it.`;
export const unconfirmed = (now: AIAccessLevel) =>
  `Your change could not be confirmed. AI access is now ${nameOf(now)}.`;
export const fullTitle = "Set AI access to Full?";
export const fullBody =
  "Agents can then do what their person can, such as deleting into the trash and changing up to 25 entries at once. Publishing, changes to people, roles and keys, and sending data out or changing security settings still wait for that person's approval. Deleting for good is refused on a live site. Every owner gets an email.";
export const fullConfirm = "Set to Full";
