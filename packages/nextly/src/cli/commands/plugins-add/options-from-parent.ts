/**
 * The plugin options a run of `nextly plugins add` is given by the run that
 * started it, `nextly plugins update`, on its standard input rather than on
 * its command line: a value there, such as one the config reads from the
 * environment, could be read by any process on the machine. The variable
 * below only says the options come that way; it names no value.
 *
 * @module cli/commands/plugins-add/options-from-parent
 */
import { z } from "zod";

/** Set by the starting run to say the options come on standard input. */
export const OPTIONS_ON_STDIN = "NEXTLY_PLUGIN_OPTIONS_ON_STDIN";

/** The document the starting run writes: each option as `<name>=<value>`. */
const FROM_PARENT = z.object({ options: z.array(z.string()) }).strict();

/** The document a run writes for the add it starts. */
export function optionsDocument(options: readonly string[]): string {
  return JSON.stringify({ options });
}

/**
 * The options the starting run passed, read whole from `input` before the
 * add does anything, where `env` says they come there; nothing otherwise.
 * The variable is taken away, so nothing this run starts waits on its input.
 */
export async function optionsFromParent(
  input: NodeJS.ReadableStream = process.stdin,
  env: Record<string, string | undefined> = process.env
): Promise<string[] | undefined> {
  if (env[OPTIONS_ON_STDIN] !== "1") return undefined;
  delete env[OPTIONS_ON_STDIN];
  let text = "";
  for await (const chunk of input) text += String(chunk);
  return FROM_PARENT.parse(JSON.parse(text)).options;
}
