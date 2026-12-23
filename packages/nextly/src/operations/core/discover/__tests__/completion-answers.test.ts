/**
 * The words a completion request is answered with, from the program's own declarations.
 *
 * - On the real program: command words (`com` gives `commands` and `completion`), a group's verbs
 *   by its name or its singular (`sites a`, `site a`), a command's flags and the global ones, a
 *   global flag's value skipped (`--cwd /x sit`), a flag's fixed values (`--mode`), an argument's
 *   fixed values from its input schema (`completion` gives the four shells), and a name holding a
 *   colon (`migrate:st`).
 * - On a small tree: a hidden command is never offered but still leads to its flags; nothing after
 *   `--`; a word or description that is unsafe for a terminal never reaches one.
 * - The tree holds exactly the commands `nextly commands --json` lists outside a project: the same
 *   catalogue, read from the program rather than kept beside it.
 *
 * What would separate a correct answer from a plausible broken one: a hand-kept list of words
 * (the catalogue comparison would find a command missing); flags read only from the command typed
 * (no global flags); hidden commands offered; a plugin- or schema-declared word passed to the shell
 * as declared (the unsafe-word case).
 */
import { describe, expect, it } from "vitest";

import { createProgram } from "../../../../cli/program";
import { completionTree } from "../../../../cli/render/completion-hook";
import { programCommands } from "../../../../cli/render/program-commands";
import { assembleOperationList } from "../../../list";
import { CORE_OPERATIONS } from "../../index";
import { catalogueDocument } from "../catalogue";
import {
  answerLines,
  completionAnswers,
  type CompletionNode,
} from "../completion-answers";

const program = createProgram();
const tree = completionTree(program);

/** The words offered after `typed`, for the word being typed. */
function offered(
  typed: string[],
  current: string,
  root: CompletionNode = tree
): string[] {
  return completionAnswers(root, { words: typed, current }).map(
    answer => answer.word
  );
}

describe("completion answers on the real program", () => {
  it("completes a command word", () => {
    expect(offered([], "com")).toEqual(["commands", "completion"]);
    expect(offered([], "comp")).toEqual(["completion"]);
  });

  it("completes a group's verbs, by its name and by its singular", () => {
    expect(offered(["sites"], "")).toEqual([
      "add",
      "describe",
      "diff",
      "list",
      "remove",
    ]);
    expect(offered(["site"], "a")).toEqual(["add"]);
  });

  it("offers the command's flags and the global ones", () => {
    const flags = offered(["commands"], "--");
    expect(flags).toContain("--search");
    expect(flags).toContain("--json");
    expect(flags).toContain("--cwd");
    expect(flags).toContain("--help");
    expect(offered(["commands"], "--se")).toEqual(["--search"]);
  });

  it("skips a global flag's value on the way to the command", () => {
    expect(offered(["--cwd", "/tmp/project"], "sit")).toEqual(["sites"]);
  });

  it("offers a flag's fixed values, after it and with it", () => {
    expect(offered(["--mode"], "")).toEqual([
      "development",
      "production",
      "test",
    ]);
    expect(offered([], "--mode=p")).toEqual(["--mode=production"]);
  });

  it("offers an argument's fixed values, read from the operation's input schema", () => {
    expect(offered(["completion"], "")).toEqual([
      "bash",
      "fish",
      "powershell",
      "zsh",
    ]);
    expect(offered(["completion"], "z")).toEqual(["zsh"]);
    // One argument only: nothing after it.
    expect(offered(["completion", "bash"], "")).toEqual([]);
  });

  it("completes a name that holds a colon whole", () => {
    expect(offered([], "migrate:st")).toEqual(["migrate:status"]);
  });

  it("lets a flag whose value is optional leave a following flag alone", () => {
    // `--accept-data-loss [targets]`: `--back` is the next flag, not its value.
    expect(offered(["migrate", "--accept-data-loss"], "--back")).toEqual([
      "--backup-confirmed",
    ]);
    expect(
      offered(["migrate", "--accept-data-loss", "--backup-confirmed"], "--acc")
    ).toEqual(["--accept-data-loss"]);
  });

  it("lets a flag whose value is required take the next word, even one starting with -", () => {
    expect(offered(["--cwd", "-odd-folder"], "sit")).toEqual(["sites"]);
  });

  it("offers nothing after a flag that takes any value, so the shell completes a file", () => {
    expect(offered(["--cwd"], "")).toEqual([]);
  });

  it("holds exactly the commands `nextly commands --json` lists outside a project", async () => {
    const list = await assembleOperationList({ core: CORE_OPERATIONS });
    const document = catalogueDocument({
      version: "0.0.0",
      scope: { kind: "outside-project", folder: "/" },
      operations: list.operations,
      hand: programCommands(program)?.hand ?? [],
    });
    const listed = document.commands.map(entry => entry.command.join(" "));
    /** Each command the tree offers that runs: a shown node with no shown node under it. */
    const leaves = (node: CompletionNode, before: string[]): string[] =>
      node.children
        .filter(child => !child.hidden)
        .flatMap(child => {
          const words = [...before, child.name];
          const under = leaves(child, words);
          return under.length > 0 ? under : [words.join(" ")];
        });
    expect(leaves(tree, []).sort()).toEqual([...listed].sort());
    expect(listed).toContain("completion");
  });
});

/** A small tree: a group with a hidden old name, flags with and without values. */
const SMALL: CompletionNode = {
  name: "nextly",
  aliases: [],
  hidden: false,
  summary: "",
  flags: [
    {
      names: ["-q", "--quiet"],
      summary: "Quiet",
      value: "none",
      choices: [],
    },
  ],
  argumentValues: [],
  children: [
    {
      name: "widgets",
      aliases: ["widget"],
      hidden: false,
      summary: "Widgets",
      flags: [],
      argumentValues: [],
      children: [
        {
          name: "new",
          aliases: [],
          hidden: false,
          summary: "Make a widget",
          flags: [
            {
              names: ["--kind"],
              summary: "Its kind",
              value: "required",
              choices: ["chart"],
            },
          ],
          argumentValues: [],
          children: [],
        },
      ],
    },
    {
      name: "widget:new",
      aliases: [],
      hidden: true,
      summary: "The old name",
      flags: [
        {
          names: ["--kind"],
          summary: "Its kind",
          value: "required",
          choices: ["chart"],
        },
      ],
      argumentValues: [],
      children: [],
    },
    {
      name: "evil",
      aliases: [],
      hidden: false,
      summary: "Line one\nline two\u001b[31m red\tand a tab",
      flags: [],
      argumentValues: [["ok", "$(touch pwned)", "a b", "`id`", "fine-2"]],
      children: [],
    },
  ],
};

describe("completion answers on a small tree", () => {
  it("never offers a hidden command, yet follows it when typed", () => {
    expect(offered([], "wid", SMALL)).toEqual(["widgets"]);
    expect(offered(["widget:new"], "--k", SMALL)).toEqual(["--kind"]);
  });

  it("offers a group's other name only where no name matches", () => {
    expect(offered([], "widget", SMALL)).toEqual(["widgets"]);
  });

  it("offers nothing after `--`, where a command would come otherwise", () => {
    // Under a group, so what `--` stops is visible: without it, the group's verbs.
    expect(offered(["widgets"], "", SMALL)).toEqual(["new"]);
    expect(offered(["widgets", "--"], "", SMALL)).toEqual([]);
    expect(offered(["--"], "--q", SMALL)).toEqual([]);
  });

  it("offers a flag's value choices after the flag, then commands again", () => {
    expect(offered(["widgets", "new", "--kind"], "", SMALL)).toEqual(["chart"]);
  });

  it("never offers a word a shell could read as more than a word", () => {
    expect(offered(["evil"], "", SMALL)).toEqual(["fine-2", "ok"]);
  });

  it("gives a description as one plain line, with no control character", () => {
    const [evil] = completionAnswers(SMALL, { words: [], current: "ev" });
    expect(evil.description).toBe("Line one line two [31m red and a tab");
    expect(answerLines("zsh", [evil])).toEqual([
      "evil\tLine one line two [31m red and a tab",
    ]);
    expect(answerLines("bash", [evil])).toEqual(["evil"]);
  });
});
