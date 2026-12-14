/**
 * The words `nextly` itself answers to first: the name and every alias of each
 * top-level command on `program`, the commands still registered by hand among
 * them (`db:sync` and its alias `sync`), and the first word of each lasting
 * form (`nextly types`). A plugin's command may lead with none of them.
 *
 * The operation list judges plugins' nouns in every process, the site's
 * included, and an app's build must never reach the program (it registers
 * `login`, whose keychain no server bundle can hold). So the list reads these
 * words as recorded in `core-command-words.json`, and a test derives them
 * from the program with this function and fails when the record differs: one
 * derivation, and a record that cannot fall behind it.
 *
 * @module cli/core-command-words
 * @experimental
 */
import type { Command } from "commander";

import { LASTING_FORMS } from "./render/aliases";

/** The words `program`'s top-level commands and the lasting forms lead with, sorted. */
export function coreCommandWordsOf(program: Command): string[] {
  const words = new Set<string>();
  for (const command of program.commands) {
    words.add(command.name());
    for (const alias of command.aliases()) words.add(alias);
  }
  for (const form of LASTING_FORMS) {
    const [first] = form.words;
    if (first !== undefined) words.add(first);
  }
  return [...words].sort();
}
