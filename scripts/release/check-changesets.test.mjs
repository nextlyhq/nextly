import { execFileSync, spawn } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vitest";

import {
  baseOption,
  checkChangesets,
  declaredReleases,
  departureEdits,
  fixedGroupShape,
  groupMatchesWorkspace,
  lockstepPackages,
  onlyDropsDeparted,
  parseCatFileBatch,
  pathsToCheck,
  problemsWith,
  readAtRef,
  releasedIn,
} from "./check-changesets.mjs";

/** A lockstep group small enough to read, shaped like the real one. */
const CONFIG = JSON.stringify({
  fixed: [["nextly", "@nextlyhq/ui", "@nextlyhq/builder"]],
});
const MEMBERS = ["nextly", "@nextlyhq/ui", "@nextlyhq/builder"];

/** A workspace whose every package is one the group is supposed to contain. */
const WORKSPACE = { all: MEMBERS, underPackagesDir: MEMBERS };

/**
 * The same workspace plus an app, which is the shape the real repository has:
 * in the workspace, versioned on its own line, deliberately NOT on the train.
 */
const WITH_AN_APP = {
  all: [...MEMBERS, "playground"],
  underPackagesDir: MEMBERS,
};

const PACKAGES = lockstepPackages(CONFIG, WORKSPACE.all);

/** A changeset naming the given `package: bump` pairs. */
function changeset(pairs, body = "Something changed.") {
  const frontmatter = pairs.map(([name, bump]) => `"${name}": ${bump}`);
  return `---\n${frontmatter.join("\n")}\n---\n\n${body}\n`;
}

const COMPLETE = changeset(PACKAGES.map(name => [name, "patch"]));

describe("reading the group", () => {
  it("flattens the fixed array", () => {
    expect(PACKAGES).toEqual(["nextly", "@nextlyhq/ui", "@nextlyhq/builder"]);
  });

  it("refuses to check anything when the config declares no group", () => {
    // A guard that passes because it found nothing to check is worse than no
    // guard: it reports success on every changeset for as long as the config is
    // broken.
    const problems = checkChangesets(["a.md"], () => COMPLETE, "{}", WORKSPACE);
    expect(problems).toHaveLength(1);
    expect(problems[0]).toContain("no `fixed` group");
  });
});

describe("a complete changeset", () => {
  it("has nothing wrong with it", () => {
    // The control. Without it every assertion below could pass because the check
    // rejects everything.
    expect(problemsWith("a.md", COMPLETE, PACKAGES)).toEqual([]);
  });

  it("does not care what order the packages are in", () => {
    const reordered = changeset(
      [...PACKAGES].reverse().map(name => [name, "patch"])
    );
    expect(problemsWith("a.md", reordered, PACKAGES)).toEqual([]);
  });

  it("accepts the unquoted spelling an unscoped package may use", () => {
    const mixed = `---\nnextly: patch\n"@nextlyhq/ui": patch\n"@nextlyhq/builder": patch\n---\n\nBody.\n`;
    expect(problemsWith("a.md", mixed, PACKAGES)).toEqual([]);
  });
});

describe("the omission this exists for", () => {
  it("names every package that is missing, not just the first", () => {
    // Reporting one at a time turns a frontmatter written against an older group
    // into as many CI rounds as it has gaps.
    const partial = changeset([["nextly", "patch"]]);
    const problems = problemsWith("a.md", partial, PACKAGES);

    expect(problems).toHaveLength(1);
    expect(problems[0]).toContain("@nextlyhq/ui");
    expect(problems[0]).toContain("@nextlyhq/builder");
    expect(problems[0]).toContain("missing 2 of 3");
  });

  it("catches the one-package gap a new group member leaves", () => {
    // The shape a growing group produces: a frontmatter generated from the config
    // BEFORE a package joined it, so it is complete against the config it was
    // written from and short against the current one.
    const beforeBuilder = changeset([
      ["nextly", "patch"],
      ["@nextlyhq/ui", "patch"],
    ]);
    const problems = problemsWith("a.md", beforeBuilder, PACKAGES);

    expect(problems).toHaveLength(1);
    expect(problems[0]).toContain("@nextlyhq/builder");
    expect(problems[0]).not.toContain("@nextlyhq/ui");
  });
});

describe("what else a frontmatter can get wrong", () => {
  it("rejects a package the group does not contain", () => {
    const stale = changeset([
      ...PACKAGES.map(name => [name, "patch"]),
      ["@nextlyhq/departed", "patch"],
    ]);
    const problems = problemsWith("a.md", stale, PACKAGES);

    expect(problems).toHaveLength(1);
    expect(problems[0]).toContain("@nextlyhq/departed");
  });

  it("rejects a bump other than patch", () => {
    // The group takes the largest bump in the release, so one `minor` moves every
    // package's version, not just the one it is written beside.
    const minor = changeset([
      ["nextly", "minor"],
      ["@nextlyhq/ui", "patch"],
      ["@nextlyhq/builder", "patch"],
    ]);
    const problems = problemsWith("a.md", minor, PACKAGES);

    expect(problems).toHaveLength(1);
    expect(problems[0]).toContain("nextly: minor");
  });

  it("reports several problems together", () => {
    const bad = changeset([
      ["nextly", "minor"],
      ["@nextlyhq/departed", "patch"],
    ]);
    expect(problemsWith("a.md", bad, PACKAGES)).toHaveLength(3);
  });
});

describe("the group against the workspace", () => {
  it("accepts a group that matches", () => {
    // The control, and the state the repository is in today.
    expect(groupMatchesWorkspace(PACKAGES, WORKSPACE)).toEqual([]);
  });

  it("accepts a group that leaves an app out of the train", () => {
    // The other control, and the one the real config relies on: a workspace
    // package outside packages/ is not a gap in the group. A check measuring the
    // group against the whole workspace would report `playground` on every run.
    expect(groupMatchesWorkspace(PACKAGES, WITH_AN_APP)).toEqual([]);
  });

  it("catches a package the config was never told about", () => {
    // The drift the config cannot see about itself: a PR adds a package under
    // packages/ and every changeset in it names the old members, so all of them
    // pass while the new package is stranded on the next train.
    const problems = groupMatchesWorkspace(PACKAGES, {
      all: [...MEMBERS, "@nextlyhq/newcomer"],
      underPackagesDir: [...MEMBERS, "@nextlyhq/newcomer"],
    });

    expect(problems).toHaveLength(1);
    expect(problems[0]).toContain("@nextlyhq/newcomer");
    expect(problems[0]).toContain("missing");
  });

  it("catches a name in the group that no package answers to", () => {
    // A rename or a deletion the config still believes in. Changesets refuses a
    // release on an unknown package in `fixed`.
    const problems = groupMatchesWorkspace(
      [...PACKAGES, "@nextlyhq/departed"],
      WORKSPACE
    );

    expect(problems).toHaveLength(1);
    expect(problems[0]).toContain("@nextlyhq/departed");
    expect(problems[0]).toContain("refuses a release");
  });

  it("separates a group reaching outside packages/ from a name that resolves to nothing", () => {
    // Two different outcomes, so they cannot share a sentence. A name nothing
    // answers to fails the release; a name answering to an app succeeds it, at
    // whatever version that app happens to carry.
    const problems = groupMatchesWorkspace(
      [...PACKAGES, "playground", "@nextlyhq/departed"],
      WITH_AN_APP
    );

    expect(problems).toHaveLength(2);
    const reaches = problems.find(problem => problem.includes("playground"));
    expect(reaches).toContain("not under packages/");
    expect(reaches).not.toContain("@nextlyhq/departed");

    const unknown = problems.find(problem =>
      problem.includes("@nextlyhq/departed")
    );
    expect(unknown).toContain("refuses a release");
    expect(unknown).not.toContain("playground");
  });

  it("is asked even when the pull request touches no changeset", () => {
    // The PR that adds a package is often exactly the one with no changeset of
    // its own, so an early return on an empty list would skip the check that
    // matters most.
    const problems = checkChangesets([], () => "", CONFIG, {
      all: [...MEMBERS, "@nextlyhq/newcomer"],
      underPackagesDir: [...MEMBERS, "@nextlyhq/newcomer"],
    });

    expect(problems).toHaveLength(1);
    expect(problems[0]).toContain("@nextlyhq/newcomer");
  });
});

describe("frontmatter spellings the release tooling accepts", () => {
  it("reads single-quoted names", () => {
    // Refusing this would block a compliant PR over a spelling the release
    // tooling reads without complaint.
    const single = `---\n'nextly': patch\n'@nextlyhq/ui': patch\n'@nextlyhq/builder': patch\n---\n\nBody.\n`;
    expect(problemsWith("a.md", single, PACKAGES)).toEqual([]);
  });

  it("reads a quoted bump", () => {
    const quotedBump = `---\n"nextly": "patch"\n"@nextlyhq/ui": 'patch'\n"@nextlyhq/builder": patch\n---\n\nBody.\n`;
    expect(problemsWith("a.md", quotedBump, PACKAGES)).toEqual([]);
  });

  it("reads comments, whole-line and trailing", () => {
    const commented = `---\n# why this exists\n"nextly": patch # the core\n"@nextlyhq/ui": patch\n"@nextlyhq/builder": patch\n---\n\nBody.\n`;
    expect(problemsWith("a.md", commented, PACKAGES)).toEqual([]);
  });
});

describe("frontmatter the release tooling refuses", () => {
  it("refuses a closing delimiter with anything after it", () => {
    // `---junk` does not close the block, so everything below it is frontmatter
    // as far as Changesets is concerned. A reader that stops at the first three
    // dashes reports the file as complete while the release tooling rejects it.
    const junk = `---\n"nextly": patch\n"@nextlyhq/ui": patch\n"@nextlyhq/builder": patch\n---junk\n\nBody.\n`;
    expect(declaredReleases(junk)).toBeUndefined();
  });

  it("refuses a duplicate key rather than taking the last one", () => {
    // YAML's own answer is last-wins, which would let a compliant-looking
    // `"nextly": patch` sit above a `"nextly": major` that decides the release.
    const duplicated = `---\n"nextly": patch\n"nextly": major\n"@nextlyhq/ui": patch\n"@nextlyhq/builder": patch\n---\n\nBody.\n`;
    expect(declaredReleases(duplicated)).toBeUndefined();
  });

  it("refuses inconsistent indentation", () => {
    // Valid-looking to any reader that trims each line, and rejected by the
    // release tooling as `bad indentation of a mapping entry`. A file like this
    // merging is a release that fails after a version PR is already in.
    const indented = `---\n"nextly": patch\n  "@nextlyhq/ui": patch\n"@nextlyhq/builder": patch\n---\n\nBody.\n`;
    expect(declaredReleases(indented)).toBeUndefined();
  });

  it("reports a well-formed changeset that names nothing", () => {
    // Distinct from unreadable: the file parses, it just releases nothing. The
    // cause is a changeset someone forgot to fill in rather than one generated
    // against an older group, so it gets its own sentence.
    const empty = `---\n---\n\nBody.\n`;
    expect(declaredReleases(empty)?.size).toBe(0);
    expect(problemsWith("a.md", empty, PACKAGES)).toEqual([
      expect.stringContaining("declares no packages at all"),
    ]);
  });

  it("refuses an entry with no bump at all", () => {
    const noBump = `---\n"nextly":\n"@nextlyhq/ui": patch\n"@nextlyhq/builder": patch\n---\n\nBody.\n`;
    expect(declaredReleases(noBump)).toBeUndefined();
  });
});

describe("a file this cannot read", () => {
  it("is reported rather than treated as naming nothing wrong", () => {
    // The failure mode worth naming: a tolerant parser answers "no releases" for
    // a broken frontmatter, and "no releases" and "every release" are opposite
    // answers that a missing-package check would score the same way.
    expect(problemsWith("a.md", "No frontmatter here.\n", PACKAGES)).toEqual([
      expect.stringContaining("frontmatter is missing"),
    ]);
  });

  it("is reported when a line inside the frontmatter is malformed", () => {
    const broken = `---\n"nextly" patch\n---\n\nBody.\n`;
    expect(problemsWith("a.md", broken, PACKAGES)).toEqual([
      expect.stringContaining("cannot read"),
    ]);
  });

  it("reads a frontmatter written with CRLF line endings", () => {
    // A changeset can be authored on Windows, and a check that only splits on
    // `\n` would read `patch\r` as a bump that is not `patch` and reject every
    // one of them.
    const crlf = COMPLETE.replace(/\n/g, "\r\n");
    expect(declaredReleases(crlf)?.get("nextly")).toBe("patch");
    expect(problemsWith("a.md", crlf, PACKAGES)).toEqual([]);
  });
});

describe("the shape of the fixed group itself", () => {
  it("accepts the one array of names this repository uses", () => {
    expect(fixedGroupShape({ fixed: [["a", "b", "c"]] })).toEqual([]);
    // No `fixed` at all is not a shape error; the caller reports it separately.
    expect(fixedGroupShape({})).toEqual([]);
  });

  it("refuses a flat array", () => {
    // Flattening answers the same set for `[["a","b"]]` and `["a","b"]`, so every
    // check downstream reports success while the release tooling refuses the file.
    const problems = fixedGroupShape({ fixed: ["a", "b"] });
    expect(problems).toHaveLength(1);
    expect(problems[0]).toContain("array of ARRAYS");
  });

  it("refuses more than one group", () => {
    // Changesets allows several disjoint groups; this repository has exactly one.
    // Flattening answers the same set either way, so a split config reads as
    // complete while a release can advance one group and leave the other behind.
    const problems = fixedGroupShape({ fixed: [["a", "b"], ["c"]] });
    expect(problems).toHaveLength(1);
    expect(problems[0]).toContain("2 groups");
  });

  it("refuses a group holding something that is not a name", () => {
    const problems = fixedGroupShape({ fixed: [["a", 7]] });
    expect(problems).toHaveLength(1);
    expect(problems[0]).toContain("not a package name");
  });

  it("reports the shape ALONE, without answers derived from it", () => {
    // A group whose shape is wrong flattens to something that looks right, so
    // reporting the coverage answers beside it would be reporting a reading the
    // release tooling does not share.
    const problems = checkChangesets(
      [],
      () => "",
      JSON.stringify({ fixed: ["nextly", "@nextlyhq/ui"] }),
      WORKSPACE
    );
    expect(problems).toHaveLength(1);
    expect(problems[0]).toContain("array of ARRAYS");
  });
});

describe("a group written with globs", () => {
  it("expands a pattern against the workspace", () => {
    // `fixed` accepts patterns, and `@changesets/config` expands each entry with
    // `micromatch.isMatch` before validating. Comparing the raw entries would
    // report every matching package as missing and the pattern as unknown, which
    // on a config written this way rejects every pull request.
    const globbed = JSON.stringify({ fixed: [["nextly", "@nextlyhq/*"]] });
    expect(lockstepPackages(globbed, WORKSPACE.all).sort()).toEqual(
      [...MEMBERS].sort()
    );
  });

  it("honours a negated entry, which only means anything in company", () => {
    // `micromatch` is given the WHOLE group in one call, the way
    // `@changesets/config` does it. Evaluating each pattern alone and unioning
    // the results would let `**` put back what `!…` excluded.
    const negated = JSON.stringify({ fixed: [["**", "!@nextlyhq/builder"]] });
    expect(lockstepPackages(negated, WORKSPACE.all).sort()).toEqual([
      "@nextlyhq/ui",
      "nextly",
    ]);
  });

  it("reports a pattern that matches nothing by the name it was written as", () => {
    const globbed = JSON.stringify({ fixed: [["@nowhere/*"]] });
    expect(lockstepPackages(globbed, WORKSPACE.all)).toEqual(["@nowhere/*"]);
  });

  it("does not report the workspace as missing when a glob covers it", () => {
    const globbed = JSON.stringify({ fixed: [["nextly", "@nextlyhq/*"]] });
    expect(checkChangesets([], () => "", globbed, WORKSPACE)).toEqual([]);
  });

  it("expands a broad pattern over the packages a release resolves, not one directory", () => {
    // The gap this closes. `**` reaches every package Changesets enumerates,
    // which includes the ones outside packages/. Expanding it against the
    // packages/ listing alone answers with exact coverage, so a changeset naming
    // only those packages passes here and the release widens underneath it.
    const globbed = JSON.stringify({ fixed: [["**"]] });

    expect(lockstepPackages(globbed, WITH_AN_APP.all).sort()).toEqual(
      [...WITH_AN_APP.all].sort()
    );

    const problems = checkChangesets([], () => "", globbed, WITH_AN_APP);
    expect(problems).toHaveLength(1);
    expect(problems[0]).toContain("playground");
    expect(problems[0]).toContain("not under packages/");
  });

  it("still accepts a broad pattern in a workspace that is only packages/", () => {
    // The other direction, so the case above cannot pass by rejecting `**` on
    // sight: with nothing outside packages/ to reach, the same group is correct.
    const globbed = JSON.stringify({ fixed: [["**"]] });
    expect(checkChangesets([], () => "", globbed, WORKSPACE)).toEqual([]);
  });
});

describe("which files count as changesets", () => {
  it("skips what Changesets itself skips", () => {
    // `@changesets/read` filters on
    // `!startsWith(".") && endsWith(".md") && !/^README\.md$/i`. A docs-only PR
    // touching any of these must not be told its documentation is malformed
    // frontmatter.
    expect(
      pathsToCheck(
        [],
        [
          ".changeset/real-one.md",
          ".changeset/README.md",
          ".changeset/readme.md",
          ".changeset/.template.md",
          ".changeset/config.json",
        ].join("\n")
      )
    ).toEqual([".changeset/real-one.md"]);
  });

  it("applies the same rule to arguments", () => {
    expect(pathsToCheck([".changeset/readme.md"], "")).toEqual([]);
  });
});

describe("where the file list comes from", () => {
  it("prefers arguments when it is given them", () => {
    expect(pathsToCheck(["a.md", "b.md"], "never.md")).toEqual([
      "a.md",
      "b.md",
    ]);
  });

  it("reads stdin when there are no arguments", () => {
    expect(pathsToCheck([], ".changeset/a.md\n.changeset/b.md\n")).toEqual([
      ".changeset/a.md",
      ".changeset/b.md",
    ]);
  });

  it("reads an empty pipe as nothing to do", () => {
    // The ordinary PR touches no changeset, so the pipe delivers an empty
    // string. Reading that as one path named "" would fail every such build on a
    // file that does not exist.
    expect(pathsToCheck([], "")).toEqual([]);
    expect(pathsToCheck([], "\n")).toEqual([]);
  });

  it("ignores anything that is not a changeset", () => {
    expect(pathsToCheck([], ".changeset/a.md\npackage.json\n")).toEqual([
      ".changeset/a.md",
    ]);
  });
});

describe("what the check is pointed at", () => {
  it("checks every path it is given", () => {
    const files = {
      "good.md": COMPLETE,
      "bad.md": changeset([["nextly", "patch"]]),
    };
    const problems = checkChangesets(
      ["good.md", "bad.md"],
      path => files[path],
      CONFIG,
      WORKSPACE
    );

    expect(problems).toHaveLength(1);
    expect(problems[0]).toContain("bad.md");
  });

  it("passes when it is given nothing", () => {
    // The ordinary PR touches no changeset — a test-only or docs-only one gets
    // none at all — and that must not be a failure.
    expect(checkChangesets([], () => "", CONFIG, WORKSPACE)).toEqual([]);
  });
});

describe("a changeset edited only because a package left the workspace", () => {
  // Written when the group was `nextly`, `@nextlyhq/ui` and a package since
  // removed, so it predates `@nextlyhq/builder`: the backlog's shape.
  const BEFORE = changeset([
    ["nextly", "patch"],
    ["@nextlyhq/ui", "patch"],
    ["@nextlyhq/departed", "patch"],
  ]);
  const AFTER = changeset([
    ["nextly", "patch"],
    ["@nextlyhq/ui", "patch"],
  ]);

  it("is recognised when the only change is the departed name", () => {
    expect(onlyDropsDeparted(BEFORE, AFTER, WORKSPACE.all)).toBe(true);
  });

  it("is not held to a group it predates, and an unexempted read of it is", () => {
    // The pair separates the exemption from a check that passes anything: the
    // same file, judged in full, is missing `@nextlyhq/builder`.
    const read = () => AFTER;
    expect(
      checkChangesets(["a.md"], read, CONFIG, WORKSPACE, new Set(["a.md"]))
    ).toEqual([]);
    const full = checkChangesets(["a.md"], read, CONFIG, WORKSPACE);
    expect(full).toHaveLength(1);
    expect(full[0]).toContain("@nextlyhq/builder");
  });

  it("keeps every other check: a bump other than patch is still reported", () => {
    const minorBefore = changeset([
      ["nextly", "minor"],
      ["@nextlyhq/departed", "patch"],
    ]);
    const minorAfter = changeset([["nextly", "minor"]]);
    expect(onlyDropsDeparted(minorBefore, minorAfter, WORKSPACE.all)).toBe(
      true
    );
    const problems = checkChangesets(
      ["a.md"],
      () => minorAfter,
      CONFIG,
      WORKSPACE,
      new Set(["a.md"])
    );
    expect(problems).toHaveLength(1);
    expect(problems[0]).toContain("nextly: minor");
  });

  it("is still one when the summary only gained or lost whitespace", () => {
    // The commit hook formats every staged Markdown file, so a departure edit
    // can arrive with a blank line Prettier added.
    const reflowed = AFTER.replace(
      "Something changed.",
      "Something\n\nchanged."
    );
    expect(onlyDropsDeparted(BEFORE, reflowed, WORKSPACE.all)).toBe(true);
  });

  it("is not one when the summary changed too", () => {
    const reworded = AFTER.replace("Something changed.", "Something else.");
    expect(onlyDropsDeparted(BEFORE, reworded, WORKSPACE.all)).toBe(false);
  });

  it("is not one when a bump changed too", () => {
    const bumped = changeset([
      ["nextly", "minor"],
      ["@nextlyhq/ui", "patch"],
    ]);
    expect(onlyDropsDeparted(BEFORE, bumped, WORKSPACE.all)).toBe(false);
  });

  it("is not one when a package was added", () => {
    const widened = changeset([
      ["nextly", "patch"],
      ["@nextlyhq/ui", "patch"],
      ["@nextlyhq/builder", "patch"],
    ]);
    expect(onlyDropsDeparted(BEFORE, widened, WORKSPACE.all)).toBe(false);
  });

  it("is not one when the name taken out still belongs to the workspace", () => {
    // Dropping a package that is still here is an author narrowing a changeset,
    // which is exactly what coverage exists to catch.
    const withUi = changeset([
      ["nextly", "patch"],
      ["@nextlyhq/ui", "patch"],
    ]);
    const withoutUi = changeset([["nextly", "patch"]]);
    expect(onlyDropsDeparted(withUi, withoutUi, WORKSPACE.all)).toBe(false);
  });

  it("is not one when nothing was taken out", () => {
    expect(onlyDropsDeparted(AFTER, AFTER, WORKSPACE.all)).toBe(false);
  });

  it("is not one when either side cannot be read", () => {
    expect(onlyDropsDeparted("no frontmatter", AFTER, WORKSPACE.all)).toBe(
      false
    );
    expect(onlyDropsDeparted(BEFORE, "no frontmatter", WORKSPACE.all)).toBe(
      false
    );
  });

  it("never covers an added changeset, which has no base to compare", () => {
    const files = { "old.md": AFTER, "new.md": AFTER };
    const atBase = { "old.md": BEFORE };
    expect(
      departureEdits(
        ["old.md", "new.md"],
        path => files[path],
        path => atBase[path],
        WORKSPACE.all
      )
    ).toEqual(new Set(["old.md"]));
  });
});

describe("reading changesets at the base commit", () => {
  it("reads blobs by their size in bytes and leaves out a path that was missing", () => {
    // "é" is two bytes: a size read as characters would cut the next header.
    const first = Buffer.from('---\n"nextly": patch\n---\n\nCafé.\n');
    const output = Buffer.concat([
      Buffer.from(`${"a".repeat(40)} blob ${first.length}\n`),
      first,
      Buffer.from("\nHEAD:.changeset/new.md missing\n"),
    ]);
    const texts = parseCatFileBatch(output, [
      ".changeset/old.md",
      ".changeset/new.md",
    ]);
    expect(texts.get(".changeset/old.md")).toBe(first.toString("utf8"));
    expect(texts.has(".changeset/new.md")).toBe(false);
  });

  it("reads a real repository's files at a commit", () => {
    const committed = changeset([["nextly", "patch"]]);
    const repo = mkdtempSync(join(tmpdir(), "check-changesets-"));
    try {
      const git = (...args) =>
        execFileSync("git", args, { cwd: repo, encoding: "utf8" }).trim();
      git("init", "-q", "-b", "main");
      writeFileSync(join(repo, "a.md"), committed);
      git("add", "-A");
      git(
        "-c",
        "user.name=test",
        "-c",
        "user.email=test@example.com",
        "commit",
        "-q",
        "-m",
        "base"
      );
      // The working copy moves on; the base is what was committed.
      writeFileSync(join(repo, "a.md"), COMPLETE);
      const texts = readAtRef("HEAD", ["a.md", "b.md"], repo);
      expect(texts.get("a.md")).toBe(committed);
      expect(texts.has("b.md")).toBe(false);
      // lint-staged passes absolute paths; each is answered under the path
      // it was given.
      const absolute = join(repo, "a.md");
      expect(readAtRef("HEAD", [absolute], repo).get(absolute)).toBe(committed);
      expect(() => readAtRef("no-such-ref", ["a.md"], repo)).toThrow(
        "names no commit"
      );
    } finally {
      rmSync(repo, { recursive: true, force: true });
    }
  });
});

describe("the --base option", () => {
  it("is taken out of the arguments, leaving the paths", () => {
    expect(baseOption(["--base", "HEAD^1", "a.md"])).toEqual({
      base: "HEAD^1",
      rest: ["a.md"],
    });
  });

  it("is absent from a hand-run, which then judges every file in full", () => {
    expect(baseOption(["a.md"])).toEqual({ base: undefined, rest: ["a.md"] });
  });

  it("refuses to run without the commit it names", () => {
    expect(() => baseOption(["--base"])).toThrow("needs the commit");
  });
});

describe("changesets a prerelease has already used", () => {
  /** A `pre.json` in the given mode, listing the given changeset ids as used. */
  const preState = (mode, changesets) =>
    JSON.stringify({ mode, tag: "alpha", initialVersions: {}, changesets });

  const RELEASED = ".changeset/released-before-the-group-grew.md";
  const TODAYS = ".changeset/written-today.md";

  it("names the ones pre.json lists, by id", () => {
    expect(
      releasedIn(
        [RELEASED, TODAYS],
        preState("pre", ["released-before-the-group-grew"])
      )
    ).toEqual(new Set([RELEASED]));
  });

  it("matches the whole id, not a name it begins or ends with", () => {
    expect(
      releasedIn(
        [".changeset/written-today-too.md", ".changeset/not-written-today.md"],
        preState("pre", ["written-today"])
      )
    ).toEqual(new Set());
  });

  it("names none while leaving pre mode, which reads them all", () => {
    expect(
      releasedIn(
        [RELEASED],
        preState("exit", ["released-before-the-group-grew"])
      )
    ).toEqual(new Set());
  });

  it("names none outside pre mode, where there is no pre.json", () => {
    expect(releasedIn([RELEASED], null)).toEqual(new Set());
  });

  it("is not held to a group that grew after it, and a new one still is", () => {
    const short = changeset([["nextly", "patch"]]);
    const released = releasedIn(
      [RELEASED, TODAYS],
      preState("pre", ["released-before-the-group-grew"])
    );
    const problems = checkChangesets(
      [RELEASED, TODAYS],
      () => short,
      CONFIG,
      WORKSPACE,
      released
    );
    expect(problems).toHaveLength(1);
    expect(problems[0]).toContain(`${TODAYS}: missing 2 of 3`);
  });

  it("keeps every other check, since a release still reads it", () => {
    // Changesets checks each file's packages against the workspace before it
    // sets the used ones aside, so a name no package answers to still fails.
    const stray = changeset([
      ...PACKAGES.map(name => [name, "patch"]),
      ["@nextlyhq/departed", "patch"],
    ]);
    const problems = checkChangesets(
      [RELEASED],
      () => stray,
      CONFIG,
      WORKSPACE,
      releasedIn(
        [RELEASED],
        preState("pre", ["released-before-the-group-grew"])
      )
    );
    expect(problems).toHaveLength(1);
    expect(problems[0]).toContain("@nextlyhq/departed");
  });
});

describe("running the script", () => {
  const SCRIPT = fileURLToPath(
    new URL("./check-changesets.mjs", import.meta.url)
  );

  /**
   * Runs the script with `args`, its stdin a pipe that is written `input` and
   * ended only when `endStdin` says so, and answers how it ended, or "still
   * running" when it has not within `waitMs`.
   */
  function run(args, { endStdin, input = "", waitMs = 15_000 }) {
    return new Promise(resolve => {
      const child = spawn(process.execPath, [SCRIPT, ...args], {
        stdio: ["pipe", "pipe", "pipe"],
      });
      let stdout = "";
      let stderr = "";
      child.stdout.on("data", chunk => (stdout += chunk));
      child.stderr.on("data", chunk => (stderr += chunk));
      const timer = setTimeout(() => {
        child.kill();
        resolve("still running");
      }, waitMs);
      child.on("exit", code => {
        clearTimeout(timer);
        resolve({ code, stdout, stderr });
      });
      if (input !== "") child.stdin.write(input);
      if (endStdin) child.stdin.end();
    });
  }

  it("ends with files as arguments while stdin stays open and silent", async () => {
    // As the commit hook calls it from a background shell: arguments name the
    // files, and stdin is a pipe nobody writes to or closes.
    const result = await run(["package.json"], { endStdin: false });
    expect(result).toMatchObject({
      code: 0,
      stdout: expect.stringContaining("No changesets added or edited"),
    });
  }, 20_000);

  it("still reads the list from stdin when no argument is given", async () => {
    // As CI calls it: only `--base` as an argument, the list piped in, then
    // the pipe closed. The one path piped names no file, so only a script
    // that read it fails, naming it.
    const result = await run(["--base", "HEAD"], {
      endStdin: true,
      input: ".changeset/piped-in-and-never-written.md\n",
    });
    expect(result).toMatchObject({
      code: 1,
      stderr: expect.stringContaining("piped-in-and-never-written.md"),
    });
  }, 20_000);
});

describe("how a changeset marks an upgrade step", () => {
  const withBody = body =>
    changeset(
      PACKAGES.map(name => [name, "patch"]),
      body
    );

  it("takes a paragraph starting **Compatibility:**", () => {
    const body =
      "A production boot refuses a plugin never installed.\n\n**Compatibility:** run `nextly plugins install <name>` first.";
    expect(problemsWith("a.md", withBody(body), PACKAGES)).toEqual([]);
  });

  // Each spelling a changeset in `.changeset/` has used for its upgrade step,
  // beside the one the release notes read and the word used as prose.
  const FOLDER = {
    "marker.md": "Changed.\n\n**Compatibility:** nothing to do.",
    "prose.md":
      "Keeps compatibility with older builds, and this keeps **compatibility** mid-sentence.",
    "heading-2.md": "Changed.\n\n## Compatibility\n\nRun the step.",
    "heading-3.md": "Changed.\n\n### Compatibility\n\nRun the step.",
    "bold-period.md": "Changed.\n\n**Compatibility.** Run the step.",
    "bold-dash.md":
      "Changed.\n\n**Compatibility — field groups** run the step.",
    "bold-sentence.md":
      "Changed.\n\n**Compatibility: history is checked first.** Run the step.",
    "bold-scoped.md":
      "Changed.\n\n**Compatibility (`@nextlyhq/builder`):** run the step.",
    "bold-comma.md":
      "Changed.\n\n**Compatibility, the data-loss consent:** run it.",
    "bold-audience.md":
      "Changed.\n\n**For plugin authors (compatibility):** run the step.",
    "bold-wrapped.md":
      "Changed.\n\n**Compatibility: older builds\nstop.** Run the step.",
    "plain.md": "Changed.\n\nCompatibility: a page already saved keeps it.",
  };
  const read = path => withBody(FOLDER[path]);

  it("refuses every other spelling of it, naming the one to use", () => {
    const paths = Object.keys(FOLDER);
    const problems = checkChangesets(paths, read, CONFIG, WORKSPACE);

    const refused = paths.filter(path =>
      problems.some(problem => problem.startsWith(`${path}:`))
    );
    expect(refused).toEqual(
      paths.filter(path => path !== "marker.md" && path !== "prose.md")
    );
    expect(problems).toHaveLength(refused.length);
    for (const problem of problems) {
      expect(problem).toContain("`**Compatibility:**`");
    }
    expect(problems.find(p => p.startsWith("bold-audience.md:"))).toContain(
      '"**For plugin authors (compatibility):** run the step."'
    );
  });

  it("leaves a released or departure-edited changeset's spelling as it was written", () => {
    // The pair separates the exemption from a check that passes anything: the
    // same file, judged in full, is refused.
    const old = () => withBody(FOLDER["heading-2.md"]);
    expect(
      checkChangesets(["a.md"], old, CONFIG, WORKSPACE, new Set(["a.md"]))
    ).toEqual([]);
    expect(checkChangesets(["a.md"], old, CONFIG, WORKSPACE)).toHaveLength(1);
  });
});
