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
 * A site whose config lists a plugin providing AI, or one needing it, still
 * starts, with that plugin quiet (`aiPluginsForStart`).
 *
 * @module domains/ai/ai-switch
 */
import { copyOfDefinition } from "../../plugins/part-states";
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

/** Where the lock was set: the environment's variable or the config's setting. */
export type AILockSourceName = "environment" | "configuration";

/**
 * Which source locks AI off, or null when neither does: the variable set to
 * `off` (trimmed, any case) first, then the configuration's setting. Any other
 * value of the variable leaves AI as the configuration says.
 */
function aiLockSource({
  environment,
  configuration,
}: AILockSources): AILockSourceName | null {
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

/**
 * A plugin as the lock reads it: its name, what it provides and requires, its
 * switch and its `setup`.
 */
export interface LockedPlugin {
  name: string;
  provides?: readonly string[];
  requires?: Readonly<Record<string, string>>;
  enabled?: boolean;
  setup?: unknown;
}

/** Whether `plugin` lists the AI capability in `provides`. */
function providesAI(plugin: LockedPlugin): boolean {
  return (plugin.provides ?? []).includes(AI_CAPABILITY);
}

/**
 * Whether `plugin` lists the AI capability in `requires`. Every entry there is
 * needed: `requires` has no optional form.
 */
function needsAI(plugin: LockedPlugin): boolean {
  return Object.prototype.hasOwnProperty.call(
    plugin.requires ?? {},
    AI_CAPABILITY
  );
}

/** The plugins AI being turned off keeps quiet, by name. */
export interface AIQuiet {
  /** Those providing AI. */
  providing: readonly string[];
  /** Those needing AI, in `requires`, and providing none. */
  needing: readonly string[];
}

const NONE_QUIET: AIQuiet = { providing: [], needing: [] };

/** The setting that turned AI off, as a site owner writes it. */
function lockSetting(source: AILockSourceName): string {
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
 * on or off. While AI is off such a plugin stays quiet and none of its
 * start-up or request code runs, `setup` included, so anything it adds to the
 * schema has to be declared in `contributes`, which core reads and keeps: a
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
 * The plugins in `plugins` that AI being turned off keeps quiet: each one
 * providing AI, and each one needing it. `before` is what this start kept
 * quiet before any plugin's `setup` ran: a plugin named there stays quiet
 * whatever a `setup` changed in it, so no `setup` can bring one back, by
 * taking `ai` out of what it provides or needs or by turning it on. None while
 * AI is on.
 */
export function aiQuietPlugins(
  plugins: readonly LockedPlugin[],
  sources: AILockSources,
  before: AIQuiet = NONE_QUIET
): AIQuiet {
  if (aiLockSource(sources) === null) return NONE_QUIET;
  const providing: string[] = [];
  const needing: string[] = [];
  for (const plugin of plugins) {
    if (providesAI(plugin) || before.providing.includes(plugin.name)) {
      providing.push(plugin.name);
    } else if (needsAI(plugin) || before.needing.includes(plugin.name)) {
      needing.push(plugin.name);
    }
  }
  return { providing, needing };
}

/**
 * The plugin list a start goes on with. A plugin providing AI with a `setup`
 * function is refused whatever the lock says (`refuseAIPluginsWithSetup`).
 * While AI is turned off, each plugin {@link aiQuietPlugins} names comes back
 * as a copy turned off (`enabled: false`), as a plugin the config turned off
 * is: core starts none of it, so it registers no page, route, task, hook or
 * service, makes no request, and nothing checks what it requires. What it
 * declares in `contributes` stays, so the schema, its tables and its saved
 * settings are the same either way, and its permissions are kept but not
 * enforced. A plugin providing AI never has a `setup` to run; one needing AI
 * keeps its own, which runs as a turned-off plugin's does, so the schema it
 * adds stays too. Every other plugin is returned as the same object.
 *
 * Called where a plugin list is resolved, before any plugin's `setup` or
 * `init` runs, and again over the list the `setup` transformers return, with
 * `before` the plugins the first call kept quiet, so a plugin one of them
 * adds is turned off as a declared one is and none they changed is turned
 * back on.
 */
export function aiPluginsForStart<P extends LockedPlugin>(
  plugins: readonly P[],
  sources: AILockSources,
  before: AIQuiet = NONE_QUIET
): P[] {
  refuseAIPluginsWithSetup(plugins);
  const { providing, needing } = aiQuietPlugins(plugins, sources, before);
  const quiet = new Set([...providing, ...needing]);
  return plugins.map(plugin =>
    quiet.has(plugin.name)
      ? copyOfDefinition(plugin, () => ({ ...plugin, enabled: false }))
      : plugin
  );
}

/** `names` quoted, and the verb that goes with how many there are. */
function stayQuiet(names: readonly string[], needing: boolean): string {
  const one = names.length === 1;
  const which = needing ? `, which ${one ? "needs" : "need"} AI,` : "";
  return `${quoted(names)}${which} ${one ? "stays" : "stay"} quiet`;
}

/**
 * The one line a start logs while AI is turned off and its plugins include
 * one providing or needing AI: which setting turned AI off, and which plugins
 * stay quiet for it, `before` as {@link aiQuietPlugins} reads it. Undefined
 * when there is nothing to say.
 */
export function aiQuietNotice(
  plugins: readonly LockedPlugin[],
  sources: AILockSources,
  before: AIQuiet = NONE_QUIET
): string | undefined {
  const source = aiLockSource(sources);
  if (source === null) return undefined;
  const { providing, needing } = aiQuietPlugins(plugins, sources, before);
  const clauses: string[] = [];
  if (providing.length > 0) clauses.push(stayQuiet(providing, false));
  if (needing.length > 0) {
    const too = providing.length > 0 ? " too" : "";
    clauses.push(`${stayQuiet(needing, true)}${too}`);
  }
  if (clauses.length === 0) return undefined;
  const own = providing.length + needing.length === 1 ? "its" : "their";
  return `AI is turned off for this site by ${lockSetting(source)}, so ${clauses.join(
    ", and "
  )}: ${own} pages, tasks, routes and requests are off, ${own} permissions are kept but not enforced, and ${own} settings and data are kept.`;
}

const globalForAILock = globalThis as unknown as {
  /** This boot's source of the lock, null when nothing locks AI off. */
  __nextly_aiLockSource?: AILockSourceName | null;
  /** The plugins this boot kept quiet for the lock, by name. */
  __nextly_aiQuietPlugins?: readonly string[];
};

/**
 * Decide the lock for this boot and keep the answer, with where it came
 * from. On globalThis, like the other boot records, so it survives the module
 * re-evaluation Next.js does.
 */
export function recordAILock(sources: AILockSources): void {
  globalForAILock.__nextly_aiLockSource = aiLockSource(sources);
}

/**
 * Forget the boot's answer, and the plugins it kept quiet, for a process
 * whose boot has been undone.
 */
export function forgetAILock(): void {
  globalForAILock.__nextly_aiLockSource = undefined;
  globalForAILock.__nextly_aiQuietPlugins = undefined;
}

/**
 * Where this boot's lock came from, or null when AI is on: the boot's record,
 * or, before any boot has decided, what the environment says now, so a check
 * made that early never takes a locked site for an open one.
 */
export function aiLockSourceOfBoot(): AILockSourceName | null {
  const recorded = globalForAILock.__nextly_aiLockSource;
  return recorded === undefined
    ? aiLockSource({ environment: process.env })
    : recorded;
}

/**
 * Core's one answer to "is AI locked off on this site?", read from
 * {@link aiLockSourceOfBoot}.
 */
export function aiTurnedOff(): boolean {
  return aiLockSourceOfBoot() !== null;
}

/**
 * Whether a boot has recorded the lock ({@link recordAILock}): until one has,
 * {@link aiTurnedOff} knows only the environment, and the config's
 * `ai: "off"` is not read yet.
 */
export function aiLockRecorded(): boolean {
  return globalForAILock.__nextly_aiLockSource !== undefined;
}

/**
 * Keep the plugins this boot kept quiet for the lock, as the start judged
 * them ({@link aiQuietPlugins} over its final plugin list): those providing
 * AI, then those needing it. Recorded beside the lock, once per boot, so the
 * AI status can name them for the rest of the boot without judging the plugin
 * list again; the admin hides their permissions on the roles screen while AI
 * is turned off, as they are kept but not enforced.
 */
export function recordAIQuietPlugins(quiet: AIQuiet): void {
  globalForAILock.__nextly_aiQuietPlugins = Object.freeze([
    ...quiet.providing,
    ...quiet.needing,
  ]);
}

/**
 * The plugins this boot kept quiet for the lock, by name: none while AI is
 * on, and none before any boot has recorded them.
 */
export function aiQuietPluginsOfBoot(): readonly string[] {
  return globalForAILock.__nextly_aiQuietPlugins ?? [];
}
