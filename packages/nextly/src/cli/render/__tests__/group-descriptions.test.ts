/**
 * The command groups the CLI builds from core's operation list keep the help line each had when
 * it was registered by hand: `nextly --help` lists the group with it, and the group's own help
 * opens with it. A group is made for the first operation under it, which says nothing about the
 * group, so without its line from `group-descriptions.ts` it is listed with none.
 */
import type { Command } from "commander";
import { describe, expect, it } from "vitest";

import { createProgram } from "../../program";

const KEPT = {
  telemetry: "Manage anonymous CLI telemetry",
  events: "Inspect and settle plugins' durable event deliveries",
};

/** `program`'s child named `word`. */
function child(program: Command, word: string): Command {
  const found = program.commands.find(each => each.name() === word);
  if (found === undefined) throw new Error(`no command named ${word}`);
  return found;
}

describe("core's list-built command groups", () => {
  it.each(Object.entries(KEPT))(
    "%s keeps its help line, in the program's help and its own",
    (word, line) => {
      const program = createProgram();
      const root = program.helpInformation();
      expect(root).toMatch(new RegExp(`^\\s+${word}\\b.*${line}`, "m"));
      expect(child(program, word).helpInformation()).toContain(line);
    }
  );
});
