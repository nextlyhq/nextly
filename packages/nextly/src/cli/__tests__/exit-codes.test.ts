/**
 * Every command's `--help` ends by saying what its exit status means: the
 * codes every command shares, then the codes that command adds. `nextly
 * --help` ends with the shared codes, which every command it lists ends with
 * too. The commands
 * are read from the program's own list, so a command is covered by being
 * defined.
 *
 * The expected lines are written out here rather than built by the module that
 * writes them, so a block that drops or garbles a line cannot agree with
 * itself. Where a command's run is cheap in-process, its codes are pinned too.
 */
import type { Command } from "commander";
import { describe, expect, it } from "vitest";

import { SHARED_EXIT_CODES } from "../../operations/definition";
import { COMPONENT_MAP_CHECK_EXIT } from "../commands/component-map-check-command";
import { MIGRATE_UNFINISHED_EXIT } from "../commands/migrate/unfinished-exit";
import { COMMAND_EXIT_CODES } from "../exit-codes";
import { createProgram } from "../program";

import {
  commandAt,
  handRegisteredPaths,
} from "./helpers/answer-only-invocations";

const SHARED =
  "0 done or nothing to do · 1 failed or refused · 4 stopped by the start-up probe (NEXTLY_STARTUP_PROBE is set) · 130 interrupted";

/** `nextly migrate`'s own codes, as its help must print them. */
const MIGRATE = [
  "2 an applied migration file was edited since it ran",
  "3 a migration the database records applied is missing from the migrations folder",
  "6 the schema is applied, but plugins' after-migrate work was cut short: run nextly migrate again",
];

/** The codes each command adds, as its help must print them. */
const OWN: Record<string, string[]> = {
  migrate: MIGRATE,
  "repair-columns": [
    "2 differences remain (a column that could not be read counts as one)",
    "3 a conversion failed or was interrupted",
  ],
  "generate:types": [
    "with --check: 2 the component map is out of step with the config, 1 it could not be checked",
  ],
  "migrate:check": [
    "2 out of step: a finding in the migrations, their snapshots or the config",
  ],
  whoami: [
    "2 acts as no one: no administrator yet, the chosen person can no longer act, or the database is not on this machine",
  ],
  "agents setup": [
    "2 refused before anything changed: nobody to approve the plan without --yes, a coding tool Nextly doesn't set up, or no nextly installed",
  ],
  "ai test": [
    "2 a check failed: a key, a model or a budget, each named with what to do",
    "2 refused on a database on this machine: no administrator yet, or the person it acts as can no longer act or may not do this",
  ],
  "ai setup": [
    "2 Test my key found a failure, or refused until something named is fixed: a key given as an argument, an answer with no flag, an env file git keeps, a provider the config must name",
    "5 with --site: a change waits for a person's approval on the site",
    "2 refused on a database on this machine: no administrator yet, or the person it acts as can no longer act or may not do this",
  ],
  "ai status": [
    "2 refused on a database on this machine: no administrator yet, or the person it acts as can no longer act or may not do this",
  ],
  ...Object.fromEntries(
    [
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
    ].map(name => [
      name,
      [
        // The trash commands' own refusal, before the local owner rule's.
        ...(name.startsWith("trash ")
          ? [
              "2 refused: a database not on this machine, or --cwd naming another project",
            ]
          : []),
        "2 refused on a database on this machine: no administrator yet, or the person it acts as can no longer act or may not do this",
      ],
    ])
  ),
  // Setup work that may reach a database, held to the chosen person once it has an administrator.
  ...Object.fromEntries(
    [
      "add",
      "build",
      "db:sync",
      "migrate",
      "migrate:baseline",
      "migrate:create",
      "migrate:field-groups",
      "migrate:resolve",
      "migrate:status",
      "plugins add",
      "plugins install",
      "plugins uninstall",
      "plugins update",
      "repair-columns",
      "setup token",
      "setup-token",
      "users create",
      "users create-admin",
      "users:create-admin",
      "mcp",
    ].map(name => [
      name,
      [
        ...(name === "mcp"
          ? [
              "2 refused before serving: AI turned off, a database not on this machine, or a saved site that can't be reached as an agent (AI access Off, or not signed in)",
            ]
          : []),
        ...(name === "users create"
          ? [
              "2 refused: a database not on this machine, or a role other than admin",
            ]
          : name === "users create-admin" || name === "users:create-admin"
            ? ["2 refused: a database not on this machine"]
            : []),
        ...(name === "repair-columns"
          ? [
              "2 differences remain (a column that could not be read counts as one)",
              "3 a conversion failed or was interrupted",
            ]
          : name === "migrate"
            ? MIGRATE
            : name === "migrate:status"
              ? [
                  "with --check: 2 the database and the migrations folder are out of step, 1 it could not tell (a migration in progress, a lock it cannot read, settings that name two databases)",
                ]
              : []),
        "2 refused on a database on this machine with an administrator: the person chosen can no longer act",
      ],
    ])
  ),
  // And the setup work that drops or rewrites data or accounts, as a super-admin alone.
  ...Object.fromEntries(
    [
      "i18n:convert-zoned-dates",
      "migrate:down",
      "migrate:fresh",
      "permissions:cleanup",
      "prune",
      "users:clear-plaintext-passwords",
    ].map(name => [
      name,
      [
        "2 refused on a database on this machine with an administrator: the person chosen can no longer act, or is not a super-admin",
      ],
    ])
  ),
};

/**
 * The commands that may reach a database, by their declared first line: each refuses settings whose
 * `DB_DIALECT` and `DATABASE_URL` name different databases with 2, before its setup line if it has
 * one.
 */
const MAY_CONNECT = new Set([
  "add",
  "mcp",
  "ai setup",
  "ai status",
  "ai test",
  "build",
  "db:sync",
  "events abandon",
  "events report",
  "i18n:convert-zoned-dates",
  "i18n:restore",
  "media make-thumbnails",
  "media orphans",
  "media reindex-usage",
  "media remove-sizes",
  "migrate",
  "migrate:baseline",
  "migrate:create",
  "migrate:down",
  "migrate:field-groups",
  "migrate:fresh",
  "migrate:resolve",
  "migrate:status",
  "permissions:cleanup",
  "plugins add",
  "plugins install",
  "plugins uninstall",
  "plugins update",
  "prune",
  "repair-columns",
  "setup token",
  "setup-token",
  "trash empty",
  "trash list",
  "trash restore",
  "users create",
  "users create-admin",
  "users:clear-plaintext-passwords",
  "users:create-admin",
  "webhooks:prune",
  "whoami",
  "workflow:move-stranded",
  "workflow:stranded",
]);
const SETTINGS =
  "2 refused before opening a database: DB_DIALECT and DATABASE_URL name different databases";

/** The lines `name`'s help adds to the shared ones. */
function ownLines(name: string): string[] {
  const own = OWN[name] ?? [];
  if (!MAY_CONNECT.has(name)) return own;
  const setup = own.findIndex(line => line.includes("with an administrator"));
  return setup === -1
    ? [...own, SETTINGS]
    : [...own.slice(0, setup), SETTINGS, ...own.slice(setup)];
}

/** What `--help` prints for `command`, custom help text included. */
function printedHelp(command: Command): string {
  let printed = "";
  command.configureOutput({
    writeOut: text => {
      printed += text;
    },
    writeErr: text => {
      printed += text;
    },
  });
  command.outputHelp();
  return printed;
}

const program = createProgram();
// A command built from the operation list ends its help with its operation's codes, which
// `render/__tests__/exit-codes.test.ts` holds.
const paths = handRegisteredPaths(program).map(path => path.join(" "));

describe("every command's help ends with its exit codes", () => {
  it("reads a command list that is there", () => {
    // A list that came back empty would pass every case below by having none.
    expect(paths).toContain("migrate");
    expect(paths).toContain("media orphans");
    expect(paths.length).toBeGreaterThan(30);
    // And names only commands the program defines.
    expect([...MAY_CONNECT].filter(name => !paths.includes(name))).toEqual([]);
  });

  it("nextly itself", () => {
    const help = printedHelp(program);
    expect(
      help.trimEnd().endsWith(["Exit codes:", `  ${SHARED}`].join("\n"))
    ).toBe(true);
    // Once: the commands' own blocks are not printed in the program's help.
    expect(help.split("Exit codes:")).toHaveLength(2);
  });

  it.each(paths)("%s", name => {
    const help = printedHelp(commandAt(program, name.split(" ")));
    const block = [
      "Exit codes:",
      `  ${SHARED}`,
      ...ownLines(name).map(line => `  ${line}`),
    ].join("\n");
    expect(help.trimEnd().endsWith(block)).toBe(true);
    // Once: a block added twice would still end the help.
    expect(help.split("Exit codes:")).toHaveLength(2);
  });

  it("leaves the start-up probe's code to the probe", () => {
    // A command that exited 4 for something of its own would read as a run
    // the probe stopped, and one the probe stopped as that.
    const own = Object.values(OWN)
      .flat()
      .flatMap(line => [...line.matchAll(/(?:^|: |, )(\d+) /g)].map(m => m[1]));
    expect(own).toContain("2");
    expect(own).not.toContain("4");
  });

  it("names its own codes only for commands the program defines", () => {
    // A key naming no command would document codes nobody can read.
    for (const name of Object.keys(COMMAND_EXIT_CODES)) {
      expect(paths).toContain(name);
    }
    // The local owner rule's lines for setup work are added by the command's declared first line,
    // not kept in the list.
    expect(Object.keys(COMMAND_EXIT_CODES).sort()).toEqual(
      Object.keys(OWN)
        .filter(name =>
          OWN[name]?.every(line => !line.includes("with an administrator"))
        )
        .concat([
          "mcp",
          "migrate",
          "migrate:status",
          "repair-columns",
          "users create",
          "users create-admin",
          "users:create-admin",
        ])
        .filter((name, i, all) => all.indexOf(name) === i)
        .sort()
    );
  });
});

describe("the codes a run ends with", () => {
  // `migrate:create` with nothing to do exits 0: migrate-create-settings.test.ts
  // and migrate-create-record-snapshot.test.ts run it. `nextly migrate`'s 2 for
  // an edited applied file: migrate-core.test.ts (`migrateExitCode`). A
  // misspelt option on every command exits 1: suggest-nearest.test.ts.
  it("generate:types --check: 0 in step, 2 out of step, 1 could not check", () => {
    expect(COMPONENT_MAP_CHECK_EXIT).toEqual({
      agrees: 0,
      outOfDate: 2,
      couldNotCheck: 1,
    });
  });

  it("nextly migrate's code for unfinished after-migrate work is none of the shared codes", () => {
    // Read from the operation contract, whose list is longer than the line
    // above: a shared code here would tell a script something else, 5 that a
    // person must approve the run.
    const shared = Object.keys(SHARED_EXIT_CODES).map(Number);
    expect(shared).toContain(5);
    expect(shared).not.toContain(MIGRATE_UNFINISHED_EXIT);
  });
});
