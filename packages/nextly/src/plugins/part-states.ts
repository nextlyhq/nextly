/**
 * What became of a plugin's optional parts (`PluginDefinition.whenAllowed`)
 * when its definition was resolved: merged into the plugin, or left out.
 *
 * Kept beside the definition rather than on it, so a plugin whose part was
 * left out is, to everything that reads a definition, the plugin without it.
 * Plain frozen data: a module of a part that was left out is known here by its
 * name alone, so nothing that reads this can run or publish the part's code.
 *
 * Written by the merge (`allowed-parts.ts`) alone, and carried to a copy core
 * makes of a definition (`carryPartStates`). Imports nothing heavier than an
 * error, so a module that only copies definitions can carry it.
 *
 * @module plugins/part-states
 */
import { resolutionError } from "./resolution-error";

/** One part of one plugin, as the merge left it. */
export interface PluginPartState {
  /** The part's key under `whenAllowed`. */
  readonly part: string;
  /** Whether the app lists the plugin for it, so the plugin has it. */
  readonly on: boolean;
  /**
   * The `nextly.config.ts` line that turns the part on, with every name
   * already listed there. Absent for a part a `setup` transformer brought,
   * which no line turns on.
   */
  readonly configLine?: string;
  /**
   * The names of the migration modules the part brings, for a part that is
   * off: a database that ran them while it was on still records them.
   */
  readonly leftOutModules: readonly string[];
}

/**
 * The parts declared under a plugin's `whenAllowed`, each by its key. A key
 * whose value is undefined declares none, as one left out does. Every reader
 * of a definition that isn't resolved yet lists its parts here.
 */
export function partsUnder<T>(
  whenAllowed: Readonly<Record<string, T | undefined>>
): (readonly [key: string, part: T])[] {
  return Object.entries(whenAllowed).flatMap(([key, part]) =>
    part === undefined ? [] : [[key, part] as const]
  );
}

const states = new WeakMap<object, readonly PluginPartState[]>();

const NONE: readonly PluginPartState[] = Object.freeze([]);

/** The parts `plugin` declared, as its resolution left them; none for a plugin that has none. */
export function partStatesOf(plugin: object): readonly PluginPartState[] {
  return states.get(plugin) ?? NONE;
}

/** Record `plugin`'s parts, frozen. Only the merge makes them. */
export function recordPartStates(
  plugin: object,
  parts: readonly PluginPartState[]
): void {
  if (parts.length === 0) return;
  states.set(
    plugin,
    Object.freeze(
      parts.map(part =>
        Object.freeze({
          ...part,
          leftOutModules: Object.freeze([...part.leftOutModules]),
        })
      )
    )
  );
}

/** `copy`, a copy of `plugin`, with the parts recorded for `plugin`. */
export function carryPartStates<T extends object>(plugin: object, copy: T): T {
  const recorded = states.get(plugin);
  if (recorded !== undefined) states.set(copy, recorded);
  return copy;
}

/**
 * What `copy` makes of `plugin`, with its parts carried. A definition whose
 * own accessor throws while it is read is refused naming the plugin.
 */
export function copyOfDefinition<T extends object>(
  plugin: object,
  copy: () => T
): T {
  let made: T;
  try {
    made = copy();
  } catch (error) {
    const name = nameOf(plugin);
    const refusal = resolutionError(
      "plugin-definition-unreadable",
      `${name === undefined ? "A plugin's" : `Plugin "${name}"'s`} definition could not be read: ${error instanceof Error ? error.message : String(error)}`,
      { ...(name === undefined ? {} : { plugin: name }) }
    );
    throw Object.assign(refusal, { cause: error });
  }
  return carryPartStates(plugin, made);
}

/** The plugin's name, or undefined where reading it throws or is no text. */
function nameOf(plugin: object): string | undefined {
  try {
    const { name } = plugin as { name?: unknown };
    return typeof name === "string" ? name : undefined;
  } catch {
    return undefined;
  }
}

/**
 * The migration modules each plugin's left-out parts bring, by plugin, for the
 * plugins that have any. From the installed plugins' own lists alone, never
 * from what a database records.
 */
export function leftOutModulesOf(
  plugins: readonly { name: string }[]
): ReadonlyMap<string, readonly string[]> {
  const byPlugin = new Map<string, readonly string[]>();
  for (const plugin of plugins) {
    const modules = partStatesOf(plugin).flatMap(part => part.leftOutModules);
    if (modules.length > 0) byPlugin.set(plugin.name, modules);
  }
  return byPlugin;
}

/**
 * The line that turns on the part of `plugin` shipping every one of `modules`,
 * where one that is off does. Undefined for a module no part names, which is
 * truly gone from the plugin, and for a part no line turns on.
 */
export function lineOfLeftOut(
  plugin: object,
  modules: readonly string[]
): string | undefined {
  if (modules.length === 0) return undefined;
  return partStatesOf(plugin).find(part =>
    modules.every(name => part.leftOutModules.includes(name))
  )?.configLine;
}
