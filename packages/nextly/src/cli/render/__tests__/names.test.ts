/**
 * The command grammar: `nextly <noun> <verb>`, a few words that stand alone,
 * plural group nouns with their singulars, mass nouns and exempt groups without,
 * and one verb list.
 *
 * Core's list holds no operation yet, so the walk over it would pass on any rule
 * by absence. What would separate a correct grammar from a plausible broken one
 * is shown on fixed cases instead: a bare word that is not a top-level verb, a
 * top-level verb used as a group, a singular group noun, a group no table
 * knows, a synonym of a listed verb, a `repair` or `setup` target read as a
 * verb, and a plugin's own noun refused by core's table. Every command the
 * design draws is accepted, so a rule narrower than the design shows here. The
 * verb list is pinned to the agreed table, so adding a verb is a decision this
 * file has to record.
 */
import { describe, expect, it } from "vitest";

import type {
  OperationDefinition,
  OperationSource,
} from "../../../operations/definition";
import { CORE_OPERATIONS } from "../../../operations/core";
import { COMMAND_VERBS } from "../../../operations/tool-names";
import {
  DISCOVERY_COMMANDS,
  MASS_NOUNS,
  TOP_LEVEL_VERBS,
  commandNameProblems,
  isCoreNoun,
  singularAliasOf,
} from "../names";

const CORE: OperationSource = { kind: "core" };
const SEO_PLUGIN: OperationSource = { kind: "plugin", name: "seo" };

/** The problems `command` has, declared by `source`. */
function problemsOf(command: string[], source: OperationSource = CORE) {
  return commandNameProblems({ command, source });
}

/** Each operation in `operations` whose words break the grammar, by ID. */
function grammarProblemsOf(
  operations: readonly Pick<OperationDefinition, "id" | "command" | "source">[]
): Record<string, string[]> {
  return Object.fromEntries(
    operations
      .map(op => [op.id, commandNameProblems(op)] as const)
      .filter(([, problems]) => problems.length > 0)
  );
}

describe("every operation on core's list", () => {
  it("follows the grammar", () => {
    expect(grammarProblemsOf(CORE_OPERATIONS)).toEqual({});
  });

  it("would name one that does not, so the walk above is not empty by accident", () => {
    const wrong = {
      id: "posts.make",
      command: ["posts", "make"],
      source: CORE,
    };
    expect(grammarProblemsOf([...CORE_OPERATIONS, wrong])).toEqual({
      "posts.make": [
        'its group noun "posts" is neither a mass noun, an exempt group nor a core plural group with its singular',
        'its verb "make" is not on the verb list',
      ],
    });
  });
});

describe("the grammar accepts", () => {
  it.each([
    [["migrate"]],
    [["add"]],
    [["commands"]],
    [["completion"]],
    [["migrations", "create"]],
    [["schema", "print"]],
    [["db", "reset"]],
    [["media", "move-storage"]],
    [["repair", "plaintext-passwords"]],
    [["content", "list"]],
    [["types", "generate"]],
    [["whoami"]],
    [["undo"]],
    [["setup", "token"]],
    [["plugins", "info"]],
    [["plugins", "search"]],
    [["keys", "revoke"]],
    [["media", "upload"]],
    [["backups", "verify"]],
    [["backups", "download"]],
    [["data", "push"]],
    [["data", "copy"]],
    [["data", "undo"]],
    [["trash", "empty"]],
    [["settings", "set"]],
    [["agents", "permissions"]],
    [["approvals", "approve"]],
    [["approvals", "reject"]],
    [["jobs", "resume"]],
    [["telemetry", "enable"]],
    [["telemetry", "disable"]],
    [["email", "test"]],
    [["email", "templates", "list"]],
  ])("nextly %j from core", command => {
    expect(problemsOf(command)).toEqual([]);
  });

  it.each([
    [["seo", "audit"]],
    [["seo", "redirects", "import"]],
    [["forms", "submissions", "export"]],
  ])("nextly %j from a plugin, under its own noun", command => {
    expect(problemsOf(command, SEO_PLUGIN)).toEqual([]);
  });
});

describe("the grammar refuses", () => {
  it("a bare word that is not a top-level verb or a discovery command", () => {
    expect(problemsOf(["status"])).toEqual([
      '"nextly status" is one word, and only the top-level verbs and discovery commands stand alone',
    ]);
  });

  it("a top-level verb used as a group", () => {
    expect(problemsOf(["migrate", "status"])).toEqual([
      '"migrate" stands alone as a command, so it cannot lead a group',
    ]);
  });

  it("a singular group noun, naming its plural", () => {
    expect(problemsOf(["migration", "create"])).toEqual([
      'its group noun "migration" is the singular of "migrations"; name the plural group',
    ]);
  });

  it("a core group no table knows", () => {
    expect(problemsOf(["seo", "audit"])).toEqual([
      'its group noun "seo" is neither a mass noun, an exempt group nor a core plural group with its singular',
    ]);
  });

  it("a synonym of a listed verb, on core and on a plugin", () => {
    expect(problemsOf(["migrations", "make"])).toEqual([
      'its verb "make" is not on the verb list',
    ]);
    expect(problemsOf(["seo", "audt"], SEO_PLUGIN)).toEqual([
      'its verb "audt" is not on the verb list',
    ]);
  });

  it("a non-verb last word everywhere except the repair and setup groups", () => {
    expect(problemsOf(["repair", "columns"])).toEqual([]);
    expect(problemsOf(["setup", "token"])).toEqual([]);
    expect(problemsOf(["schema", "columns"])).toEqual([
      'its verb "columns" is not on the verb list',
    ]);
    expect(problemsOf(["email", "token"])).toEqual([
      'its verb "token" is not on the verb list',
    ]);
  });

  it("a sub-noun's last word that is not a verb", () => {
    expect(problemsOf(["email", "templates", "lists"])).toEqual([
      'its verb "lists" is not on the verb list',
    ]);
  });

  it("a stand-alone word used as a group, for the new top-level verbs too", () => {
    expect(problemsOf(["whoami", "list"])).toEqual([
      '"whoami" stands alone as a command, so it cannot lead a group',
    ]);
  });
});

describe("the plural groups' singulars", () => {
  it("are what a plural group also answers to, and only a plural group", () => {
    expect(singularAliasOf("agents")).toBe("agent");
    expect(singularAliasOf("migrations")).toBe("migration");
    expect(singularAliasOf("schema")).toBeUndefined();
    expect(singularAliasOf("repair")).toBeUndefined();
    expect(singularAliasOf("agent")).toBeUndefined();
    expect(singularAliasOf("constructor")).toBeUndefined();
  });

  it("never shadow a word that already means something else", () => {
    const taken = new Set([
      ...TOP_LEVEL_VERBS,
      ...DISCOVERY_COMMANDS,
      ...MASS_NOUNS,
      "repair",
      "setup",
      "content",
    ]);
    const plurals = [
      "agents",
      "approvals",
      "backups",
      "events",
      "jobs",
      "keys",
      "migrations",
      "plugins",
      "releases",
      "roles",
      "sites",
      "translations",
      "types",
      "users",
      "webhooks",
      "widgets",
      "workflows",
    ];
    const clashes = plurals
      .map(plural => [plural, singularAliasOf(plural)] as const)
      .filter(
        ([plural, singular]) =>
          singular === undefined ||
          singular === plural ||
          taken.has(singular) ||
          plurals.includes(singular)
      );
    expect(clashes).toEqual([]);
  });
});

describe("the versions group and the version command", () => {
  it("gives versions no singular, so no group answers to version", () => {
    // `nextly version` prints the CLI's version, as in every comparable CLI,
    // rather than opening entry history as the plural rule would make it.
    expect(singularAliasOf("versions")).toBeUndefined();
    expect(DISCOVERY_COMMANDS).toContain("version");
  });

  it("keeps versions a core plural group and version a word that stands alone", () => {
    expect(problemsOf(["versions", "list"])).toEqual([]);
    expect(problemsOf(["version"])).toEqual([]);
    expect(problemsOf(["version", "list"])).toEqual([
      '"version" stands alone as a command, so it cannot lead a group',
    ]);
    expect(isCoreNoun("versions")).toBe(true);
    expect(isCoreNoun("version")).toBe(true);
  });
});

describe("the word lists", () => {
  it("are frozen", () => {
    for (const list of [
      TOP_LEVEL_VERBS,
      DISCOVERY_COMMANDS,
      MASS_NOUNS,
      COMMAND_VERBS,
    ]) {
      expect(Object.isFrozen(list)).toBe(true);
    }
  });

  it("hold the agreed verbs, one for each kind of action", () => {
    expect([...COMMAND_VERBS]).toEqual([
      // reading many, reading one
      "list",
      "get",
      "describe",
      // records
      "create",
      "update",
      "delete",
      // content and releases
      "publish",
      "unpublish",
      // a starting file written into the project
      "new",
      // a part put into or taken out of the project
      "add",
      "remove",
      // people
      "invite",
      "deactivate",
      // files in and out
      "import",
      "export",
      // a version or archived data put back
      "restore",
      // jobs
      "run",
      "retry",
      "cancel",
      // comparing and verdicts
      "check",
      "status",
      "diff",
      // derived files
      "generate",
      // the named one-off actions
      "print",
      "pull",
      "prune",
      "sync",
      "reset",
      "test",
      "redeliver",
      "purge",
      "schedule",
      "move",
      "abandon",
      "stranded",
      "waiting",
      "audit",
      "reindex",
      "orphans",
      "baseline",
      "resolve",
      "down",
      "snapshot",
      "move-storage",
      "setup",
      // the named actions the command design draws for its groups
      "info",
      "search",
      "revoke",
      "upload",
      "verify",
      "download",
      "push",
      "copy",
      "undo",
      "empty",
      "set",
      "permissions",
      "approve",
      "reject",
      "resume",
      "enable",
      "disable",
      "request",
    ]);
  });
});
