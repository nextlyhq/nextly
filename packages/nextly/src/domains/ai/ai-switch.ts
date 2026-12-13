/**
 * The lock that turns AI off: `NEXTLY_AI=off` where the site is deployed, or
 * `ai: "off"` in its Nextly config. The environment's `off` wins: no config
 * value lifts it.
 *
 * Read once, when a boot records its plugins, and kept for that boot: the
 * lock is set where the site is deployed or in its config, so nothing a request does, and
 * nothing in the admin, can lift it while the site runs. Core holds the one
 * answer; the AI package and anything else that must stay off with AI read
 * it here rather than reading the environment again. It removes nothing: the
 * provider and its settings stay as they were, and core simply stops asking.
 *
 * @module domains/ai/ai-switch
 */
import { resolutionError } from "../../plugins/resolution-error";

import { AI_CAPABILITY, AI_LOCK_OFF, AI_LOCK_VARIABLE } from "./ai-contract";

/** Where the lock may be set. */
export interface AILockSources {
  /** The site's environment. */
  environment: Readonly<Record<string, string | undefined>>;
  /**
   * Whether the site's configuration sets the lock, where it can. The
   * environment wins: a configuration cannot lift a lock the environment
   * sets.
   */
  configuration?: boolean;
}

/**
 * Which source locks AI off, or null when neither does: the variable set to
 * `off` (trimmed, any case) first, then the configuration's setting. Any other
 * value of the variable leaves AI as the configuration says.
 */
function aiLockSource({
  environment,
  configuration,
}: AILockSources): "environment" | "configuration" | null {
  const value = environment[AI_LOCK_VARIABLE]?.trim().toLowerCase();
  if (value === AI_LOCK_OFF) return "environment";
  return configuration === true ? "configuration" : null;
}

/**
 * The lock's sources as they stand now, copied: the variable's value and the
 * configuration's setting. A start takes it once, before any plugin's `setup`
 * runs, and every refusal after reads this copy, so a `setup` that changes
 * the environment cannot lift the lock for a plugin it adds.
 */
export function aiLockSnapshot(
  config: { ai?: unknown },
  environment: Readonly<Record<string, string | undefined>> = process.env
): AILockSources {
  return {
    environment: { [AI_LOCK_VARIABLE]: environment[AI_LOCK_VARIABLE] },
    configuration: config.ai === AI_LOCK_OFF,
  };
}

/** Whether these sources lock AI off, read from {@link aiLockSource}. */
export function aiLockedOff(sources: AILockSources): boolean {
  return aiLockSource(sources) !== null;
}

/** A plugin as the lock reads it: its name and what it provides. */
export interface LockedPlugin {
  name: string;
  provides?: readonly string[];
}

/**
 * Stops a start that configures an AI-providing plugin while AI is locked
 * off, naming the plugin and the switch that set the lock.
 *
 * Called where a plugin list is resolved, before any plugin's `setup` or
 * `init` runs, and again over the list the `setup` transformers return, so a
 * refused plugin registers no task, permission or route and makes no request.
 * A plugin turned off (`enabled: false`) is refused too: its `setup` still
 * runs at a start, which keeps the schema the same either way, so leaving it
 * alone would run an AI plugin's code while AI is off. A plugin providing
 * nothing AI is unaffected.
 */
export function refuseAIPluginsUnderLock(
  plugins: readonly LockedPlugin[],
  sources: AILockSources
): void {
  const source = aiLockSource(sources);
  if (source === null) return;
  const providing = plugins
    .filter(plugin => (plugin.provides ?? []).includes(AI_CAPABILITY))
    .map(plugin => plugin.name);
  if (providing.length === 0) return;
  const by =
    source === "environment"
      ? `${AI_LOCK_VARIABLE}=${AI_LOCK_OFF}`
      : `ai: "${AI_LOCK_OFF}" in the Nextly config`;
  const named = providing.map(name => `"${name}"`).join(" and ");
  throw resolutionError(
    "ai-plugin-while-ai-off",
    `AI is turned off for this site by ${by}, and ${named} ${
      providing.length === 1 ? "provides" : "provide"
    } AI, so the site does not start. Remove ${
      providing.length === 1 ? "it" : "them"
    } from the config's plugins, or turn AI back on where ${by} is set.`,
    { plugins: providing, switch: by }
  );
}

const globalForAILock = globalThis as unknown as {
  __nextly_aiLockedOff?: boolean;
};

/**
 * Decide the lock for this boot and keep the answer. On globalThis, like the
 * other boot records, so it survives the module re-evaluation Next.js does.
 */
export function recordAILock(sources: AILockSources): void {
  globalForAILock.__nextly_aiLockedOff = aiLockedOff(sources);
}

/** Forget the boot's answer, for a process whose boot has been undone. */
export function forgetAILock(): void {
  globalForAILock.__nextly_aiLockedOff = undefined;
}

/**
 * Core's one answer to "is AI locked off on this site?": this boot's, or,
 * before any boot has decided, what the environment says now, so a check
 * made that early never takes a locked site for an open one.
 */
export function aiTurnedOff(): boolean {
  return (
    globalForAILock.__nextly_aiLockedOff ??
    aiLockedOff({ environment: process.env })
  );
}

/**
 * Whether a boot has recorded the lock ({@link recordAILock}): until one has,
 * {@link aiTurnedOff} knows only the environment, and the config's
 * `ai: "off"` is not read yet.
 */
export function aiLockRecorded(): boolean {
  return globalForAILock.__nextly_aiLockedOff !== undefined;
}

/**
 * Which switch holds AI off on this site, for a refusal or a screen that must
 * name it: `environment` for `NEXTLY_AI=off`, `configuration` for the
 * config's `ai: "off"`, or null while AI is not locked off.
 *
 * Derived from {@link aiTurnedOff}, so it never names a switch where that
 * answer is open: the environment's `off` is named first, as it wins; a lock
 * the environment does not hold now is the configuration's, the only other
 * source a boot records.
 */
export function aiLockedBy(): "environment" | "configuration" | null {
  if (!aiTurnedOff()) return null;
  return aiLockSource({ environment: process.env }) ?? "configuration";
}
