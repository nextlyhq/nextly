/**
 * The words `nextly` itself answers to first: the name and every alias of each
 * top-level command on the program as it is built, the commands still
 * registered by hand among them (`db:sync` and its alias `sync`), and the
 * first word of each lasting form (`nextly types`). Read from the program and
 * the forms themselves, so a command or alias added to either is reserved
 * with no list to keep beside them. A plugin's command may lead with none of
 * them.
 *
 * Building the program declares every command without loading its work.
 *
 * @module cli/core-command-words
 * @experimental
 */
import { createProgram } from "./program";
import { LASTING_FORMS } from "./render/aliases";

/** The words core's own commands lead with. */
export function coreCommandWords(): ReadonlySet<string> {
  const words = new Set<string>();
  for (const command of createProgram().commands) {
    words.add(command.name());
    for (const alias of command.aliases()) words.add(alias);
  }
  for (const form of LASTING_FORMS) {
    const [first] = form.words;
    if (first !== undefined) words.add(first);
  }
  return words;
}
