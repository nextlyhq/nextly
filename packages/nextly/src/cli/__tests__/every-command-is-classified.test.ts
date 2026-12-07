/**
 * Every command the program registers is classified for the local owner rule: setup or project
 * work, which runs before any administrator exists and acts as no one, or work that acts as a
 * person. The walk reads the program as a shell gets it, so a new command fails here until it is
 * placed, and cannot skip the rule unseen.
 *
 * What would separate this from a plausibly broken classification: a command left out (the walk
 * finds it), a stale name kept after its command went (it must name a command), a walk that never
 * reaches subcommands (`media orphans` must be among them), and setup commands quietly made to
 * act as a person, or data commands quietly let run as no one (both pinned below).
 */
import { describe, expect, it } from "vitest";

import { COMMAND_NEEDS } from "../local-owner/command-needs";
import { COMMAND_KINDS, commandWords, kindOf } from "../local-owner/setup-only";
import { createProgram } from "../program";

import { commandAt, commandPaths } from "./helpers/answer-only-invocations";

const program = createProgram();
const paths = commandPaths(program).map(path => path.join(" "));

describe("the local owner rule's classification", () => {
  it("names every command the program registers, and nothing else", () => {
    expect(paths).toContain("media orphans");
    expect(paths.filter(name => !Object.hasOwn(COMMAND_KINDS, name))).toEqual(
      []
    );
    expect(
      Object.keys(COMMAND_KINDS).filter(name => !paths.includes(name))
    ).toEqual([]);
  });

  it("reads each running command by the words that name it", () => {
    for (const name of paths) {
      expect(commandWords(commandAt(program, name.split(" ")))).toBe(name);
    }
  });

  it("acts as a person for the commands that work on the site's data", () => {
    expect(paths.filter(name => kindOf(name) === "person").sort()).toEqual(
      [
        "events abandon",
        "events report",
        "i18n:restore",
        "media orphans",
        "media reindex-usage",
        "media remove-sizes",
        "webhooks:prune",
        "workflow:move-stranded",
        "workflow:stranded",
      ].sort()
    );
  });

  it("lets setup work run before any administrator exists", () => {
    for (const name of [
      "migrate",
      "migrate:status",
      "db:sync",
      "build",
      "init",
      "users:create-admin",
      "setup-token",
      "whoami",
    ]) {
      expect(kindOf(name), name).toBe("setup");
    }
  });

  it("takes a command it does not know to need a person", () => {
    expect(kindOf("trash restore")).toBe("person");
  });

  it("says what each command acting as a person needs it to hold, and nothing of setup work", () => {
    expect(Object.keys(COMMAND_NEEDS).sort()).toEqual(
      paths.filter(name => kindOf(name) === "person").sort()
    );
    const none = { singles: new Set<string>(), fieldGroups: new Set<string>() };
    // A command that deletes or rewrites data needs a permission of its own; the workflow
    // commands judge each collection and Single themselves.
    for (const [name, needs] of Object.entries(COMMAND_NEEDS)) {
      if (name.startsWith("workflow:")) continue;
      expect(needs({ collection: "posts" }, none), name).not.toEqual([]);
    }
    // A restore is an update of the entity it restores into, of the kind it names.
    expect(
      COMMAND_NEEDS["i18n:restore"]?.(
        { collection: "home" },
        {
          singles: new Set(["home"]),
          fieldGroups: new Set(),
        }
      )
    ).toEqual([
      {
        kind: "entity",
        action: "update",
        entity: { kind: "single", slug: "home" },
      },
    ]);
  });
});
