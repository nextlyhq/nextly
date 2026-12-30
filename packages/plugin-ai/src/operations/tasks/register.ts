import type { AITaskOfPlugin, OperationDefinition } from "@nextlyhq/plugin-sdk";

import { mayRunInBulk } from "../../bulk/estimate";
import type { FolderRegister } from "../../plugin-builder";
import type { AIRuntime } from "../../runtime";

import { runJobOperation } from "./many";
import { runTaskOperation } from "./one";

/** The operations that run `tasks`: one for each, and one over many entries for each that may. */
export function taskOperations(
  runtime: AIRuntime,
  tasks: readonly AITaskOfPlugin[]
): OperationDefinition[] {
  return tasks.flatMap(task => [
    runTaskOperation(runtime, task),
    ...(mayRunInBulk(task) ? [runJobOperation(runtime, task)] : []),
  ]);
}

/**
 * Every AI task of the site as an operation, under core's `ai` noun:
 * `nextly ai tasks <plugin> <task>`, and `nextly ai jobs <plugin> <task>` over
 * many entries. The only operations that spend the site's AI budget.
 */
export const registerTaskOperations: FolderRegister = (builder, runtime) => {
  builder.contribute({
    aiTaskOperations: tasks => taskOperations(runtime, tasks),
  });
};
