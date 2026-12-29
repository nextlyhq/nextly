/**
 * The start-up checks of what binds a declaration to releases: its old command
 * names, its old agent tool names, and the version of its result's shape.
 *
 * @module operations/release-checks
 */
// Each function on its own: semver's root loads every one it has.
import compareVersions from "semver/functions/compare.js";
import incrementVersion from "semver/functions/inc.js";
import parseVersion from "semver/functions/parse.js";
import validVersion from "semver/functions/valid.js";

import {
  commandProblems,
  isNonEmptyText,
  quoted,
  type DefinitionCheck,
} from "./declaration-words";
import type { OperationDefinition } from "./definition";

/**
 * The earliest release an old command name added in `addedIn` may be removed from: three releases
 * after it (the prerelease number for a prerelease, the patch otherwise) and, for one added in a
 * prerelease before the first beta, not before that beta. Alpha releases can come days apart, so
 * three of them alone would not give a script that types the old name time to change.
 */
function earliestOldNameRemoval(addedIn: string): string | null {
  const parsed = parseVersion(addedIn);
  if (parsed === null) return null;
  const prerelease = parsed.prerelease.length > 0;
  let threeOn: string | null = addedIn;
  for (let release = 0; release < 3 && threeOn !== null; release++) {
    threeOn = incrementVersion(threeOn, prerelease ? "prerelease" : "patch");
  }
  if (threeOn === null || !prerelease) return threeOn;
  const firstBeta = `${parsed.major}.${parsed.minor}.${parsed.patch}-beta.0`;
  return compareVersions(threeOn, firstBeta) < 0 ? firstBeta : threeOn;
}

/**
 * Why one old command name's releases do not keep it long enough, or undefined where they do:
 * each must be a version, and the earliest release that may remove it no sooner than
 * `earliestOldNameRemoval`, both releases named so the declaration can be fixed.
 */
function oldNameReleaseProblem(
  words: readonly string[],
  addedIn: string,
  removableFrom: string
): string | undefined {
  const name = `"nextly ${words.join(" ")}"`;
  const notVersion = [addedIn, removableFrom].find(
    release => validVersion(release) === null
  );
  if (notVersion !== undefined) {
    return `its old name ${name} names ${quoted(notVersion)} as a release, which is not a version`;
  }
  const earliest = earliestOldNameRemoval(addedIn);
  if (earliest !== null && compareVersions(removableFrom, earliest) < 0) {
    return `its old name ${name} may be removed from ${removableFrom}, before ${earliest}: an old name is kept until the first beta and for at least three releases after the one that renamed it (${addedIn})`;
  }
  return undefined;
}

/** One old name's problems: its words, then the releases that bound it. */
function oldNameProblems(alias: OperationDefinition["aliases"][number]) {
  const problems = commandProblems(alias?.command, "old name");
  if (
    !isNonEmptyText(alias?.addedIn) ||
    !isNonEmptyText(alias?.removableFrom)
  ) {
    problems.push(
      "an old name does not say the release that added it and the earliest that may remove it"
    );
    return problems;
  }
  // The releases are read only once the words could be, so the problem can name the old name.
  if (problems.length > 0) return problems;
  const release = oldNameReleaseProblem(
    alias.command,
    alias.addedIn,
    alias.removableFrom
  );
  return release === undefined ? problems : [...problems, release];
}

/** Its old names, each with the releases that bound it. */
export const aliasesProblems: DefinitionCheck = op => {
  if (!Array.isArray(op.aliases)) return ["it does not list its old names"];
  return op.aliases.flatMap(oldNameProblems);
};

/**
 * The version of its result's shape, which `--json` names it by
 * (`nextly.<id>/<version>`): a whole number from 1.
 */
export const versionProblems: DefinitionCheck = op =>
  Number.isInteger(op.version) && op.version >= 1
    ? []
    : [`its version is ${quoted(op.version)}, not a whole number from 1`];

/**
 * Why one old agent tool name's releases do not hold it long enough, or
 * undefined where they do: each must be a version, and the earliest release
 * that may remove it at least the next minor release after the one that added
 * it, so agents calling the old name get a whole minor release to move.
 */
function toolNameAliasReleaseProblem(
  name: string,
  addedIn: string,
  removableFrom: string
): string | undefined {
  const notVersion = [addedIn, removableFrom].find(
    release => validVersion(release) === null
  );
  if (notVersion !== undefined) {
    return `its old agent tool name "${name}" names ${quoted(notVersion)} as a release, which is not a version`;
  }
  const nextMinor = incrementVersion(addedIn, "minor");
  if (nextMinor === null || compareVersions(removableFrom, nextMinor) < 0) {
    return `its old agent tool name "${name}" may be removed from ${removableFrom}, less than one minor release after ${addedIn}`;
  }
  return undefined;
}

/**
 * Its old agent tool names, when it declares any: each with its name and the
 * releases that bound it. The names themselves are held to the tool-name rule
 * with the current ones (`tool-names.ts`).
 */
export const toolNameAliasesProblems: DefinitionCheck = op => {
  if (op.toolNameAliases === undefined) return [];
  if (!Array.isArray(op.toolNameAliases)) {
    return [
      `its old agent tool names are ${quoted(op.toolNameAliases)}, not a list`,
    ];
  }
  return op.toolNameAliases.flatMap((alias: unknown) => {
    const { name, addedIn, removableFrom } = (alias ?? {}) as Record<
      string,
      unknown
    >;
    if (
      !isNonEmptyText(name) ||
      !isNonEmptyText(addedIn) ||
      !isNonEmptyText(removableFrom)
    ) {
      return [
        "an old agent tool name does not say its name, the release that added it and the earliest that may remove it",
      ];
    }
    const problem = toolNameAliasReleaseProblem(name, addedIn, removableFrom);
    return problem === undefined ? [] : [problem];
  });
};
