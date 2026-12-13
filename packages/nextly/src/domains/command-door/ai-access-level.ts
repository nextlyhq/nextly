/**
 * The site's AI access setting, as values: its four levels, the record that
 * stores it, and how a stored record and the AI lock read together.
 *
 * One setting per site, with four levels: Off, Read only, Drafts and Full.
 * It is one `nextly_meta` record, `ai-access.level`, which nothing writes
 * until a person changes it in the admin, so a new site and a site upgraded
 * from a release without it both read Off. A record this release cannot
 * parse reads Off too: an unreadable setting never opens anything.
 *
 * The AI lock (`NEXTLY_AI=off`, or the config's `ai: "off"`) holds the level
 * at Off whatever is stored. The stored value is kept, never overwritten,
 * so a site started again without the lock reads what it held before.
 *
 * Pure: nothing here reads the database or the environment, so the rules can
 * be asked with any inputs.
 *
 * @module domains/command-door/ai-access-level
 * @experimental
 */

import { z } from "zod";

import { AI_LOCK_OFF, AI_LOCK_VARIABLE } from "../ai/ai-contract";

/**
 * The four levels, lowest first: each one allows what the one below it
 * allows, and more.
 *
 * @experimental
 */
export const AI_ACCESS_LEVELS = ["off", "read-only", "drafts", "full"] as const;

/** @experimental One of the four levels. */
export type AIAccessLevel = (typeof AI_ACCESS_LEVELS)[number];

/** Each level as a person reads it, on screens and in the owners' email. */
export const AI_ACCESS_LEVEL_LABELS: Readonly<Record<AIAccessLevel, string>> =
  Object.freeze({
    off: "Off",
    "read-only": "Read only",
    drafts: "Drafts",
    full: "Full",
  });

/**
 * The start of every `nextly_meta` key the setting keeps, which belongs to
 * this site alone: an export, an import or a site-to-site copy of content
 * never carries it (`domains/meta/site-own-keys`), so a staging site's Full
 * can never reach production in a copy.
 */
export const AI_ACCESS_META_PREFIX = "ai-access.";

/** The one key the level is stored under. */
export const AI_ACCESS_META_KEY = `${AI_ACCESS_META_PREFIX}level`;

/**
 * The stored record, parsed at the database boundary. `changeId` is the
 * change that wrote it, random per attempt, so a request can tell its own
 * write from another's that stored the same level in the same instant.
 * `changedBy` is who changed it last; `via` how (only Settings writes it).
 */
const StoredAIAccessSchema = z.object({
  changeId: z.string(),
  level: z.enum(AI_ACCESS_LEVELS),
  changedAt: z.string(),
  changedBy: z.object({ type: z.string(), id: z.string() }).nullable(),
  via: z.literal("settings"),
});

/** @experimental The stored record. */
export type StoredAIAccess = z.infer<typeof StoredAIAccessSchema>;

/**
 * The switch that holds the level at Off, as a person sets it: the
 * environment's variable, or the config's setting.
 *
 * @experimental
 */
export type AIAccessLock =
  | `${typeof AI_LOCK_VARIABLE}=${typeof AI_LOCK_OFF}`
  | `ai: "${typeof AI_LOCK_OFF}"`;

/**
 * The switch a lock source is, as a person sets it, or null for no lock.
 *
 * @experimental
 */
export function aiAccessLockOf(
  source: "environment" | "configuration" | null
): AIAccessLock | null {
  if (source === "environment") return `${AI_LOCK_VARIABLE}=${AI_LOCK_OFF}`;
  if (source === "configuration") return `ai: "${AI_LOCK_OFF}"`;
  return null;
}

/**
 * The stored record in a meta entry, or null for no entry or a value this
 * release cannot parse, which reads as Off.
 */
export function storedAIAccessOf(
  entry: { present: true; value: unknown } | { present: false }
): StoredAIAccess | null {
  if (!entry.present) return null;
  const parsed = StoredAIAccessSchema.safeParse(entry.value);
  return parsed.success ? parsed.data : null;
}

/**
 * How the setting reads: the level in force, the level stored, the switch
 * holding it at Off, and when it last changed. Never who: the change's
 * activity row names them, to whoever may read settings.
 *
 * @experimental
 */
export interface AIAccessState {
  /** The level in force: Off under the lock, whatever is stored. */
  level: AIAccessLevel;
  /** The level stored, Off when none is: what the site reads once unlocked. */
  storedLevel: AIAccessLevel;
  /** The switch holding the level at Off, or null when nothing does. */
  lockedBy: AIAccessLock | null;
  /** When it last changed, or null when it never has. */
  changedAt: string | null;
}

/**
 * How a stored record (or its absence) reads under `lockedBy`: Off with no
 * record, and Off in force under a lock, the stored level kept beside it.
 *
 * @experimental
 */
export function aiAccessStateOf(
  stored: StoredAIAccess | null,
  lockedBy: AIAccessLock | null
): AIAccessState {
  const storedLevel = stored?.level ?? "off";
  return {
    level: lockedBy === null ? storedLevel : "off",
    storedLevel,
    lockedBy,
    changedAt: stored?.changedAt ?? null,
  };
}
