/**
 * Next.js and React moved into the range the release `nextly upgrade` installs supports.
 *
 * A release of nextly declares the Next.js, React and React DOM it runs on as peer ranges, and
 * refuses to start outside them (`runtime/framework-versions`). Moving only the Nextly packages
 * left a project on a Next.js the new release refuses, and its next `nextly migrate` failed. So
 * the upgrade reads the chosen release's own peer ranges from the registry, and moves each of the
 * three that is installed outside its range to the newest version inside it, in the same install,
 * shown in a dry run and put back with the rest when the install fails.
 *
 * Nothing is guessed: where the release's ranges or a package's versions can't be read, or a
 * package is not declared as a registry version this `package.json` can change, it is left as it
 * is and the run says so, naming the range to install.
 *
 * @module cli/commands/upgrade-packages/framework-moves
 */

// Each function on its own: semver's root loads every one it has, at each
// command's start.
import maxSatisfying from "semver/ranges/max-satisfying.js";

import {
  FRAMEWORK_PACKAGES,
  frameworkVersionProblems,
  type FrameworkPackage,
} from "../../../runtime/framework-versions";

import {
  declarationsOf,
  type DeclaredPackage,
  type Manifest,
} from "./project-packages";
import type { PeersAnswer, RegistryAnswer } from "./registry-releases";

/** One framework package to move: where it is declared, from what to what, and why. */
export interface FrameworkMove {
  name: FrameworkPackage;
  /**
   * What `package.json` will declare in each section that declares it: `to`, keeping a `^` or `~`
   * that declaration had. Every one, since the manager installs what the one it ranks highest says.
   */
  declarations: Pick<DeclaredPackage, "section" | "spec">[];
  /** The version installed now. */
  from: string;
  /** The newest version inside `supported`. */
  to: string;
  /** The range the release declares. */
  supported: string;
}

/** What the upgrade does about Next.js and React: the moves, and what it says of the rest. */
export interface FrameworkPlan {
  moves: FrameworkMove[];
  notes: string[];
}

/** What the plan reads, each from the project or the registry. */
export interface FrameworkPlanInputs {
  /** The release the Nextly packages move to. */
  version: string;
  projectDir: string;
  manifest: Manifest;
  /** The version of `name` installed for the project; undefined where it is not. */
  installed: (projectDir: string, name: string) => string | undefined;
  /** The peer ranges `nextly@version` declares. */
  peers: () => Promise<PeersAnswer>;
  /** What the registry holds for `name`. */
  releases: (name: string) => Promise<RegistryAnswer>;
}

/** `version` declared in the style `old` was: a leading `^` or `~` kept, anything else exact. */
function declaredLike(old: string, version: string): string {
  const prefix = /^[\^~]/.exec(old.trim())?.[0] ?? "";
  return `${prefix}${version}`;
}

/** The three framework ranges of `peers` that it declares. */
function frameworkRanges(
  peers: Readonly<Record<string, string>>
): Partial<Record<FrameworkPackage, string>> {
  return Object.fromEntries(
    FRAMEWORK_PACKAGES.flatMap(name =>
      peers[name] === undefined ? [] : [[name, peers[name]]]
    )
  );
}

/**
 * Which of next, react and react-dom move with the upgrade to `version`, and what is said of any
 * that can't. Asks the registry only for the packages outside their range.
 */
export async function planFrameworkMoves(
  inputs: FrameworkPlanInputs
): Promise<FrameworkPlan> {
  const { version, projectDir } = inputs;
  const answer = await inputs.peers();
  if (answer.kind === "unreadable") {
    return {
      moves: [],
      notes: [
        `The registry could not be asked which Next.js and React nextly ${version} supports (${answer.why}), so next, react and react-dom were left as they are. If \`nextly migrate\` then says one is outside its range, install a version inside it.`,
      ],
    };
  }
  const problems = frameworkVersionProblems(
    projectDir,
    (root, name) => inputs.installed(root, name) ?? null,
    frameworkRanges(answer.peers)
  );
  const plan: FrameworkPlan = { moves: [], notes: [] };
  for (const problem of problems) {
    const { name, installed, supported } = problem;
    const outside = `${name} ${installed} is outside the range nextly ${version} supports (${supported})`;
    const declared = declarationsOf(inputs.manifest, name);
    const unmovable = declared.find(declaration => !declaration.fromRegistry);
    if (declared.length === 0 || unmovable !== undefined) {
      plan.notes.push(
        unmovable === undefined
          ? `${outside}, and this project's \`package.json\` does not declare it, so it was left as it is: install a version of ${name} inside ${supported}.`
          : `${outside}, and \`package.json\` declares it as \`${unmovable.spec}\`, which is not a version of the registry, so it was left as it is: install a version of ${name} inside ${supported}.`
      );
      continue;
    }
    const releases = await inputs.releases(name);
    if (releases.kind !== "found") {
      plan.notes.push(
        `${outside}, and the registry could not be asked which versions of ${name} exist${releases.kind === "unreadable" ? ` (${releases.why})` : ""}, so it was left as it is: install a version of ${name} inside ${supported}.`
      );
      continue;
    }
    const to = maxSatisfying([...releases.releases.versions], supported);
    if (to === null) {
      plan.notes.push(
        `${outside}, and the registry holds no version of ${name} inside it, so it was left as it is.`
      );
      continue;
    }
    plan.moves.push({
      name,
      declarations: declared.map(({ section, spec }) => ({
        section,
        spec: declaredLike(spec, to),
      })),
      from: installed,
      to,
      supported,
    });
  }
  return plan;
}
