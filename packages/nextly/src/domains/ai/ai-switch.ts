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
 * A site whose config lists a plugin providing AI still starts, with that
 * plugin quiet (`aiPluginsForStart`).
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
 * runs, and every check after reads this copy, so a `setup` that changes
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

/** A plugin as the lock reads it: its name, what it provides, its switch and its `setup`. */
export interface LockedPlugin {
  name: string;
  provides?: readonly string[];
  enabled?: boolean;
  setup?: unknown;
}

/** Whether `plugin` lists the AI capability in `provides`. */
function providesAI(plugin: LockedPlugin): boolean {
  return (plugin.provides ?? []).includes(AI_CAPABILITY);
}

/** The setting that turned AI off, as a site owner writes it. */
function lockSetting(source: "environment" | "configuration"): string {
  return source === "environment"
    ? `${AI_LOCK_VARIABLE}=${AI_LOCK_OFF}`
    : `ai: "${AI_LOCK_OFF}" in the Nextly config`;
}

/** Each name quoted, joined with "and". */
function quoted(names: readonly string[]): string {
  return names.map(name => `"${name}"`).join(" and ");
}

/**
 * Refuses a plugin that provides AI and has a `setup` function, whether AI is
 * on or off. While AI is off such a plugin stays quiet and none of its code
 * runs, `setup` included, so anything it adds to the schema has to be
 * declared in `contributes`, where core reads it without running it: a
 * schema that came from `setup` would vanish the moment AI is turned off.
 */
function refuseAIPluginsWithSetup(plugins: readonly LockedPlugin[]): void {
  const named = plugins
    .filter(plugin => providesAI(plugin) && plugin.setup !== undefined)
    .map(plugin => plugin.name);
  if (named.length === 0) return;
  const [who, provide, have] =
    named.length === 1
      ? ["Plugin", "provides", "has"]
      : ["Plugins", "provide", "have"];
  throw resolutionError(
    "ai-plugin-with-setup",
    `${who} ${quoted(named)} ${provide} AI and ${have} a \`setup\` function, which a plugin providing AI may not have: it declares what it adds to the site in \`contributes\`.`,
    { plugins: named }
  );
}

/**
 * The plugin list a start goes on with. A plugin providing AI with a `setup`
 * function is refused whatever the lock says (`refuseAIPluginsWithSetup`).
 * While AI is turned off, every other plugin providing AI comes back as a
 * copy turned off (`enabled: false`): core runs none of its code, so it
 * registers no page, route, task, hook or service and makes no request, while
 * what it declares in `contributes` stays, so the schema, its tables and its
 * saved settings are the same either way. Every other plugin is returned as
 * the same object.
 *
 * Called where a plugin list is resolved, before any plugin's `setup` or
 * `init` runs, and again over the list the `setup` transformers return, so a
 * plugin one of them adds is turned off as a declared one is.
 */
export function aiPluginsForStart<P extends LockedPlugin>(
  plugins: readonly P[],
  sources: AILockSources
): P[] {
  refuseAIPluginsWithSetup(plugins);
  if (aiLockSource(sources) === null) return [...plugins];
  return plugins.map(plugin =>
    providesAI(plugin) ? { ...plugin, enabled: false } : plugin
  );
}

/**
 * The one line a start logs while AI is turned off and its plugins include
 * one providing AI: which setting turned AI off, and which plugins stay quiet.
 * Undefined when there is nothing to say.
 */
export function aiQuietNotice(
  plugins: readonly LockedPlugin[],
  sources: AILockSources
): string | undefined {
  const source = aiLockSource(sources);
  const named = plugins.filter(providesAI).map(plugin => plugin.name);
  if (source === null || named.length === 0) return undefined;
  const one = named.length === 1;
  const own = one ? "its" : "their";
  return `AI is turned off for this site by ${lockSetting(source)}, so ${quoted(
    named
  )} ${one ? "stays" : "stay"} quiet: ${own} pages, permissions, tasks, routes and requests are off; ${own} settings and data are kept.`;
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
