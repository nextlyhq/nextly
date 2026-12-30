/**
 * The words a group also answers to, read from the program's own declarations: `nextly commands`
 * finds a command by them, and `--search` matches them, as the program runs the command by them.
 *
 * What would separate a correct lookup from a plausible broken one: one that knows only each
 * command's own name and old names, so `site add` (which the program runs) is refused; and, for
 * the search, one that only seems to work because the singular starts the plural's name, which the
 * fixture's alias (`files` for `media`) does not.
 */
import { Command } from "commander";
import { describe, expect, it } from "vitest";

import { createProgram } from "../../../../cli/program";
import { programCommands } from "../../../../cli/render/program-commands";
import { assembleOperationList } from "../../../list";
import { CORE_OPERATIONS } from "../../index";
import { catalogueDocument } from "../catalogue";
import { narrowedDocument } from "../commands";
import { searchCommands } from "../search";

/** A program with one group registered by hand that also answers to `files`. */
function fixtureProgram(): Command {
  const program = new Command().name("nextly");
  const media = program
    .command("media")
    .alias("files")
    .description("Work with media");
  media
    .command("orphans")
    .description("List stored uploads nothing points to")
    .action(() => {});
  return program;
}

async function documentOf(program: Command) {
  const view = programCommands(program);
  const list = await assembleOperationList({ core: CORE_OPERATIONS });
  return {
    view,
    document: catalogueDocument({
      version: "0.0.2-alpha.0",
      scope: { kind: "outside-project", folder: "/tmp" },
      operations: list.operations,
      hand: view?.hand ?? [],
    }),
  };
}

const wordsOf = (entries: readonly { command: readonly string[] }[]) =>
  entries.map(entry => entry.command.join(" "));

describe("a group's other words", () => {
  it("are read from the program, the singular of each plural group among them", () => {
    expect(programCommands(createProgram())?.groupAliases).toEqual(
      expect.arrayContaining([{ group: ["sites"], alias: "site" }])
    );
  });

  it("find the command the program runs by them", async () => {
    const { document, view } = await documentOf(createProgram());
    const found = narrowedDocument(
      document,
      { words: ["site", "add"] },
      view?.groupAliases
    );
    expect(wordsOf(found.commands)).toEqual(["sites add"]);
  });

  it("find a group registered by hand by its alias", async () => {
    const { document, view } = await documentOf(fixtureProgram());
    const found = narrowedDocument(
      document,
      { words: ["files", "orphans"] },
      view?.groupAliases
    );
    expect(wordsOf(found.commands)).toEqual(["media orphans"]);
  });

  it("are matched by a search, as a command's own words are, first", async () => {
    const { document, view } = await documentOf(fixtureProgram());
    const found = wordsOf(
      searchCommands(document.commands, "files", view?.groupAliases)
    );
    // The group's commands, the one registered by hand and core's media operations under the same
    // group, come before anything else the word matches, in whatever order among themselves.
    const group = wordsOf(document.commands).filter(words =>
      words.startsWith("media ")
    );
    expect(group).toContain("media orphans");
    expect(found.slice(0, group.length).sort()).toEqual([...group].sort());
  });
});
