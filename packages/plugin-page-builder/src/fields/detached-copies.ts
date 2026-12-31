/**
 * The blocks a page's placed components leave when they are detached, as the
 * stored forms draw them: each instance resolved with its own overrides,
 * variant and slot content, by the engine's planner behind an author's
 * detach (`inlineComponentInstances`).
 *
 * A write that detaches one brings that design whole, so these forms vouch
 * for it the way a saved section vouches for the blocks placed from it.
 *
 * @module fields/detached-copies
 */
import {
  inlineComponentInstances,
  type BlockDocument,
  type NestingSource,
  type SlotDefaultSource,
} from "@nextlyhq/blocks-engine";

/** What a detach is planned with: the site's nesting rules and block definitions. */
export interface DetachSource {
  readonly nesting: NestingSource;
  readonly blocks: SlotDefaultSource;
}

/**
 * Each stored form with every copy of each component in `definitions`
 * detached, one form per component. A copy the planner refuses vouches for
 * nothing, so the blocks it would have left are judged as authored.
 */
export function detachedCopies(
  forms: readonly BlockDocument[],
  definitions: ReadonlyMap<string, BlockDocument>,
  source: DetachSource | undefined
): BlockDocument[] {
  if (source === undefined || definitions.size === 0) return [];
  const detached: BlockDocument[] = [];
  for (const form of forms) {
    for (const componentId of definitions.keys()) {
      try {
        const inlined = inlineComponentInstances(
          form,
          componentId,
          definitions,
          source.nesting,
          source.blocks
        );
        if (inlined.problem === undefined && inlined.converted > 0) {
          detached.push(inlined.document);
        }
      } catch {
        continue;
      }
    }
  }
  return detached;
}
