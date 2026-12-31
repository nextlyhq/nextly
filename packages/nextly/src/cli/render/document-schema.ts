/**
 * The name and version of an operation's result shape, which a built command's JSON document
 * starts with. Its own module, light enough for the program to read while it builds its commands
 * (`project-first-line.ts`), before any command's code loads.
 */
import type { OperationDefinition } from "../../operations/definition";

/** The name and version of an operation's result shape. */
export function documentSchemaOf(
  operation: Pick<OperationDefinition, "id" | "version">
): string {
  return `nextly.${operation.id}/${operation.version}`;
}
