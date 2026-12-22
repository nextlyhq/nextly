/**
 * Every command the program registers by hand is classified for the local owner rule: setup or project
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
import {
  beginLocalOwnerRun,
  COMMAND_KINDS,
  commandWords,
  kindOf,
  runToHold,
} from "../local-owner/setup-only";
import { createProgram } from "../program";

import {
  commandAt,
  handRegisteredPaths,
} from "./helpers/answer-only-invocations";

const program = createProgram();

/**
 * Every command the program registers by hand, by the words that name it. One built from the
 * operation list takes its kind from its operation's declaration, which `cli-runner.test.ts` holds
 * to the rule, so it is not named in the table.
 */
const paths = handRegisteredPaths(program).map(path => path.join(" "));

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
        "ai setup",
        "ai status",
        "ai test",
        "events abandon",
        "events report",
        "i18n:restore",
        "media make-thumbnails",
        "media orphans",
        "media reindex-usage",
        "media remove-sizes",
        "trash empty",
        "trash list",
        "trash restore",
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
      "setup token",
    ]) {
      expect(kindOf(name), name).toBe("setup");
    }
  });

  it("takes a command it does not know to need a person", () => {
    expect(kindOf("reports export")).toBe("person");
  });

  it("says what each command acting as a person needs it to hold, and nothing of setup work", () => {
    expect(Object.keys(COMMAND_NEEDS).sort()).toEqual(
      paths.filter(name => kindOf(name) === "person").sort()
    );
    // A command that deletes or rewrites data needs a permission of its own; the workflow and
    // trash commands judge each collection and Single themselves, and the ai commands are judged
    // by core's AI status and the AI package's own operations, with the permission it names.
    for (const [name, needs] of Object.entries(COMMAND_NEEDS)) {
      if (
        name.startsWith("workflow:") ||
        name.startsWith("trash ") ||
        name.startsWith("ai ")
      ) {
        continue;
      }
      expect(needs({ collection: "posts" }, {}), name).not.toEqual([]);
    }
  });

  it("holds a restore to the entity the command chose, whatever the slug's spelling suggests", () => {
    const restore = COMMAND_NEEDS["i18n:restore"];
    // The command's own choice, a Builder field group named like a collection, decides.
    expect(
      restore?.(
        { collection: "hero" },
        { target: { kind: "fieldGroup", slug: "hero" } }
      )
    ).toEqual([
      {
        kind: "system",
        anyOf: [{ action: "update", resource: "settings" }],
      },
    ]);
    // In the language `--locale` names; without one the command judges the archive's own languages
    // before it writes, so the gate asks nothing a broader guess would refuse.
    expect(
      restore?.(
        { collection: "home", locale: "fr" },
        { target: { kind: "single", slug: "home" } }
      )
    ).toEqual([
      {
        kind: "entity",
        action: "update",
        entity: { kind: "single", slug: "home" },
        languages: "fr",
      },
    ]);
    expect(
      restore?.(
        { collection: "home" },
        { target: { kind: "single", slug: "home" } }
      )
    ).toEqual([]);
    // A restore that connects before naming its entity is held to the structure permission,
    // never let through on a guess.
    expect(restore?.({ collection: "posts" }, {})).toEqual([
      {
        kind: "system",
        anyOf: [{ action: "update", resource: "settings" }],
      },
    ]);
  });

  it("runs as a super-admin alone the setup work that drops or rewrites data or accounts", () => {
    expect(paths.filter(name => kindOf(name) === "super-admin").sort()).toEqual(
      [
        "i18n:convert-zoned-dates",
        "migrate:down",
        "migrate:fresh",
        "permissions:cleanup",
        "prune",
        "users:clear-plaintext-passwords",
      ].sort()
    );
    // `nextly whoami` resolves the person itself, so it can name and replace a choice that can no
    // longer act; every other command meets the gate.
    expect(paths.filter(name => kindOf(name) === "self")).toEqual(["whoami"]);
  });

  it("holds every command to the gate but whoami", () => {
    for (const name of paths) {
      beginLocalOwnerRun(commandAt(program, name.split(" ")), {});
      expect(runToHold() === undefined, name).toBe(name === "whoami");
    }
  });
});
