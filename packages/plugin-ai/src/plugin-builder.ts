import {
  NextlyError,
  type PluginContext,
  type PluginContributions,
} from "@nextlyhq/plugin-sdk";

import type { AIRuntime } from "./runtime";

/** Work a folder runs when the plugin starts, with the plugin's context. */
export type InitHook = (ctx: PluginContext) => void | Promise<void>;

/**
 * What each of the package's folders is handed: a way to add contributions
 * (routes, jobs, collections and the rest) and work to run at start, so a
 * folder adds what it owns from inside itself and the package's entry never
 * changes when one does.
 */
export interface AIPluginBuilder {
  contribute(contributions: PluginContributions): void;
  onInit(hook: InitHook): void;
}

/** A folder's one entry point: called once, when the plugin is defined. */
export type FolderRegister = (
  builder: AIPluginBuilder,
  runtime: AIRuntime
) => void;

/** What the folders added, gathered. */
export interface GatheredContributions {
  contributions: PluginContributions;
  initHooks: readonly InitHook[];
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return (
    typeof value === "object" &&
    value !== null &&
    !Array.isArray(value) &&
    Object.getPrototypeOf(value) === Object.prototype
  );
}

/**
 * Two folders' contributions under one key, joined. Lists are joined in order
 * (routes, jobs, collections); records of named entries (services, limits) are
 * joined with a name given twice refused, unless both give a list under it,
 * which is joined in order too (the activity log's `audit.kinds`); anything
 * else is one folder's alone, and a second folder giving it is refused. A
 * refusal names the key, so a clash between two folders surfaces when the
 * config is read, not as one silently replacing the other.
 */
function joined(key: string, held: unknown, added: unknown): unknown {
  if (Array.isArray(held) && Array.isArray(added)) return [...held, ...added];
  if (key !== "schema" && isRecord(held) && isRecord(added)) {
    const both: Record<string, unknown> = { ...held };
    for (const [name, value] of Object.entries(added)) {
      const kept = held[name];
      if (!Object.prototype.hasOwnProperty.call(held, name)) {
        both[name] = value;
      } else if (Array.isArray(kept) && Array.isArray(value)) {
        both[name] = [...kept, ...value];
      } else {
        throw clash(`${key}.${name}`);
      }
    }
    return both;
  }
  throw clash(key);
}

function clash(key: string): NextlyError {
  return NextlyError.internal({
    logContext: { reason: "ai-contribution-given-twice", key },
  });
}

/**
 * Calls each folder's register with one builder and returns what they added.
 * The order of `registers` is the order lists are joined in.
 */
export function gatherContributions(
  registers: readonly FolderRegister[],
  runtime: AIRuntime,
  base: PluginContributions
): GatheredContributions {
  const contributions: Record<string, unknown> = { ...base };
  const initHooks: InitHook[] = [];
  const builder: AIPluginBuilder = {
    contribute: added => {
      for (const [key, value] of Object.entries(added)) {
        if (value === undefined) continue;
        contributions[key] =
          contributions[key] === undefined
            ? value
            : joined(key, contributions[key], value);
      }
    },
    onInit: hook => {
      initHooks.push(hook);
    },
  };
  for (const register of registers) register(builder, runtime);
  return {
    contributions,
    initHooks,
  };
}
