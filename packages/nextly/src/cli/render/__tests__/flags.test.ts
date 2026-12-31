/**
 * A built command's flags come from its operation's declaration, each with one meaning on every
 * command that takes it: `--dry-run`, `--no-wait`, `--fields` on every list and get, `--limit`,
 * `--after` and `--all` on every list, `--locale` where the operation declares content, and
 * `--reveal` where it declares a secret. An old name takes what its command takes.
 *
 * What would separate a correct builder from a plausible broken one: a flag added to every
 * command, so a command whose operation never reads it accepts it and ignores it (`--reveal` on a
 * command with no secret is the case that matters); a flag keyed on the old name's words rather
 * than the operation's; a flag spelled or described differently on two commands; `--limit`
 * accepting what is not a whole number from 1; `--yes` on a command with nothing to answer on a
 * live site; and `--sudo`, `--accept` or `--force` on a built
 * command. No core operation declares content today, so `--locale` is shown on a fixture.
 */
import { Command, CommanderError, type Option } from "commander";
import { describe, expect, it } from "vitest";

import { DRY_RUN_HELP } from "../../dry-run";
import {
  addOperationCommands,
  type BuiltOperation,
  type OperationRunner,
} from "../build";
import { mayRefuseForProductionStamp } from "../../../domains/agent-access/policy/policy";
import { FLAG_HELP } from "../flags";
import { SITE_HELP } from "../site-flag";

/** An operation with `words`, declaring nothing that adds a flag unless `more` does. */
function op(
  words: string[],
  more: Partial<BuiltOperation> = {}
): BuiltOperation {
  return {
    id: words.join("."),
    version: 1,
    command: words,
    summary: `Run ${words.join(" ")}`,
    doors: ["local"],
    exitCodes: [],
    dryRun: false,
    long: false,
    ...more,
  };
}

const LIST = op(["widgets", "list"]);
const GET = op(["widgets", "get"]);
const PLAIN = op(["widgets", "sync"]);
const PRUNE = op(["widgets", "prune"], { dryRun: true });
const IMPORT = op(["widgets", "import"], { long: true });
const TOKEN = op(["setup", "token"], {
  printsSecret: true,
  aliases: [
    {
      command: ["setup-token"],
      addedIn: "0.0.2-alpha.90",
      removableFrom: "0.1.0",
    },
  ],
});
const ENTRIES = op(["entries", "list"], { content: "read" });
/** A critical run on this machine, which a database stamped production refuses without leave. */
const PURGE = op(["widgets", "purge"], { level: "critical" });
/** A run that removes data, which a database stamped production refuses without leave. */
const WIPE = op(["widgets", "wipe"], {
  level: "change",
  effects: {
    destroys: true,
    idempotent: true,
    outside: false,
    spendsAi: false,
  },
});
/** A change a rule can raise to critical. */
const RAISED = op(["widgets", "rename"], {
  level: "change",
  raise: [{ when: "always", level: "critical", applies: () => true }],
});
/** A critical run reached only through a site's command door, which reads no stamp. */
const SITE_PURGE = op(["widgets", "erase"], {
  level: "critical",
  doors: ["site"],
});
const EVERY = [
  LIST,
  GET,
  PLAIN,
  PRUNE,
  IMPORT,
  TOKEN,
  ENTRIES,
  PURGE,
  SITE_PURGE,
];

/** A program that throws rather than exits, its output kept from the test's. */
function bareProgram(): Command {
  return new Command()
    .name("nextly")
    .exitOverride()
    .configureOutput({ writeOut: () => {}, writeErr: () => {} });
}

/** A program with `operations` built onto it, and the options each run was given. */
function built(operations: BuiltOperation[]) {
  const program = bareProgram();
  const given: Record<string, unknown>[] = [];
  const run: OperationRunner<BuiltOperation> = (_operation, command) => {
    given.push(command.opts());
  };
  addOperationCommands(program, operations, () => Promise.resolve(run));
  return { program, given };
}

/** The command `words` reach from `program`; a path that reaches none fails the test. */
function at(program: Command, words: readonly string[]): Command {
  let command: Command | undefined = program;
  for (const word of words) {
    command = command?.commands.find(
      child => child.name() === word || child.aliases().includes(word)
    );
  }
  if (command === undefined)
    throw new Error(`nothing answers to ${words.join(" ")}`);
  return command;
}

/**
 * The long flags `command` shows, in the order it declares them, but `--site`, which every built
 * command takes whatever its operation declares (`site-flag.test.ts`).
 */
function flagsOf(command: Command): (string | undefined)[] {
  return command.options
    .map(option => option.long)
    .filter(flag => flag !== "--site");
}

describe("a built command's flags", () => {
  it("are the paging flags and --fields on a list", () => {
    const { program } = built([LIST]);
    expect(flagsOf(at(program, ["widgets", "list"]))).toEqual([
      "--json",
      "--fields",
      "--limit",
      "--after",
      "--all",
    ]);
  });

  it("are --fields alone on a get", () => {
    const { program } = built([GET]);
    expect(flagsOf(at(program, ["widgets", "get"]))).toEqual([
      "--json",
      "--fields",
    ]);
  });

  it("are --json alone on an operation that declares nothing a flag is for", () => {
    const { program } = built([PLAIN]);
    expect(flagsOf(at(program, ["widgets", "sync"]))).toEqual(["--json"]);
  });

  it("include --dry-run where a dry run returns the plan, and --no-wait on a long run", () => {
    const { program } = built([PRUNE, IMPORT]);
    expect(flagsOf(at(program, ["widgets", "prune"]))).toEqual([
      "--json",
      "--dry-run",
    ]);
    expect(flagsOf(at(program, ["widgets", "import"]))).toEqual([
      "--json",
      "--no-wait",
    ]);
  });

  it("include --no-wait where a short run can be held for a person's approval on a live site", () => {
    const SITE_READ = op(["widgets", "peek"], {
      level: "read",
      doors: ["site"],
    });
    const SITE_CHANGE = op(["widgets", "tidy"], {
      level: "change",
      doors: ["local", "site"],
    });
    // A read a rule can raise: the level its input reaches is what the site weighs.
    const SITE_RAISED = op(["widgets", "export"], {
      level: "read",
      doors: ["site"],
      raise: [{ when: "always", level: "critical", applies: () => true }],
    });
    const { program } = built([
      SITE_PURGE,
      SITE_CHANGE,
      SITE_RAISED,
      SITE_READ,
      PURGE,
    ]);
    expect(flagsOf(at(program, ["widgets", "erase"]))).toContain("--no-wait");
    expect(flagsOf(at(program, ["widgets", "tidy"]))).toContain("--no-wait");
    expect(flagsOf(at(program, ["widgets", "export"]))).toContain("--no-wait");
    // A read is never held, and a run only on this machine never reaches the approval page.
    expect(flagsOf(at(program, ["widgets", "peek"]))).not.toContain(
      "--no-wait"
    );
    expect(flagsOf(at(program, ["widgets", "purge"]))).not.toContain(
      "--no-wait"
    );
  });

  it("include --locale where the operation declares content", () => {
    const { program } = built([ENTRIES, LIST]);
    expect(flagsOf(at(program, ["entries", "list"]))).toContain("--locale");
    expect(flagsOf(at(program, ["widgets", "list"]))).not.toContain("--locale");
  });

  it("include --reveal where the operation can print a secret, under its old name too", () => {
    const { program } = built([TOKEN]);
    expect(flagsOf(at(program, ["setup", "token"]))).toEqual([
      "--json",
      "--reveal",
    ]);
    expect(flagsOf(at(program, ["setup-token"]))).toEqual([
      "--json",
      "--reveal",
    ]);
  });
});

describe("--production-database", () => {
  it("is on a run this machine's door can refuse for a production stamp, and on no other", () => {
    const { program } = built([PURGE, WIPE, RAISED, SITE_PURGE, PLAIN, LIST]);
    const has = (words: string[]) =>
      flagsOf(at(program, words)).includes("--production-database");
    expect(has(["widgets", "purge"])).toBe(true);
    expect(has(["widgets", "wipe"])).toBe(true);
    expect(has(["widgets", "rename"])).toBe(true);
    expect(has(["widgets", "erase"])).toBe(false);
    expect(has(["widgets", "sync"])).toBe(false);
    expect(has(["widgets", "list"])).toBe(false);
  });

  it("is offered exactly where the approval policy says a run may be refused for the stamp", () => {
    const every = [PURGE, WIPE, RAISED, SITE_PURGE, PLAIN, LIST];
    const { program } = built(every);
    const offered = every.map(operation =>
      flagsOf(at(program, operation.command)).includes("--production-database")
    );
    expect(offered).toEqual(every.map(mayRefuseForProductionStamp));
    // The critical and the destroying command are offered it, the plain write isn't.
    expect(offered).toEqual([true, true, true, false, false, false]);
  });

  it("reaches the run as this one run's leave", async () => {
    const { program, given } = built([PURGE]);
    await program.parseAsync(["widgets", "purge", "--production-database"], {
      from: "user",
    });
    await program.parseAsync(["widgets", "purge"], { from: "user" });
    expect(given).toEqual([{ productionDatabase: true }, {}]);
  });
});

describe("--yes", () => {
  /** A change through a live site's door: a person's run of it is asked about at their terminal. */
  const SITE_CHANGE = op(["widgets", "tidy"], {
    level: "change",
    doors: ["local", "site"],
  });
  /** A read through a live site's door: nothing is asked, so nothing is answered. */
  const SITE_READ = op(["widgets", "peek"], { level: "read", doors: ["site"] });

  it("is on a command whose run may write on a live site, and on no other", () => {
    const { program } = built([
      SITE_CHANGE,
      SITE_PURGE,
      SITE_READ,
      PURGE,
      LIST,
    ]);
    const has = (words: string[]) =>
      flagsOf(at(program, words)).includes("--yes");
    expect(has(["widgets", "tidy"])).toBe(true);
    expect(has(["widgets", "erase"])).toBe(true);
    // A read on a site, a write only on this machine, and a plain list ask nothing on a site.
    expect(has(["widgets", "peek"])).toBe(false);
    expect(has(["widgets", "purge"])).toBe(false);
    expect(has(["widgets", "list"])).toBe(false);
  });

  it("is refused as unknown on a command that can't write, not taken and ignored", async () => {
    const { program, given } = built([SITE_CHANGE, SITE_READ]);
    await expect(
      program.parseAsync(["widgets", "peek", "--yes"], { from: "user" })
    ).rejects.toMatchObject({ code: "commander.unknownOption" });
    expect(given).toEqual([]);

    // The control: the same flag reaches the run of a command that can write on a site.
    await program.parseAsync(["widgets", "tidy", "--yes"], { from: "user" });
    expect(given).toEqual([{ wait: true, yes: true }]);
  });
});

describe("a flag the operation does not declare", () => {
  it("is refused as unknown, not taken and ignored", async () => {
    const { program, given } = built([TOKEN, PLAIN]);
    await expect(
      program.parseAsync(["widgets", "sync", "--reveal"], { from: "user" })
    ).rejects.toMatchObject({ code: "commander.unknownOption" });
    expect(given).toEqual([]);

    // The control: the same flag runs where the operation declares it.
    await program.parseAsync(["setup", "token", "--reveal"], { from: "user" });
    expect(given).toEqual([{ reveal: true }]);
  });
});

describe("--limit", () => {
  it("is read as a whole number", async () => {
    const { program, given } = built([LIST]);
    await program.parseAsync(["widgets", "list", "--limit", "20"], {
      from: "user",
    });
    expect(given).toEqual([{ limit: 20 }]);
  });

  it.each(["0", "-1", "2.5", "ten", "1e3"])(
    "refuses %s before the run",
    async value => {
      const { program, given } = built([LIST]);
      const parsed = program.parseAsync(["widgets", "list", "--limit", value], {
        from: "user",
      });
      await expect(parsed).rejects.toBeInstanceOf(CommanderError);
      await expect(parsed).rejects.toMatchObject({
        code: "commander.invalidArgument",
      });
      expect(given).toEqual([]);
    }
  );
});

describe("the vocabulary over every built command", () => {
  /** Every option of every command under `parent`, by flag. */
  function optionsUnder(parent: Command): Option[] {
    return parent.commands.flatMap(command => [
      ...command.options,
      ...optionsUnder(command),
    ]);
  }

  it("gives each flag one help line wherever it appears", () => {
    const { program } = built(EVERY);
    const meanings = new Map<string, Set<string>>();
    for (const option of optionsUnder(program)) {
      const flag = option.long ?? option.flags;
      meanings.set(
        flag,
        (meanings.get(flag) ?? new Set()).add(option.description)
      );
    }
    expect(
      Object.fromEntries([...meanings].map(([f, d]) => [f, [...d]]))
    ).toEqual({
      "--json": [FLAG_HELP.json],
      "--fields": [FLAG_HELP.fields],
      "--limit": [FLAG_HELP.limit],
      "--after": [FLAG_HELP.after],
      "--all": [FLAG_HELP.all],
      "--dry-run": [DRY_RUN_HELP],
      "--no-wait": [FLAG_HELP.noWait],
      "--reveal": [FLAG_HELP.reveal],
      "--locale": [FLAG_HELP.locale],
      "--production-database": [FLAG_HELP.productionDatabase],
      "--yes": [FLAG_HELP.yes],
      "--site": [SITE_HELP],
    });
  });

  it("holds no --sudo, --accept or --force", () => {
    const { program } = built(EVERY);
    const flags = [...optionsUnder(program), ...program.options].flatMap(
      option => [option.long, option.short]
    );
    expect(flags).not.toContain("--sudo");
    expect(flags).not.toContain("--accept");
    expect(flags).not.toContain("--force");
    expect(flags).not.toContain("-f");
  });
});
