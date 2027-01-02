/**
 * `nextly upgrade [version]`: moves every Nextly package of a project to one
 * release, with the project's own package manager, and leaves the project as
 * it was when it cannot.
 *
 * In order: the project's Nextly packages and its package manager are read;
 * the release is chosen, the one given or the one the installed release's
 * channel names (`chooseRelease`); every package is checked to have that
 * release on the registry, before anything changes; `package.json` is given
 * the one exact version for each and the manager installs; and each package
 * is read back at the release. A failure anywhere after the first write puts
 * `package.json` and the lockfile back, installs from them again, and reads
 * every package back at the version it had.
 *
 * @module cli/commands/upgrade-packages/upgrade-packages
 */

import {
  existsSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";

import { PACKAGE_NAME } from "../../../plugins/declaration/format";
import type { DryRunPlan } from "../../dry-run";
import { CliError } from "../../errors";
import { holdingSignals } from "../../utils/stop-with-command";

import { planFrameworkMoves, type FrameworkPlan } from "./framework-moves";
import {
  detectPackageManager,
  forgetInstallState,
  installArgs,
  lockfileOf,
  runManager,
  usesPlugAndPlay,
  yarnKindIn,
  type DetectedManager,
} from "./package-manager";
import {
  declaredNextlyPackages,
  declaresNextlyPeer,
  installedVersion,
  readManifest,
  withSpecs,
  type DeclaredPackage,
  type Manifest,
} from "./project-packages";
import { releasePeersOf, releasesOf } from "./registry-releases";
import {
  describeChange,
  PNPM_WORKSPACE_FILE,
  trimmedWorkspaceFile,
  workspaceFileOf,
} from "./release-age-exemptions";
import {
  chooseRelease,
  type RegistryReleases,
  type ReleaseChoice,
} from "./release-choice";
import {
  cannotStart,
  installFailed,
  notRestored,
  packagesCannotMove,
  releaseUnknown,
} from "./upgrade-refusals";

/** Where each release's notes are published. */
const RELEASE_NOTES = "https://github.com/nextlyhq/nextly/releases/tag/v";

export interface UpgradePackagesArgs {
  /** The project folder: where its `package.json` is. */
  projectDir: string;
  /** The release given, or undefined to follow the installed release's channel. */
  version: string | undefined;
  /** Show what would change, and change nothing. */
  dryRun: boolean;
  log: (line: string) => void;
  /** Reports a dry run's plan, as every command's dry run is reported. */
  report: (plan: DryRunPlan) => void;
}

/** One package a run moved: from the version it was at to the one it is at now. */
export interface MovedPackage {
  name: string;
  from: string;
  to: string;
}

/**
 * What a run that was not a dry run did: the packages it moved, or that it found nothing to move,
 * with what it said beside them. Everything here is also said as the run goes, through `log`.
 */
export interface UpgradeResult {
  /** Whether any package moved. */
  moved: boolean;
  /** The release every Nextly package is at afterwards; null where the run can't tell. */
  version: string | null;
  /** Each package moved, the Nextly packages first, then Next.js and React moved with them. */
  packages: MovedPackage[];
  /** What else the run said: the channel and the newer releases elsewhere, or framework notes. */
  notes: string[];
  /** Where the release's notes are published, for a run that moved the packages. */
  releaseNotes: string | null;
}

/** The project as the run found it. */
interface Project {
  dir: string;
  manifestText: string;
  manifest: Manifest;
  packages: DeclaredPackage[];
  detected: DetectedManager;
}

/** Reads the project, refusing one the command cannot upgrade. */
function readProject(projectDir: string): Project {
  const read = readManifest(projectDir);
  if (read === undefined) {
    throw cannotStart(
      `No \`package.json\` could be read in ${projectDir}.`,
      "Run `nextly upgrade` in the project's folder, or name it with `--cwd`."
    );
  }
  const packages = declaredNextlyPackages(read.manifest);
  const misnamed = packages.filter(({ name }) => !PACKAGE_NAME.test(name));
  if (misnamed.length > 0) {
    throw cannotStart(
      `This project's \`package.json\` declares ${misnamed.map(({ name }) => `\`${name}\``).join(", ")}, which is no package's name.`,
      "Correct the name in `package.json`, or take it out, then run `nextly upgrade` again."
    );
  }
  if (packages.length === 0 && declaresNextlyPeer(read.manifest)) {
    // A peer range is the author's statement of which releases the package
    // works with, not what is installed, so the command never rewrites one.
    throw cannotStart(
      "This project's `package.json` declares Nextly only as a peer dependency, which `nextly upgrade` does not rewrite.",
      "Set the peer range yourself. To have `nextly upgrade` move the release you develop against, declare the packages under `devDependencies` too."
    );
  }
  if (packages.length === 0) {
    throw cannotStart(
      "This project's `package.json` declares no Nextly package.",
      "Run `nextly upgrade` in the folder whose `package.json` depends on `nextly`."
    );
  }
  const detected = detectPackageManager(projectDir);
  if (detected.manager === "yarn" && usesPlugAndPlay(detected.root)) {
    throw cannotStart(
      "This project is installed with Yarn Plug'n'Play, which `nextly upgrade` does not support yet.",
      "Set each Nextly package to the release in `package.json` and run `yarn install`, or switch the project to `nodeLinker: node-modules`."
    );
  }
  return {
    dir: projectDir,
    manifestText: read.text,
    manifest: read.manifest,
    packages,
    detected,
  };
}

/** `project` with Yarn asked which it is, where Yarn is its manager. */
async function withYarnKind(project: Project): Promise<Project> {
  if (project.detected.manager !== "yarn") return project;
  return {
    ...project,
    detected: { ...project.detected, yarn: await yarnKindIn(project.dir) },
  };
}

/** What the registry holds for `nextly`, and the choice made from it. */
async function choose(
  project: Project,
  version: string | undefined
): Promise<{ choice: ReleaseChoice; releases: RegistryReleases }> {
  const answer = await releasesOf(
    project.detected.manager,
    project.dir,
    "nextly",
    project.detected.yarn
  );
  if (answer.kind !== "found") {
    throw cannotStart(
      answer.kind === "missing"
        ? "The registry this project uses has no `nextly` package."
        : `The registry could not be asked which releases of \`nextly\` exist: ${answer.why}.`,
      "Check the registry the project's package manager is configured with, then run `nextly upgrade` again."
    );
  }
  return {
    releases: answer.releases,
    choice: chooseRelease({
      argument: version,
      installed: installedVersion(project.dir, "nextly"),
      releases: answer.releases,
    }),
  };
}

/** Why `declared` cannot move to `version`, or undefined when it can. */
async function whyNot(
  project: Project,
  declared: DeclaredPackage,
  version: string,
  /** What the registry holds for `nextly`, already read. */
  nextly: RegistryReleases
): Promise<string | undefined> {
  if (!declared.fromRegistry) {
    return `${declared.name} is declared as \`${declared.spec}\`, which is not a version of the registry.`;
  }
  const answer =
    declared.name === "nextly"
      ? ({ kind: "found", releases: nextly } as const)
      : await releasesOf(
          project.detected.manager,
          project.dir,
          declared.name,
          project.detected.yarn
        );
  if (answer.kind === "unreadable") {
    return `${declared.name}: the registry could not be asked (${answer.why}).`;
  }
  return answer.kind === "found" && answer.releases.versions.includes(version)
    ? undefined
    : `${declared.name} has no release ${version} on the registry.`;
}

/**
 * Refuses before anything changes unless every package has `version`. The
 * packages are asked about together: each is its own question to the
 * registry.
 */
async function assertEveryPackageCanMove(
  project: Project,
  version: string,
  nextly: RegistryReleases
): Promise<void> {
  const reasons = (
    await Promise.all(
      project.packages.map(declared =>
        whyNot(project, declared, version, nextly)
      )
    )
  ).filter(reason => reason !== undefined);
  if (reasons.length > 0) throw packagesCannotMove(version, reasons);
}

/** Every package a move changes: the Nextly packages, and the framework packages moved with them. */
const movedNames = (project: Project, frameworks: FrameworkPlan) => [
  ...project.packages.map(({ name }) => name),
  ...frameworks.moves.map(({ name }) => name),
];

/** Each moved package's installed version, by name; undefined where it is not installed. */
const installedOf = (project: Project, frameworks: FrameworkPlan) =>
  new Map(
    movedNames(project, frameworks).map(name => [
      name,
      installedVersion(project.dir, name),
    ])
  );

/** `package.json` and the lockfile as they are, to be put back byte for byte. */
interface Saved {
  manifest: string;
  lockfile: { file: string; bytes: Buffer } | undefined;
  /**
   * pnpm's settings file, where pnpm writes a release-age exemption for a
   * release it installs before its wait is over: put back with the other two,
   * so a failed run leaves no exemption for a release it did not install.
   */
  workspaceFile: { file: string; bytes: Buffer | undefined } | undefined;
  installed: Map<string, string | undefined>;
  /** The framework packages moved with this run, read back with the rest on a failure. */
  frameworks: FrameworkPlan;
}

function save(project: Project, frameworks: FrameworkPlan): Saved {
  const file = project.detected.lockfile;
  const workspaceFile = workspaceFileOf(project.dir, project.detected.root);
  return {
    manifest: project.manifestText,
    lockfile:
      file === undefined ? undefined : { file, bytes: readFileSync(file) },
    workspaceFile:
      project.detected.manager === "pnpm"
        ? {
            file: workspaceFile,
            bytes: existsSync(workspaceFile)
              ? readFileSync(workspaceFile)
              : undefined,
          }
        : undefined,
    installed: installedOf(project, frameworks),
    frameworks,
  };
}

/**
 * Puts both files back, and pnpm's settings file where there was one; a
 * lockfile the failed install created is removed.
 */
function putFilesBack(project: Project, saved: Saved): void {
  replaceFile(join(project.dir, "package.json"), saved.manifest);
  // One the failed install created goes, as a created lockfile does.
  const workspace = saved.workspaceFile;
  if (workspace?.bytes !== undefined) {
    replaceFile(workspace.file, workspace.bytes);
  } else if (workspace !== undefined) {
    rmSync(workspace.file, { force: true });
  }
  if (saved.lockfile !== undefined) {
    replaceFile(saved.lockfile.file, saved.lockfile.bytes);
    return;
  }
  const created = lockfileOf(project.detected.manager, project.detected.root);
  if (created !== undefined) rmSync(created, { force: true });
}

/** Puts both files back where the run was stopped, and says what is left to do. */
function putBackAndSay(project: Project, saved: Saved): string {
  putFilesBack(project, saved);
  return `package.json and the lockfile were put back as they were. Run \`${project.detected.manager} install\` to put the installed packages back.`;
}

/** Each package not at the version it had before, as `name: had → has`. */
function differingFrom(project: Project, saved: Saved): string[] {
  const now = installedOf(project, saved.frameworks);
  return movedNames(project, saved.frameworks)
    .filter(name => now.get(name) !== saved.installed.get(name))
    .map(
      name =>
        `${name}: ${saved.installed.get(name) ?? "not installed"} → ${now.get(name) ?? "not installed"}`
    );
}

/**
 * Puts the project back after a failed install and ends the run: both files
 * as they were, the packages installed from them again, and each read back.
 * That second install may itself end badly, as where a script of the project
 * fails on every install: what decides is what is installed after it.
 */
async function restoreAndFail(
  project: Project,
  saved: Saved,
  version: string,
  output: string
): Promise<never> {
  const { manager, yarn } = project.detected;
  putFilesBack(project, saved);
  forgetInstallState(manager, project.detected.root);
  forgetInstallState(manager, project.dir);
  const again = await runManager(
    manager,
    installArgs(manager, yarn),
    project.dir,
    // The install may have made a lockfile by then, or changed the one put back.
    { onStopped: () => putBackAndSay(project, saved) }
  );
  // A project that had no lockfile has none again.
  if (saved.lockfile === undefined) putFilesBack(project, saved);
  const differing = differingFrom(project, saved);
  // Restored only where that install itself succeeded: one that failed may
  // have left any other package missing, whatever the Nextly ones read as.
  if (again.status === 0 && differing.length === 0) {
    throw installFailed({ manager, version, output });
  }
  throw notRestored({ manager, version, output: again.output, differing });
}

/**
 * Replaces `file` with `content` whole or not at all: written beside it and
 * renamed over it, so a write that fails part-way, as on a full disk, leaves
 * the file as it was.
 */
function replaceFile(file: string, content: string | Buffer): void {
  const beside = `${file}.nextly-upgrade-${String(process.pid)}.tmp`;
  try {
    writeFileSync(beside, content);
    renameSync(beside, file);
  } catch (error) {
    rmSync(beside, { force: true });
    throw error;
  }
}

/**
 * After a pnpm install that moved the packages: each of Nextly's release-age
 * exemptions in `pnpm-workspace.yaml` keeps only the versions the new lockfile
 * installs. pnpm adds the new version beside the old one, and the old one's
 * exemption would otherwise stay after it is gone. The packages have moved by
 * then, so a file that cannot be written is said, not failed on.
 */
function trimReleaseAgeExemptions(
  project: Project,
  log: UpgradePackagesArgs["log"]
): void {
  const { root } = project.detected;
  const lockfile = lockfileOf("pnpm", root);
  if (lockfile === undefined) return;
  try {
    const trimmed = trimmedWorkspaceFile(
      workspaceFileOf(project.dir, root),
      lockfile
    );
    if (trimmed === undefined) return;
    replaceFile(trimmed.file, trimmed.text);
    for (const change of trimmed.changes) log(describeChange(change));
  } catch (error) {
    log(
      `${PNPM_WORKSPACE_FILE} could not be updated (${error instanceof Error ? error.message : String(error)}): remove the exemptions of earlier Nextly releases from its minimumReleaseAgeExclude by hand.`
    );
  }
}

/**
 * Moves every Nextly package to `version`, and each framework package of `frameworks` to its
 * version, in one install; or puts the project back and fails.
 */
async function move(
  project: Project,
  version: string,
  frameworks: FrameworkPlan,
  log: UpgradePackagesArgs["log"]
): Promise<void> {
  const { manager, yarn } = project.detected;
  const saved = save(project, frameworks);
  replaceFile(
    join(project.dir, "package.json"),
    withSpecs(project.manifestText, [
      ...project.packages.map(({ name, section }) => ({
        name,
        section,
        spec: version,
      })),
      ...frameworks.moves.flatMap(({ name, declarations }) =>
        declarations.map(({ section, spec }) => ({ name, section, spec }))
      ),
    ])
  );
  log(`Installing with ${manager}...`);
  // Stopped while the manager installs, the manager is stopped first, so
  // nothing goes on changing the project; then the two files are put back, and
  // the operator is told the one thing left undone.
  const run = await runManager(
    manager,
    installArgs(manager, yarn),
    project.dir,
    { onStopped: () => putBackAndSay(project, saved) }
  );
  // A package the install leaves out on purpose, as a development one under
  // an omit setting, was not installed before and need not be after.
  const left = [
    ...project.packages
      .map(({ name }) => ({ name, at: version }))
      .filter(({ name }) => saved.installed.get(name) !== undefined),
    // A framework package moved only because it was installed, so it must be after.
    ...frameworks.moves.map(({ name, to }) => ({ name, at: to })),
  ]
    .filter(({ name, at }) => installedVersion(project.dir, name) !== at)
    .map(({ name, at }) => `${name} (${at})`);
  if (run.status === 0 && left.length === 0) {
    if (manager === "pnpm") trimReleaseAgeExemptions(project, log);
    return;
  }
  await restoreAndFail(
    project,
    saved,
    version,
    run.status === 0
      ? `${run.output}\nNot installed at the version asked for afterwards: ${left.join(", ")}`
      : run.output
  );
}

/** The packages not yet declared and installed at exactly `version`, each with where it is. */
const toMove = (project: Project, version: string) =>
  project.packages
    .map(({ name, spec }) => ({
      name,
      spec,
      from: installedVersion(project.dir, name) ?? spec,
    }))
    .filter(({ spec, from }) => spec !== version || from !== version);

/** What a run that has nothing to move says: the channel, and newer releases elsewhere. */
function currentLines(
  choice: Extract<ReleaseChoice, { kind: "current" }>
): string[] {
  return [
    `This project is on the newest release of its channel (\`${choice.channel}\`). Nothing was changed.`,
    ...choice.newer.map(
      ({ tag, version }) =>
        `The \`${tag}\` tag holds a newer release: run \`nextly upgrade ${version}\` to move to it.`
    ),
  ];
}

/** What a run does once it has read the project and the registry. */
type Plan =
  | {
      kind: "move";
      project: Project;
      version: string;
      /** Next.js and React moved with the release, and what is said of them. */
      frameworks: FrameworkPlan;
    }
  /** Nothing to move, the release the packages are at where known, and what to say of it. */
  | { kind: "nothing"; version: string | undefined; lines: string[] };

/** Next.js and React against the ranges of `version`, read from the registry. */
function frameworksFor(
  project: Project,
  version: string
): Promise<FrameworkPlan> {
  const { manager, yarn } = project.detected;
  return planFrameworkMoves({
    version,
    projectDir: project.dir,
    manifest: project.manifest,
    installed: installedVersion,
    peers: () => releasePeersOf(manager, project.dir, "nextly", version, yarn),
    releases: name => releasesOf(manager, project.dir, name, yarn),
  });
}

/** How a framework move reads, in a dry run and in the run's own lines. */
const frameworkTarget = (
  { name, from, to, supported }: FrameworkPlan["moves"][number],
  version: string
) => `${name} from ${from} to ${to} (nextly ${version} supports ${supported})`;

/**
 * What the run would do, having changed nothing: the release every package
 * moves to, checked to exist for each, or that there is nothing to move. It
 * throws the refusal where no release can be chosen or a package cannot
 * move.
 *
 * On the newest release of its channel a project still moves any package
 * held at another version, to the release `nextly` is at: the packages are
 * one release or they are not Nextly as released.
 */
async function plan(
  projectDir: string,
  given: string | undefined
): Promise<Plan> {
  const project = await withYarnKind(readProject(projectDir));
  const { choice, releases } = await choose(project, given);
  if (choice.kind === "refused") throw releaseUnknown(choice);
  const version =
    choice.kind === "move"
      ? choice.version
      : installedVersion(project.dir, "nextly");
  const nothingLines = () =>
    choice.kind === "current"
      ? currentLines(choice)
      : [
          `Every Nextly package is already at ${String(version)}. Nothing was changed.`,
        ];
  if (version === undefined) {
    return { kind: "nothing", version, lines: nothingLines() };
  }
  // Read before deciding there is nothing to do: a project whose Nextly
  // packages are already at the release can still have a Next.js or React
  // outside that release's range, as an upgrade before this one left them.
  const frameworks = await frameworksFor(project, version);
  if (toMove(project, version).length === 0 && frameworks.moves.length === 0) {
    return {
      kind: "nothing",
      version,
      lines: [...nothingLines(), ...frameworks.notes],
    };
  }
  await assertEveryPackageCanMove(project, version, releases);
  return { kind: "move", project, version, frameworks };
}

/**
 * `nextly upgrade --dry-run`: the plan as every dry run reports one, with
 * the refusal a real run would make named rather than ended on.
 */
async function dryRun(args: UpgradePackagesArgs): Promise<void> {
  let planned: Plan;
  try {
    planned = await plan(args.projectDir, args.version);
  } catch (error) {
    if (!(error instanceof CliError)) throw error;
    args.report({
      changes: [],
      refusals: [`${error.what} ${error.next}`],
    });
    return;
  }
  if (planned.kind === "nothing") {
    args.report({ changes: [], notes: planned.lines });
    return;
  }
  const { project, version, frameworks } = planned;
  args.report({
    changes: [
      ...toMove(project, version).map(({ name, from }) => ({
        action: "move",
        target: `${name} from ${from} to ${version}`,
      })),
      ...frameworks.moves.map(moved => ({
        action: "move",
        target: frameworkTarget(moved, version),
      })),
    ],
    ...(frameworks.notes.length > 0 ? { notes: frameworks.notes } : {}),
  });
}

/**
 * Runs the upgrade, saying each move as it goes. Returns what it did, for the
 * command to print as its result, having moved the packages or found nothing
 * to move, or nothing for a dry run, which reports its plan through
 * `report`; throws the refusal otherwise, with the project as it was.
 */
export async function upgradePackages(
  args: UpgradePackagesArgs
): Promise<UpgradeResult | undefined> {
  if (args.dryRun) {
    await dryRun(args);
    return undefined;
  }
  const { log } = args;
  const planned = await plan(args.projectDir, args.version);
  if (planned.kind === "nothing") {
    return {
      moved: false,
      version: planned.version ?? null,
      packages: [],
      notes: planned.lines,
      releaseNotes: null,
    };
  }
  const { project, version, frameworks } = planned;
  // Read before the move: afterwards every package is at the release.
  const moving = toMove(project, version);

  log(`Moving every Nextly package to ${version}:`);
  for (const { name, from } of moving) {
    log(`  ${name}: ${from} → ${version}`);
  }
  if (frameworks.moves.length > 0) {
    log(`Moving what nextly ${version} runs on into its range:`);
    for (const { name, from, to, supported } of frameworks.moves) {
      log(`  ${name}: ${from} → ${to} (supported: ${supported})`);
    }
  }
  // From before the first write: a stop that comes while no manager runs
  // stops the next one as it starts, and what was written is put back.
  await holdingSignals(() => move(project, version, frameworks, log));

  return {
    moved: true,
    version,
    packages: [
      ...moving.map(({ name, from }) => ({ name, from, to: version })),
      ...frameworks.moves.map(({ name, from, to }) => ({ name, from, to })),
    ],
    notes: frameworks.notes,
    releaseNotes: `${RELEASE_NOTES}${version}`,
  };
}
