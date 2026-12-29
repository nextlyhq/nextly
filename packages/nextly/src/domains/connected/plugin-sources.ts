/**
 * Kinds of connection a plugin keeps, listed and revoked with the site's own
 * on "Connected apps and devices": the declarations a start checked, each
 * bound to its plugin's context.
 *
 * Core calls a plugin's source inside its own routes, after its own check of
 * who may see and end what. The source is told "this person's" or
 * "everybody's" and never decides access itself.
 *
 * @module domains/connected/plugin-sources
 */
import type { PluginContext } from "../../plugins/plugin-context";
import { resolutionError } from "../../plugins/resolution-error";
import { shownText } from "../../shared/lib/shown-text";

import { SOURCE_WORDS_MAX, type ConnectionSource } from "./source";

/** One of a source's asks, with its plugin's context put first. */
type WithContext<K extends "list" | "standing" | "end"> = (
  ctx: PluginContext,
  ...ask: Parameters<ConnectionSource[K]>
) => ReturnType<ConnectionSource[K]>;

/**
 * A kind of connection a plugin keeps, declared in `contributes.connections`.
 *
 * `list` answers one page of the connections that stand, newest first;
 * `standing` the ones that stand, by id, person and kind, or those of `ids`
 * that do; `end` ends exactly the ids it is given and answers the ones it
 * ended. Each ask says whose: `person`'s, or everybody's when it is null.
 *
 * What it answers is checked: a row of another person than the one asked
 * for, another shape, an error or no answer within the time limit (5 seconds
 * to read, 15 to end, when `signal` is aborted) shows its part of the list as
 * not loaded, and keeps nothing else from being shown or revoked. Core
 * records who ended what.
 *
 * @experimental
 */
export interface PluginConnectionSource {
  /** Its name, unique in the plugin: lowercase letters, digits and hyphens. */
  name: string;
  /** What its part of the list is called, on one line. */
  title: string;
  /**
   * One line under the title that says what these connections are, at most 200
   * characters: "AI apps you approved on the consent page."
   */
  about?: string;
  /** Each kind of connection it holds, in the words a sentence counts it by. */
  kinds: ConnectionSource["kinds"];
  list: WithContext<"list">;
  standing: WithContext<"standing">;
  end: WithContext<"end">;
}

/** A source's name, and a kind's: 1 to 48 characters. */
const NAME = /^[a-z0-9](?:[a-z0-9-]{0,46}[a-z0-9])?$/;
const KINDS_MAX = 10;

/** Whether `words` can be shown as they are: on one line, and at most `max` characters. */
const showable = (words: unknown, max: number): boolean =>
  typeof words === "string" && words !== "" && shownText(words, max) === words;

/** What is wrong with a declaration, or null. */
function faultOf(
  declared: Partial<PluginConnectionSource> | null | undefined,
  taken: ReadonlySet<string>
): string | null {
  if (typeof declared !== "object" || declared === null) {
    return "is not a declaration";
  }
  const { name, title, about, kinds } = declared;
  if (typeof name !== "string" || !NAME.test(name)) {
    return "has no name of 1 to 48 lowercase letters, digits and hyphens";
  }
  if (taken.has(name)) return `declares "${name}" twice`;
  if (!showable(title, SOURCE_WORDS_MAX.title)) {
    return `has no title of one line, at most ${SOURCE_WORDS_MAX.title} characters`;
  }
  if (about !== undefined && !showable(about, SOURCE_WORDS_MAX.about)) {
    return `has an "about" that is not one line of at most ${SOURCE_WORDS_MAX.about} characters`;
  }
  const named = Object.entries(kinds ?? {});
  if (named.length === 0 || named.length > KINDS_MAX) {
    return `names no kinds, or more than ${KINDS_MAX}`;
  }
  const wrong = named.find(
    ([kind, words]) =>
      !NAME.test(kind) ||
      !showable(words?.one, SOURCE_WORDS_MAX.kind) ||
      !showable(words?.many, SOURCE_WORDS_MAX.kind)
  );
  if (wrong !== undefined) {
    return `names the kind "${wrong[0]}" without its words, "one" and "many", each on one line`;
  }
  const missing = (["list", "standing", "end"] as const).find(
    ask => typeof declared[ask] !== "function"
  );
  return missing === undefined ? null : `has no function "${missing}"`;
}

// On `globalThis`, like the other boot-time registries: Next.js can evaluate
// this module in more than one server module graph, and the start that
// registers may run in a different one from the request that asks.
const globalForSources = globalThis as unknown as {
  __nextly_connectionSources?: Map<string, ConnectionSource>;
};

function registry(): Map<string, ConnectionSource> {
  globalForSources.__nextly_connectionSources ??= new Map();
  return globalForSources.__nextly_connectionSources;
}

/** Forget every plugin's sources, before a start registers its own. */
export function clearConnectionSources(): void {
  registry().clear();
}

/** The sources of the plugins that started, each named `plugin:source`. */
export function pluginConnectionSources(): ConnectionSource[] {
  return [...registry().values()];
}

/**
 * Register what `plugin` declares in `contributes.connections`, each bound to
 * its context. A declaration that is wrong refuses the start, naming the
 * plugin and the place in its list.
 */
export function registerConnectionSources(
  plugin: string,
  declared: readonly PluginConnectionSource[] | undefined,
  ctx: PluginContext
): void {
  const refuse = (detail: string, index?: number) =>
    resolutionError(
      "plugin-connections-invalid",
      `Plugin "${plugin}" declares contributes.connections${index === undefined ? "" : `[${index}]`}, which ${detail}.`,
      { plugin, ...(index === undefined ? {} : { index }) }
    );
  if (declared === undefined) return;
  if (!Array.isArray(declared)) throw refuse("is not a list");
  const taken = new Set<string>();
  declared.forEach((source: PluginConnectionSource, index) => {
    const fault = faultOf(source, taken);
    if (fault !== null) throw refuse(fault, index);
    taken.add(source.name);
    const name = `${plugin}:${source.name}`;
    registry().set(name, {
      name,
      title: source.title,
      ...(source.about === undefined ? {} : { about: source.about }),
      kinds: source.kinds,
      list: ask => source.list(ctx, ask),
      standing: ask => source.standing(ctx, ask),
      end: ask => source.end(ctx, ask),
    });
  });
}
