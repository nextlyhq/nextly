/**
 * The names and permissions a plugin's operations may claim, checked when the
 * list is assembled. A plugin's commands go under a noun of its own, or under
 * the noun of a collection or Single it defines beside the commands Nextly
 * makes for it; and an operation that needs a permission needs one the plugin
 * declares. Each problem names the operation and the plugin, so the refusal
 * says which plugin to change.
 *
 * @module operations/plugin-claims
 * @experimental
 */
import CORE_COMMAND_WORDS from "../cli/core-command-words.json";
import { isCoreNoun } from "../cli/render/names";
import {
  AI_CAPABILITY,
  AI_COMMAND_NOUN,
  AI_CORE_COMMAND_VERBS,
} from "../domains/ai/ai-contract";

import type { OperationDefinition } from "./definition";

/**
 * What a plugin owns that its operations may name: the collections and Singles
 * it defines, by the slug the site serves them under, and the permissions it
 * declares, spelled as stored (`export-forms`), its own collections' among
 * them.
 *
 * @experimental
 */
export interface PluginOwnership {
  readonly collections: readonly string[];
  readonly permissions: readonly string[];
  /**
   * The capabilities the plugin declares it provides (`provides`), which
   * open the core noun a capability's contract keeps for its provider.
   * @experimental
   */
  readonly provides?: readonly string[];
}

/**
 * The core nouns a capability's contract keeps for the plugin that provides
 * it, each with the verbs core keeps for its own commands under it. Only
 * these: a plugin never claims any other core noun.
 */
const CAPABILITY_NOUNS: ReadonlyMap<
  string,
  { readonly capability: string; readonly coreVerbs: readonly string[] }
> = new Map([
  [
    AI_COMMAND_NOUN,
    { capability: AI_CAPABILITY, coreVerbs: AI_CORE_COMMAND_VERBS },
  ],
]);

/**
 * Why `words` under a capability's noun are refused for `plugin`, null where
 * they are its to claim, or undefined where `words` lead with no such noun.
 * The provider adds verbs of its own under the noun, never one core keeps.
 */
function capabilityNounProblem(
  plugin: PluginClaims,
  words: readonly string[],
  what: "command" | "old name"
): string | null | undefined {
  const kept = CAPABILITY_NOUNS.get(nounOf(words));
  if (kept === undefined) return undefined;
  if (!(plugin.owns.provides ?? []).includes(kept.capability)) {
    return undefined;
  }
  if (words.length < 2 || kept.coreVerbs.includes(words[1])) {
    return `its ${what} ${typed(words)} is one of core's own commands under "${nounOf(words)}"; add a verb of its own`;
  }
  return null;
}

/** One plugin's operations, with what it owns. */
export interface PluginClaims {
  readonly name: string;
  readonly operations: readonly OperationDefinition[];
  readonly owns: PluginOwnership;
}

/**
 * The verbs Nextly makes a command of under every collection and Single
 * (`nextly pages list`). A plugin adds verbs of its own beside them under its
 * own collection's noun, never one of these.
 */
const GENERATED_CONTENT_VERBS: readonly string[] = Object.freeze([
  "list",
  "get",
  "describe",
  "create",
  "update",
  "delete",
  "publish",
  "unpublish",
]);

/** Command words that are all text, or undefined; any other is refused on its own. */
function wordsOf(value: unknown): readonly string[] | undefined {
  return Array.isArray(value) &&
    value.length > 0 &&
    value.every((word): word is string => typeof word === "string")
    ? value
    : undefined;
}

/**
 * The words an operation answers to, each with what a refusal calls them: its
 * command, then each old name.
 */
function claimedWords(
  op: OperationDefinition
): { words: readonly string[]; what: "command" | "old name" }[] {
  const claims: { words: readonly string[]; what: "command" | "old name" }[] =
    [];
  const command = wordsOf(op.command);
  if (command) claims.push({ words: command, what: "command" });
  for (const alias of Array.isArray(op.aliases) ? op.aliases : []) {
    const words = wordsOf((alias as { command?: unknown } | null)?.command);
    if (words) claims.push({ words, what: "old name" });
  }
  return claims;
}

/**
 * The noun `words` lead with. An old name's first word may join the noun to
 * the rest with colons, as today's commands were named (`seo:import`).
 */
function nounOf(words: readonly string[]): string {
  return words[0].split(":")[0];
}

/** Whether `words` are one word standing alone, as only core's top-level verbs may. */
function standsAlone(words: readonly string[]): boolean {
  return words.length === 1 && !words[0].includes(":");
}

/**
 * The nouns core's operations lead with, the words core's own commands lead
 * with (recorded from the program in `core-command-words.json`), and every
 * noun the command grammar keeps for core.
 *
 * @experimental
 */
export function coreNounCheck(
  core: readonly unknown[]
): (noun: string) => boolean {
  // Read through the same noun a claim is read by, so a recorded
  // `generate:types` reserves `generate` as a plugin's `generate audit` names it.
  const nouns = new Set<string>(CORE_COMMAND_WORDS.map(word => nounOf([word])));
  for (const op of core) {
    if (typeof op !== "object" || op === null) continue;
    for (const { words } of claimedWords(op as OperationDefinition)) {
      nouns.add(nounOf(words));
    }
  }
  return noun => nouns.has(noun) || isCoreNoun(noun);
}

/** What the run of words is called in a refusal: `"nextly seo audit"`. */
function typed(words: readonly string[]): string {
  return `"nextly ${words.join(" ")}"`;
}

/** Why one claim of `plugin`'s operation is refused, or undefined. */
function claimProblem(
  plugin: PluginClaims,
  claim: { words: readonly string[]; what: "command" | "old name" },
  isCore: (noun: string) => boolean,
  otherOwner: (noun: string) => string | undefined
): string | undefined {
  const { words, what } = claim;
  if (standsAlone(words)) {
    return `its ${what} ${typed(words)} is one word, which only core's top-level verbs are; put it under the plugin's own noun`;
  }
  // A core noun kept for a capability's provider, which this plugin is.
  const kept = capabilityNounProblem(plugin, words, what);
  if (kept !== undefined) return kept ?? undefined;
  const noun = nounOf(words);
  if (isCore(noun)) {
    return `its ${what} ${typed(words)} leads with "${noun}", one of core's nouns; a plugin's commands go under a noun of its own`;
  }
  const owner = otherOwner(noun);
  if (owner !== undefined) {
    return `its ${what} ${typed(words)} leads with "${noun}", which plugin "${owner}" already uses; a plugin's commands go under a noun of its own`;
  }
  if (
    plugin.owns.collections.includes(noun) &&
    words.length === 2 &&
    GENERATED_CONTENT_VERBS.includes(words[1])
  ) {
    return `its ${what} ${typed(words)} is one Nextly makes for the plugin's own "${noun}"; add a verb of its own beside the generated ${GENERATED_CONTENT_VERBS.join(", ")}`;
  }
  return undefined;
}

/** Why `op`'s permission is refused: one the plugin does not declare. */
function permissionProblem(
  plugin: PluginClaims,
  op: OperationDefinition
): string | undefined {
  const permission: unknown = op.permission;
  if (
    typeof permission !== "object" ||
    permission === null ||
    !("kind" in permission) ||
    permission.kind !== "permission" ||
    !("name" in permission) ||
    typeof permission.name !== "string"
  ) {
    // No permission, or one that is not a name: judged with the rest of the
    // declaration.
    return undefined;
  }
  if (plugin.owns.permissions.includes(permission.name)) return undefined;
  const declared =
    plugin.owns.permissions.length > 0
      ? `it declares ${plugin.owns.permissions.join(", ")}`
      : "it declares none";
  return `its permission "${permission.name}" is not one the plugin declares (${declared}); declare it in the plugin's permissions, or name one of its own collections'`;
}

/**
 * Who, other than `self`, already holds each noun: the plugin that defines a
 * collection or Single by that slug, or the first plugin whose commands lead
 * with it. Records `self`'s claim on a noun nobody holds.
 */
function nounOwners(plugins: readonly PluginClaims[]) {
  const collections = new Map<string, string>();
  for (const plugin of plugins) {
    for (const slug of plugin.owns.collections) {
      if (!collections.has(slug)) collections.set(slug, plugin.name);
    }
  }
  const commands = new Map<string, string>();
  return (self: string, noun: string): string | undefined => {
    const holder = collections.get(noun) ?? commands.get(noun);
    if (holder !== undefined && holder !== self) return holder;
    if (holder === undefined) commands.set(noun, self);
    return undefined;
  };
}

/**
 * Every problem with what the plugins' operations claim, given core's
 * operations and the words core's own commands lead with: a command of one
 * word, a noun core keeps or another plugin
 * holds, a verb Nextly makes for the plugin's own collection, and a permission
 * the plugin does not declare. Each names the operation and the plugin.
 * Operations that are not objects, and words that are not text, are refused
 * with the rest of the declaration.
 *
 * @experimental
 */
export function pluginClaimProblems(
  core: readonly unknown[],
  plugins: readonly PluginClaims[]
): string[] {
  const isCore = coreNounCheck(core);
  const holderOf = nounOwners(plugins);
  const problems: string[] = [];
  for (const plugin of plugins) {
    for (const op of plugin.operations as readonly unknown[]) {
      if (typeof op !== "object" || op === null) continue;
      const declared = op as OperationDefinition;
      const own = [
        ...claimedWords(declared).map(claim =>
          claimProblem(plugin, claim, isCore, noun =>
            holderOf(plugin.name, noun)
          )
        ),
        permissionProblem(plugin, declared),
      ].filter((problem): problem is string => problem !== undefined);
      const id =
        typeof declared.id === "string" && declared.id.length > 0
          ? declared.id
          : "(no ID)";
      problems.push(
        ...own.map(
          problem =>
            `Operation "${id}" from plugin "${plugin.name}": ${problem}`
        )
      );
    }
  }
  return problems;
}
