/**
 * What a run's caller reads and writes through: the task reader made as the
 * caller the run was asked for, in the run's language, and, where the run's
 * task writes a draft, its draft writer as the same caller. Each read is
 * refused once the run has ended.
 *
 * Kept beside the AI service, which hands both to the provider on a run's
 * request, so the service itself only asks for them.
 *
 * @module domains/ai/ai-run-access
 * @experimental
 */
import {
  createAITaskContext,
  type AITaskSinglesSource,
} from "../../plugins/ai-tasks/registry";
import type { AITaskContentReader } from "../../plugins/ai-tasks/types";
import type { PluginCollectionService } from "../../plugins/service-opts";

import type {
  AIRunContentReader,
  AIRunDraftWriter,
  AIRunTarget,
} from "./ai-contract";
import { runDraftWriter, type RunDraftCaller } from "./ai-run-drafts";

/**
 * What a run's caller reads and writes through, as a run's request hands it
 * on: its reader, and its draft writer where the run writes a draft.
 */
export interface RunAccess {
  content?: AIRunContentReader;
  drafts?: AIRunDraftWriter;
}

/** The run a reader and writer are made for. */
interface RunOfCaller {
  /** The caller the run was asked for, as it captured them. */
  asked: RunDraftCaller;
  /** Asks again whether the caller stands; refuses once the run has ended. */
  recheck: () => Promise<void>;
  /** Runs one read while the run is going, refusing once it has ended. */
  guard: <T>(work: () => Promise<T>) => Promise<T>;
}

/**
 * A run's reader over `sources`, and its writer where `writes` (the run's
 * task writes a draft); nothing where there is nothing to read through.
 */
export function runAccessOf(
  sources:
    | { content: PluginCollectionService; singles: AITaskSinglesSource }
    | undefined,
  run: RunOfCaller,
  target: AIRunTarget | null,
  writes: boolean
): RunAccess {
  if (sources === undefined) return {};
  const { asked, recheck, guard } = run;
  const { content } = createAITaskContext({
    ...sources,
    person: asked.person,
    scope: asked.scope,
    claims: asked.claims,
    recheckCaller: recheck,
    // In the target's language, which admission checked the site has.
    ...(target?.locale === undefined ? {} : { locale: target.locale }),
  });
  const reader: AITaskContentReader = {
    listEntries: (collection, options) =>
      guard(() => content.listEntries(collection, options)),
    findEntryById: (collection, id, options) =>
      guard(() => content.findEntryById(collection, id, options)),
    count: (collection, options) =>
      guard(() => content.count(collection, options)),
    findSingle: (slug, options) =>
      guard(() => content.findSingle(slug, options)),
  };
  // The task reader's own type, held by the compiler to what the contract
  // tells a provider it is handed.
  const forProvider: AIRunContentReader = Object.freeze(reader);
  const drafts = writes
    ? runDraftWriter(sources.content, asked, recheck, target)
    : undefined;
  return { content: forProvider, ...(drafts === undefined ? {} : { drafts }) };
}
