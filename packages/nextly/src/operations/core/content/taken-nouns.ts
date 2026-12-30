/**
 * The first words a collection's or Single's own command can't have, because another command leads
 * with them: core's, and those a plugin's commands are under.
 *
 * @module operations/core/content/taken-nouns
 * @experimental
 */
import type { OperationDefinition } from "../../definition";
import { coreNounCheck, type PluginClaims } from "../../plugin-claims";

/**
 * Whether a word leads a command that is not a collection's own: one of core's words, `help`, or a
 * noun of one of `plugins`. A plugin adds its own commands under a collection it defines
 * (`nextly pages export`) beside the ones made here, so its own collections' names stay free.
 */
export function takenNouns(
  core: readonly OperationDefinition[],
  plugins: readonly PluginClaims[] = []
): (noun: string) => boolean {
  const isCore = coreNounCheck(core);
  const plugged = new Set(
    plugins.flatMap(({ operations, owns }) =>
      operations
        .flatMap(op => [op.command, ...op.aliases.map(each => each.command)])
        .map(([noun]) => noun)
        .filter(noun => !owns.collections.includes(noun))
    )
  );
  return noun => noun === "help" || isCore(noun) || plugged.has(noun);
}
