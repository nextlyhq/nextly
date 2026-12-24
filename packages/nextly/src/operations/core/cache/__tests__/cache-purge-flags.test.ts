/**
 * `nextly cache purge` as the built program offers it: `--tag` and `--path` are flags of the
 * command, so a person types them as the design names them. A plausible broken input shape (a
 * list of text) builds no flag for either, leaving them reachable only through `--data`.
 */
import type { Command } from "commander";
import { describe, expect, it } from "vitest";

import { createProgram } from "../../../../cli/program";

/** The command `words` names under `program`, by name only. */
function commandAt(program: Command, words: string): Command | undefined {
  let at: Command | undefined = program;
  for (const word of words.split(" ")) {
    at = at?.commands.find(child => child.name() === word);
  }
  return at;
}

describe("nextly cache purge's flags", () => {
  it("offers --tag and --path, each taking one value", () => {
    const purge = commandAt(createProgram(), "cache purge");
    expect(purge, "nextly cache purge").toBeDefined();
    const options = new Map(
      (purge?.options ?? []).map(option => [option.long, option])
    );
    for (const flag of ["--tag", "--path"]) {
      const option = options.get(flag);
      expect(option, flag).toBeDefined();
      // A flag that takes a value, rather than a yes/no switch.
      expect(option?.required || option?.optional, flag).toBe(true);
    }
  });
});
