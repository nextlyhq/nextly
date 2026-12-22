/**
 * `nextly upgrade [version]`: moves every Nextly package of the project to one release, the one
 * given or the newest of the installed release's channel, with the project's own package manager,
 * and moves Next.js and React into that release's range where they are outside it. A failure puts
 * the project back as it was. The work is `upgradePackages`'s, unchanged; this is its declaration
 * on the operation list.
 *
 * Project work: it changes only the project's own files (`package.json`, the lockfile, the
 * installed packages) and reads no site data, so it opens no database and loads no configuration.
 * It asks the project's package registry which releases exist, and installs from it.
 *
 * Its plan is the dry run's: what would move, or the refusal a real run would make, read from the
 * project and the registry and changing nothing. A real run says each step as it goes, as it
 * always has, so the person reads what is moving while the package manager installs; under
 * `--json` those lines go to standard error and the document carries what moved.
 *
 * The flags of the database work the command once did are still accepted, hidden, so a run given
 * one ends naming what does that work now (`UPGRADE_WORK_MOVED`), having changed nothing.
 *
 * @module operations/core/upgrade
 * @experimental
 */
import { z } from "zod";

import type { GlobalOptions } from "../../../cli/context";
import { createContext } from "../../../cli/context";
import { dryRunLines, type DryRunPlan } from "../../../cli/dry-run";
import { announceStart } from "../../../cli/environment";
import { programBuiltFromList } from "../../../cli/render/build";
import { defineOperation, type OperationDefinition } from "../../definition";

/** Why the upgrade needs no permission: it changes only the project's own files. */
const PROJECT = {
  kind: "project",
  reason:
    "Moves the project's packages with its own package manager, changing only the project's files and never the site's data.",
} as const;

/** What it takes: the release, typed after the command, or none. */
const INPUT = z.object({
  version: z
    .string()
    .min(1)
    .optional()
    .describe(
      "The release to move to; left out, the newest release of the installed release's channel"
    ),
});

/** One package moved, from the version it was at to the one it is at now. */
const MOVED = z.object({ name: z.string(), from: z.string(), to: z.string() });

/** What a run answers: its `--json` result, `nextly.upgrade/1`. */
const OUTPUT = z.object({
  /** Whether any package moved. */
  moved: z.boolean(),
  /** The release every Nextly package is at afterwards; null where it can't be told. */
  version: z.string().nullable(),
  /** Each package moved: the Nextly packages, then Next.js and React moved with them. */
  packages: z.array(MOVED),
  /** What else the run said: the channel and newer releases elsewhere, or framework notes. */
  notes: z.array(z.string()),
  /** Where the release's notes are published, for a run that moved the packages. */
  releaseNotes: z.string().nullable(),
});

/** The release the run moves to, as `upgradePackages` takes it: the one given, or none. */
type UpgradeInput = z.output<typeof INPUT>;

/**
 * The project folder: the one the run is in, which the command line enters first where `--cwd`
 * names another, so the folders above it are the project's own.
 */
const projectDir = (): string => process.cwd();

/**
 * The logger the run's lines go through, made from the program's own options, so `--quiet`,
 * `--verbose` and `--no-color` read as on every command.
 */
function runLogger() {
  return createContext(programBuiltFromList()?.opts<GlobalOptions>() ?? {})
    .logger;
}

/**
 * The plan's steps, as the dry run has always worded them: each package's move, the refusal a real
 * run would make, or that nothing would change, and what the dry run notes. The closing line that
 * nothing was changed is the command line's own, printed above the plan.
 */
function planSteps(report: DryRunPlan): string[] {
  return dryRunLines(report).slice(0, -1);
}

/** What a run that found the project's report empty answers: nothing could be read to move. */
const NOTHING_READ: DryRunPlan = { changes: [] };

const upgradeOperation = defineOperation({
  id: "upgrade",
  version: 1,
  command: ["upgrade"],
  aliases: [],
  summary:
    "Move every Nextly package of the project to one release: the one given, or the newest of the installed release's channel",
  description:
    "Moves every Nextly package the project's package.json declares to one exact release, with the project's own package manager, and moves Next.js and React into that release's range where they are outside it. With no version, follows the channel of the installed release (its prerelease tag, or latest). Checks every package has the release before changing anything, and puts package.json and the lockfile back if the install fails. Asks the project's package registry; never touches the database or the site's content. Run `nextly migrate:create` and `nextly migrate` afterwards, as it says. Use --dry-run first to see what would move.",
  input: INPUT,
  output: OUTPUT,
  // Changes what the project runs, and moving back to the release before (or version control)
  // puts it back; nobody else is reached.
  level: "change",
  effects: {
    destroys: false,
    idempotent: true,
    // It asks the package registry which releases exist and installs from it.
    outside: true,
    spendsAi: false,
  },
  doors: ["local"],
  permission: PROJECT,
  dryRun: true,
  long: false,
  positional: ["version"],
  retiredFlags: {
    // Each belonged to the database work `nextly migrate` now does.
    flags: [
      "--confirm-backed-up",
      "-f, --force",
      "--target-table-name <name>",
      "--reconcile-core",
      "--accept-data-loss [targets]",
      "--force-unlock",
    ],
    refusal: async () =>
      (await import("../../../cli/commands/upgrade")).upgradeWorkMoved(),
  },
  examples: [
    {
      summary: "Move every Nextly package to the newest release of its channel",
      input: {},
    },
    {
      summary: "Move every Nextly package to one release",
      input: { version: "0.0.2-alpha.80" },
    },
  ],
  exitCodes: [],
  source: { kind: "core" },
  stability: "experimental",
  // The dry run's own reading of the project and the registry, which changes nothing; a refusal a
  // real run would make is a step here, and the real run ends with it.
  plan: async (_context, input: UpgradeInput) => {
    announceStart("Starting the upgrade...");
    const { upgradePackages } = await import(
      "../../../cli/commands/upgrade-packages/upgrade-packages"
    );
    let report: DryRunPlan = NOTHING_READ;
    await upgradePackages({
      projectDir: projectDir(),
      version: input.version,
      dryRun: true,
      log: () => {},
      report: made => {
        report = made;
      },
    });
    return { steps: planSteps(report), triggers: [], target: {} };
  },
  run: async (_context, input: UpgradeInput) => {
    const { upgradePackages } = await import(
      "../../../cli/commands/upgrade-packages/upgrade-packages"
    );
    const logger = runLogger();
    const result = await upgradePackages({
      projectDir: projectDir(),
      version: input.version,
      dryRun: false,
      log: line => logger.info(line),
      report: () => {},
    });
    // A run that is not a dry run always answers what it did.
    return (
      result ?? {
        moved: false,
        version: null,
        packages: [],
        notes: [],
        releaseNotes: null,
      }
    );
  },
  // Every line was said as the run went, while the package manager installed: nothing is left to
  // print once it is done.
  text: () => [],
});

/** The upgrade, as core's list holds it. */
export const UPGRADE_OPERATIONS: readonly OperationDefinition[] = [
  upgradeOperation,
];
