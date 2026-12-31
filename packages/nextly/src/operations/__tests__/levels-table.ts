/**
 * The expected level, the levels its inputs raise it to, effects, doors,
 * chat mark and person-only mark of every core operation,
 * one row each. A test holds the list to this table, so a level changed by
 * accident, an operation added without a row, or a row left behind for one
 * removed fails it.
 *
 * Every change that adds a core operation adds its row here, written from
 * what the operation does rather than copied from its declaration: the table
 * is the second, independent statement of each risk.
 */
import { isDeepStrictEqual } from "node:util";

import type { Door, OperationEffects, RiskLevel } from "../definition";
import type { ListedOperation } from "../list";

export interface LevelsRow {
  readonly level: RiskLevel;
  /** Each rule that raises the level, in declared order: the level it raises to. */
  readonly raises: readonly { readonly level: RiskLevel }[];
  readonly effects: OperationEffects;
  readonly doors: readonly Door[];
  readonly chatExposed: boolean;
  /** Whether coding tools alone are served it. */
  readonly codingTools?: true;
  /** Whether it is an act kept for a person, refused to agents and keys. */
  readonly personOnly: boolean;
}

/** Removes nothing, changes nothing more when run twice, reaches nothing outside, spends no AI. */
const PLAIN = {
  destroys: false,
  idempotent: true,
  outside: false,
  spendsAi: false,
} as const;

/** Core's rows, by operation ID. */
export const CORE_LEVELS_TABLE: Readonly<Record<string, LevelsRow>> = {
  // Moves the project's Nextly packages, and Next.js and React with them, to one release with its
  // own package manager: only the project's files change, and moving back to the release before
  // (or version control) puts them back. It asks the package registry and installs from it.
  upgrade: {
    level: "change",
    raises: [],
    effects: { ...PLAIN, outside: true },
    doors: ["local"],
    chatExposed: false,
    personOnly: false,
  },
  // Lists the project's commands: reads its configuration and Nextly's declarations only.
  "commands.list": {
    level: "read",
    raises: [],
    effects: PLAIN,
    doors: ["local"],
    chatExposed: false,
    personOnly: false,
  },
  // Prints a shell's completion script made from Nextly's own command list: reads no project file.
  completion: {
    level: "read",
    raises: [],
    effects: PLAIN,
    doors: ["local"],
    chatExposed: false,
    personOnly: false,
  },
  // Reports versions, configuration and target: reads the project's files only.
  info: {
    level: "read",
    raises: [],
    effects: PLAIN,
    doors: ["local"],
    chatExposed: false,
    personOnly: false,
  },
  // Read background runs: the list, and one run's state, progress and result. Agents follow the
  // runs their long tools started, so both are on the chat door.
  "jobs.list": {
    level: "read",
    raises: [],
    effects: PLAIN,
    doors: ["local", "site", "chat"],
    chatExposed: true,
    personOnly: false,
  },
  "jobs.get": {
    level: "read",
    raises: [],
    effects: PLAIN,
    doors: ["local", "site", "chat"],
    chatExposed: true,
    personOnly: false,
  },
  // Stopping a run keeps what it did, and a stopped run's work can be started again, so it is a
  // change, not critical; ending it releases what its writes held back, its webhooks included.
  "jobs.cancel": {
    level: "change",
    raises: [],
    effects: { ...PLAIN, outside: true },
    doors: ["local", "site", "chat"],
    chatExposed: true,
    personOnly: false,
  },
  // Going on from where a run stopped redoes nothing; agents don't resume runs.
  "jobs.resume": {
    level: "change",
    raises: [],
    effects: PLAIN,
    doors: ["local", "site"],
    chatExposed: false,
    personOnly: true,
  },
  // An agent's request for a new API key: making a key hands control over, so it is critical, and
  // each approved run makes another. Only a site makes keys, under the sign-in its door resolved.
  "api-keys.request": {
    level: "critical",
    raises: [],
    effects: { ...PLAIN, idempotent: false },
    doors: ["site"],
    chatExposed: false,
    personOnly: false,
  },
  // Read the caller's own approval requests on a site: the list, and one request. Only a site
  // keeps them, under the sign-in its door resolved.
  "approvals.list": {
    level: "read",
    raises: [],
    effects: PLAIN,
    doors: ["site"],
    chatExposed: false,
    personOnly: false,
  },
  "approvals.get": {
    level: "read",
    raises: [],
    effects: PLAIN,
    doors: ["site"],
    chatExposed: false,
    personOnly: false,
  },
  // Taking back one's own request that still waits grants nothing and touches nobody else's
  // work: a draft. A second try changes nothing more (it is refused), and the request is kept.
  "approvals.reject": {
    level: "draft",
    raises: [],
    effects: PLAIN,
    doors: ["site"],
    chatExposed: false,
    personOnly: false,
  },
  // Saves a site in the project's file, after reading the site's discovery document over the
  // network; \`sites remove\` puts it back. A second run with the same name is refused.
  "sites.add": {
    level: "change",
    raises: [],
    effects: { ...PLAIN, idempotent: false, outside: true },
    doors: ["local"],
    chatExposed: false,
    personOnly: false,
  },
  // Lists the project's saved sites: reads only the project's file.
  "sites.list": {
    level: "read",
    raises: [],
    effects: PLAIN,
    doors: ["local"],
    chatExposed: false,
    personOnly: false,
  },
  // Removes a saved site from the project's file; \`sites add\` puts it back.
  "sites.remove": {
    level: "change",
    raises: [],
    effects: { ...PLAIN, destroys: true, idempotent: false },
    doors: ["local"],
    chatExposed: false,
    personOnly: false,
  },
  // Says whether this machine sends usage data: reads only the environment and its setting.
  "telemetry.status": {
    level: "read",
    raises: [],
    effects: PLAIN,
    doors: ["local"],
    chatExposed: false,
    personOnly: false,
  },
  // Lists Nextly's own plugins from the catalogue it ships and whether each fits: reads only the
  // catalogue, the project's configuration and the database setting, and reaches no network. Not
  // for chat apps: it answers about the project on this machine.
  "plugins.search": {
    level: "read",
    raises: [],
    effects: PLAIN,
    doors: ["local"],
    chatExposed: false,
    personOnly: false,
  },
  // The plugins the project's configuration registers, and one plugin's details: read from their
  // declarations and the configuration only, with no database opened.
  "plugins.list": {
    level: "read",
    raises: [],
    effects: PLAIN,
    doors: ["local"],
    chatExposed: false,
    personOnly: false,
  },
  "plugins.info": {
    level: "read",
    raises: [],
    effects: PLAIN,
    doors: ["local"],
    chatExposed: false,
    personOnly: false,
  },
  // Turn this machine's usage data on or off: the other one puts it back.
  "telemetry.enable": {
    level: "change",
    raises: [],
    effects: PLAIN,
    doors: ["local"],
    chatExposed: false,
    personOnly: false,
  },
  "telemetry.disable": {
    level: "change",
    raises: [],
    effects: PLAIN,
    doors: ["local"],
    chatExposed: false,
    personOnly: false,
  },
  // Replaces the anonymous ID for good, so it destroys, and each run makes a new one; undo can't
  // bring the old ID back, so it is critical.
  "telemetry.reset": {
    level: "critical",
    raises: [],
    effects: { ...PLAIN, destroys: true, idempotent: false },
    doors: ["local"],
    chatExposed: false,
    personOnly: false,
  },
  // Read the media library as the person: the list, which agents read too, and one item. On a
  // site's door too.
  "media.list": {
    level: "read",
    raises: [],
    effects: PLAIN,
    doors: ["local", "site", "chat"],
    chatExposed: true,
    personOnly: false,
  },
  "media.get": {
    level: "read",
    raises: [],
    effects: PLAIN,
    doors: ["local", "site"],
    chatExposed: false,
    personOnly: false,
  },
  // An upload is seen by nobody until it is used, so it is a draft; each run stores another file,
  // and the stored upload's media event reaches webhooks. It reads a file on the person's disk, so
  // it runs only on their machine.
  "media.upload": {
    level: "draft",
    raises: [],
    effects: { ...PLAIN, idempotent: false, outside: true },
    doors: ["local"],
    chatExposed: false,
    personOnly: false,
  },
  // Removes the item and its files with no media trash to bring them back, so it is critical; the
  // stored delete's media event reaches webhooks.
  "media.delete": {
    level: "critical",
    raises: [],
    effects: { ...PLAIN, destroys: true, outside: true },
    doors: ["local", "site"],
    chatExposed: false,
    personOnly: false,
  },
  // Read a collection's entries, and one entry or a Single, as the person: on a site's door too,
  // and marked for agents, whose tools they are.
  "content.list": {
    level: "read",
    raises: [],
    effects: PLAIN,
    doors: ["local", "site", "chat"],
    chatExposed: true,
    personOnly: false,
  },
  "content.get": {
    level: "read",
    raises: [],
    effects: PLAIN,
    doors: ["local", "site", "chat"],
    chatExposed: true,
    personOnly: false,
  },
  // Save drafts alone, on a site's door too: nothing visitors see is changed. A stored save's event
  // reaches webhooks.
  "content.create": {
    level: "draft",
    raises: [],
    effects: { ...PLAIN, idempotent: false, outside: true },
    doors: ["local", "site"],
    chatExposed: false,
    codingTools: true,
    personOnly: false,
  },
  // A change can write over a draft's text for good, where the run asks for it.
  "content.update": {
    level: "draft",
    raises: [],
    effects: { ...PLAIN, destroys: true, idempotent: false, outside: true },
    doors: ["local", "site"],
    chatExposed: false,
    codingTools: true,
    personOnly: false,
  },
  // Says what a collection or a Single is made of, as the person may know it.
  "content.describe": {
    level: "read",
    raises: [],
    effects: PLAIN,
    doors: ["local", "site", "chat"],
    chatExposed: true,
    personOnly: false,
  },
  // Read review state as whoever asks, on a site's door too, and marked for agents, whose tools they
  // are.
  "workflows.get": {
    level: "read",
    raises: [],
    effects: PLAIN,
    doors: ["local", "site", "chat"],
    chatExposed: true,
    personOnly: false,
  },
  "workflows.status": {
    level: "read",
    raises: [],
    effects: PLAIN,
    doors: ["local", "site", "chat"],
    chatExposed: true,
    personOnly: false,
  },
  "workflows.waiting": {
    level: "read",
    raises: [],
    effects: PLAIN,
    doors: ["local", "site", "chat"],
    chatExposed: true,
    personOnly: false,
  },
};

/**
 * The operations that may run in a deploy pipeline, stated a second time and
 * independently of the list's own set, which the list enforces: a change that
 * widens one without the other fails the table test.
 */
export const DEPLOY_DOOR_ROWS: readonly string[] = [
  "doctor",
  "migrate",
  "migrations.check",
  "migrations.status",
];

/**
 * The operations that may run without access checks, stated a second time and
 * independently of the list's own set (`OPERATIONS_WITHOUT_PERMISSION`),
 * which the list and the run path enforce: a change that widens one without
 * the other fails the test that compares them. Schema upkeep: bringing the
 * schema up to the code, checking that it is, and the repairs.
 */
export const MAINTENANCE_ROWS: readonly string[] = [
  "db.reset",
  "db.sync",
  "doctor",
  "migrate",
  "migrations.check",
  "migrations.status",
  "repair.columns",
  "repair.field-groups",
  "repair.image-sizes",
  "repair.permissions",
  "repair.plaintext-passwords",
  "repair.zoned-dates",
  "schema.prune",
];

/**
 * Project work, touching files in the project, or this machine's own
 * settings, and no site data: types, migration files, schema pull, widgets,
 * adding plugins and the usage-data setting.
 */
export const PROJECT_ROWS: readonly string[] = [
  "commands.list",
  "completion",
  "info",
  "migrations.create",
  "plugins.add",
  "plugins.info",
  "plugins.list",
  "plugins.search",
  "schema.pull",
  "sites.add",
  "sites.list",
  "sites.remove",
  "telemetry.disable",
  "telemetry.enable",
  "telemetry.reset",
  "telemetry.status",
  "types.check",
  "types.generate",
  "upgrade",
  "widgets.new",
];

/** Each way `operations` differs from `table`, as a sentence. */
export function levelsTableProblems(
  operations: readonly ListedOperation[],
  table: Readonly<Record<string, LevelsRow>>
): string[] {
  const problems: string[] = [];
  const ids = new Set(operations.map(op => op.id));
  for (const op of operations) {
    const row = table[op.id];
    if (!row) {
      problems.push(`"${op.id}" has no row in the levels table`);
      continue;
    }
    const actual: LevelsRow = {
      level: op.level,
      raises: (op.raise ?? []).map(rule => ({ level: rule.level })),
      effects: { ...op.effects },
      doors: [...op.doors].sort(),
      chatExposed: op.chatExposed,
      ...(op.codingTools === undefined ? {} : { codingTools: op.codingTools }),
      personOnly: op.personOnly === true,
    };
    const expected: LevelsRow = {
      ...row,
      effects: { ...row.effects },
      doors: [...row.doors].sort(),
    };
    // Compared by value: the order of keys in a declaration or a row means
    // nothing.
    if (!isDeepStrictEqual(actual, expected)) {
      problems.push(
        `"${op.id}" differs from its row: declared ${JSON.stringify(actual)}, expected ${JSON.stringify(expected)}`
      );
    }
  }
  for (const id of Object.keys(table)) {
    if (!ids.has(id))
      problems.push(
        `the levels table has a row for "${id}", which is not in the list`
      );
  }
  return problems;
}
