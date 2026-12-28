/**
 * Which words typed after `nextly` may be a collection's own command, and so load the project's
 * configuration: a first word no command has, or one after `content`, inside a project. Decided by
 * the program's own parsing, before any action, with nothing more loaded than the program itself.
 *
 * What would separate a correct answer from a plausible broken one: reading the first argument
 * rather than the first operand (`--cwd <folder> posts`, and `--help posts`, which asks for the
 * program's help); taking a misspelt word under a group of core's for a collection; and a decision
 * that itself loads the configuration's loader into every `--help`.
 */
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { CommanderError, type Command } from "commander";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { createProgram } from "../program";
import { projectWordsTyped } from "../unknown-command-help";

import { runtimeImportsOf } from "./helpers/runtime-imports";

let scratch: string;
let project: string;
let outside: string;

beforeAll(() => {
  scratch = mkdtempSync(join(tmpdir(), "nextly-words-"));
  project = join(scratch, "project");
  outside = join(scratch, "outside");
  mkdirSync(join(project, "src"), { recursive: true });
  mkdirSync(outside);
  // In the second folder searched, so finding it is the loader's own search and no copy of it.
  writeFileSync(join(project, "src", "nextly.config.mjs"), "export default {}");
});

afterAll(() => {
  rmSync(scratch, { recursive: true, force: true });
});

/** The program, throwing where Commander would exit, and printing nothing. */
function quietProgram(): Command {
  return createProgram()
    .exitOverride()
    .configureOutput({ writeOut: () => {}, writeErr: () => {} });
}

const typedIn = (folder: string, words: readonly string[]) =>
  projectWordsTyped(quietProgram(), ["--cwd", folder, ...words]);

describe("the words a project's configuration is loaded for", () => {
  it.each([
    [["posts", "list"], ["posts"]],
    [["posts", "--help"], ["posts"]],
    [["--verbose", "posts", "get", "1"], ["posts"]],
    [["posts", "list", "--site", "live"], ["posts"]],
    [
      ["content", "posts", "list"],
      ["content", "posts"],
    ],
    [["help", "posts"], ["posts"]],
    [["help", "posts", "list"], ["posts"]],
  ])("are those of nextly %j", (words, typed) => {
    expect(typedIn(project, words)).toEqual(typed);
    // The same words name nothing to load where there is no configuration.
    expect(typedIn(outside, words)).toBeUndefined();
  });

  it.each([
    [[]],
    [["--help"]],
    [["--help", "posts"]],
    [["help"]],
    [["help", "migrate:status"]],
    [["help", "sync"]],
    // The help command answers for `content` here, and reads no word after it.
    [["help", "content", "posts"]],
    [["migrate:status"]],
    // An alias, and a group's singular, are core's words too.
    [["sync"]],
    [["site", "list"]],
    // A word unknown under a group of core's is that group's to refuse.
    [["plugins", "posts"]],
    [["content"]],
    [["content", "--help"]],
    [["content", "list", "--collection", "posts"]],
    [["--no-such-flag", "posts"]],
  ])("are none of nextly %j", words => {
    expect(typedIn(project, words)).toBeUndefined();
  });

  it("are those of a run that names its configuration, wherever it is", () => {
    expect(typedIn(outside, ["--config", "site.config.ts", "posts"])).toEqual([
      "posts",
    ]);
  });

  it("are not asked for where the version is, which ends the run", () => {
    let ended: unknown;
    try {
      typedIn(project, ["posts", "--version"]);
    } catch (error) {
      ended = error;
    }
    expect(ended).toBeInstanceOf(CommanderError);
    expect(ended).toMatchObject({ code: "commander.version", exitCode: 0 });
  });
});

describe("what a run loads before its words are known", () => {
  it("holds neither the project's commands nor what loads a configuration", async () => {
    const { modules } = await runtimeImportsOf("cli/run.ts");
    // The walk reached the program and the module that decides.
    expect(modules).toEqual(
      expect.arrayContaining(["cli/program.ts", "cli/unknown-command-help.ts"])
    );
    const late = [
      "cli/project-commands.ts",
      "cli/utils/config-loader.ts",
      "operations/run/cli.ts",
    ];
    expect(late.filter(each => modules.includes(each))).toEqual([]);
    // The control: they are what the project's commands load.
    const loaded = await runtimeImportsOf("cli/project-commands.ts", {
      followDynamic: true,
    });
    expect(loaded.modules).toContain("cli/utils/config-loader.ts");
  });
});
