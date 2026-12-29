/**
 * The words of Settings › AI › Access, kept together so the page and its
 * tests read one copy. The levels' names are core's own (`nextly/ai-contract`).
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

export const AI_ACCESS_WORDS = {
  title: "AI access",
  introStart:
    "AI tools that can work on your site. Everything they do is in the",
  introLog: "Activity log",
  section: "Access",
  label: "What agents may do",
  scope:
    "For coding agents and AI apps. An agent's API key is shut out at Off; at every other level it keeps its own permissions.",
  told: "Each change is logged and emailed to every owner.",
  foot: "Agents never do more than the person they work for. AI apps get at most Drafts for now.",
  keys: "Use the arrow keys to move between the levels and Space to choose one.",
  readOnly: "Only people who manage AI access can change this.",
  loading: "Loading…",
  loadFailed: "AI access could not be loaded.",
  retry: "Try again",
  saved: (to: AIAccessLevel) => `AI access set to ${nameOf(to)}`,
  savedMore: (from: AIAccessLevel) =>
    `Changed from ${nameOf(from)}. Every owner gets an email.`,
  notSaved: "Not saved.",
  overtaken: (now: AIAccessLevel) =>
    `Not saved: somebody else set AI access to ${nameOf(now)} meanwhile. Choose again if you still want to change it.`,
  unconfirmed: (now: AIAccessLevel) =>
    `Your change could not be confirmed. AI access is now ${nameOf(now)}.`,
  fullTitle: "Set AI access to Full?",
  fullBody:
    "Agents can then do what their person can, such as deleting into the trash and changing up to 25 entries at once. Publishing, changes to people, roles and keys, and sending data out or changing security settings still wait for that person's approval. Deleting for good is refused on a live site. Every owner gets an email.",
  fullConfirm: "Set to Full",
  cancel: "Cancel",
} as const;
