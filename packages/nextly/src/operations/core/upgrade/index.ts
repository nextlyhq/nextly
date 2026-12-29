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
 * Once the packages have moved, the coding tools' entries Nextly wrote are brought up to date by
 * the release now installed (`nextly agents setup --refresh`), and then the closing line names what
 * to run next, last; the refresh's outcome is the document's `codingTools`. A run that moved
 * nothing refreshes nothing. A dry run plans the refresh as a step of its own, where a coding tool
 * was set up by Nextly.
 *
 * The flags of the database work the command once did are still accepted, hidden, so a run given
 * one ends naming what does that work now (`UPGRADE_WORK_MOVED`), having changed nothing.
 *
 * @module operations/core/upgrade
 * @experimental
 */
import { z } from "zod";

import type { upgradePackages } from "../../../cli/commands/upgrade-packages/upgrade-packages";
import type { DryRunPlan } from "../../../cli/dry-run";
import { NextlyError } from "../../../errors/nextly-error";
import { defineOperation, type OperationDefinition } from "../../definition";

import {
  CODING_TOOLS_REFRESH,
  type CodingToolsRefresh,
} from "./coding-tools-refresh";
import { UPGRADE_NEXT_STEP } from "./next-step";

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
  /**
   * How the coding tools' Nextly entries were brought up to date once the packages moved; null
   * where no package moved, so no refresh ran.
   */
  codingTools: CODING_TOOLS_REFRESH.nullable(),
});

/** The release the run moves to, as `upgradePackages` takes it: the one given, or none. */
type UpgradeInput = z.output<typeof INPUT>;

/**
 * The project folder: the one the run is in, which the command line enters first where `--cwd`
 * names another, so the folders above it are the project's own.
 */
const projectDir = (): string => process.cwd();

/**
 * What the upgrade runs with, from the command line: the package work, the line it starts with,
 * the dry run's wording for its plan, and the logger its lines go through.
 *
 * @experimental
 */
export interface UpgradeCommandLine {
  upgradePackages: typeof upgradePackages;
  announceStart: (line: string) => void;
  planSteps: (report: DryRunPlan) => string[];
  logger: () => { info: (line: string) => void };
  /**
   * Brings the coding tools' Nextly entries in the project up to date with the release installed,
   * where any were set up, saying what it changed through the run's logger; a dry run only answers
   * whether it would. Never throws. `version` is the release the packages moved to, which a run
   * stopped meanwhile names as it ends.
   */
  refreshCodingTools: (input: {
    projectDir: string;
    dryRun: boolean;
    version?: string;
  }) => Promise<CodingToolsRefresh>;
}

/**
 * How the upgrade loads what it runs with: handed over by the command line's program, never
 * imported here, since a running site's build reads core's list too and must reach none of it.
 */
let loadCommandLine: (() => Promise<UpgradeCommandLine>) | undefined;

/**
 * Hands the upgrade what it runs with. The command line's program calls it as it is made.
 *
 * @experimental
 */
export function provideUpgradeCommandLine(
  load: () => Promise<UpgradeCommandLine>
): void {
  loadCommandLine = load;
}

/** What the upgrade runs with, or the failure of a run made where no command line handed it. */
async function commandLine(): Promise<UpgradeCommandLine> {
  if (loadCommandLine === undefined) {
    // Only the command line's program hands it, and only the command line runs it.
    throw NextlyError.internal({
      logContext: { operation: "upgrade", reason: "no-command-line" },
    });
  }
  return loadCommandLine();
}

/** What a run that found the project's report empty answers: nothing could be read to move. */
const NOTHING_READ: DryRunPlan = { changes: [] };

/**
 * What a run that moved the packages says last: what to run next, in the words a stopped refresh of
 * the coding tools says too (`next-step.ts`).
 */
const NEXT_LINE = `Next: ${UPGRADE_NEXT_STEP}.`;

/**
 * The plan's step for the coding tools' refresh, after the packages' moves, as the dry run words
 * each change ("Would bring …").
 */
const CODING_TOOLS_STEP = {
  action: "bring",
  target:
    "the coding tools' Nextly entries up to date with the new release (`npx --no nextly agents setup --refresh`)",
} as const;

/**
 * The plan with the coding tools' refresh added after the moves: only where a package would move
 * and nothing would be refused, and the refresh answers that it would run (a coding tool here was
 * set up by Nextly).
 */
async function withCodingToolsStep(
  report: DryRunPlan,
  refresh: UpgradeCommandLine["refreshCodingTools"]
): Promise<DryRunPlan> {
  if (report.changes.length === 0 || (report.refusals ?? []).length > 0) {
    return report;
  }
  const planned = await refresh({ projectDir: projectDir(), dryRun: true });
  if (planned.kind !== "would-refresh") return report;
  return { ...report, changes: [...report.changes, CODING_TOOLS_STEP] };
}

/**
 * What a finished upgrade says: where the packages are now, and what to run next. A package at
 * another version than the release is Next.js or React, moved into the release's range: named by
 * its move, as part of what the upgrade did to the project.
 */
function upgradedLines(result: z.output<typeof OUTPUT>): string[] {
  if (!result.moved) return [...result.notes];
  return [
    `Every Nextly package is at ${result.version ?? ""}.`,
    ...result.packages
      .filter(({ to }) => to !== result.version)
      .map(({ name, from, to }) => `${name}: ${from} → ${to}`),
    ...result.notes,
    ...(result.releaseNotes === null
      ? []
      : [`Release notes: ${result.releaseNotes}`]),
    NEXT_LINE,
  ];
}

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
    const { upgradePackages, announceStart, planSteps, refreshCodingTools } =
      await commandLine();
    announceStart("Starting the upgrade...");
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
    return {
      steps: planSteps(await withCodingToolsStep(report, refreshCodingTools)),
      triggers: [],
      target: {},
    };
  },
  run: async (_context, input: UpgradeInput) => {
    const {
      upgradePackages,
      logger: runLogger,
      refreshCodingTools,
    } = await commandLine();
    const logger = runLogger();
    const result = (await upgradePackages({
      projectDir: projectDir(),
      version: input.version,
      dryRun: false,
      log: line => logger.info(line),
      report: () => {},
    })) ?? {
      // A run that is not a dry run always answers what it did.
      moved: false,
      version: null,
      packages: [],
      notes: [],
      releaseNotes: null,
    };
    if (!result.moved) return { ...result, codingTools: null };
    // The packages moved: the coding tools' entries are brought up to date by the release just
    // installed, before the result is printed, so the next step it names stays the last line.
    const codingTools = await refreshCodingTools({
      projectDir: projectDir(),
      dryRun: false,
      ...(result.version === null ? {} : { version: result.version }),
    });
    return { ...result, codingTools };
  },
  // The moves and the refresh of the coding tools were said as the run went.
  text: result => upgradedLines(result),
});

/** The upgrade, as core's list holds it. */
export const UPGRADE_OPERATIONS: readonly OperationDefinition[] = [
  upgradeOperation,
];
