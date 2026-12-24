/**
 * `check-format.mjs` fails a pull request over a file it adds or changes that
 * the commit hook would have reformatted, and over nothing else.
 *
 * Each claim below is checked against the thing it is about rather than a
 * second copy of the check's reasoning:
 *
 * - which files are "the kinds the hook formats" is checked against
 *   lint-staged itself, running the real `lint-staged.config.mjs` with a
 *   recording `prettier` first on the PATH, so the answer is whatever the hook
 *   would actually hand Prettier;
 * - what the pull request "adds or changes" is checked in a real repository,
 *   with real commits, through the script's own command line;
 * - "formatted" is whatever the repository's Prettier settings say, shown by a
 *   setting that turns one verdict around;
 * - and where CI runs it is read from `ci.yml`.
 *
 * @module check-format.test
 */
import { execFileSync, spawnSync } from "node:child_process";
import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { load } from "js-yaml";
import { afterEach, describe, expect, it } from "vitest";

import {
  changedPaths,
  formattedPatterns,
  selectFormatted,
} from "./check-format.mjs";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.join(HERE, "..");
const SCRIPT = path.join(HERE, "check-format.mjs");
const LINT_STAGED_BIN = fileURLToPath(import.meta.resolve("lint-staged/bin"));

const made = [];

/** A fresh directory, removed after the test. */
function scratch() {
  const dir = realpathSync(mkdtempSync(path.join(tmpdir(), "check-format-")));
  made.push(dir);
  return dir;
}

afterEach(() => {
  for (const dir of made.splice(0))
    rmSync(dir, { recursive: true, force: true });
});

/** Write a file under `dir`, creating its directories. */
function put(dir, file, text) {
  mkdirSync(path.dirname(path.join(dir, file)), { recursive: true });
  writeFileSync(path.join(dir, file), text);
}

/** Run git in `dir`, with an identity so commits work on any machine. */
function git(dir, ...args) {
  return execFileSync(
    "git",
    [
      "-c",
      "user.name=check",
      "-c",
      "user.email=check@example.invalid",
      "-c",
      "commit.gpgsign=false",
      ...args,
    ],
    { cwd: dir, encoding: "utf8" }
  );
}

/** A repository whose first commit holds `files`. */
function repository(files) {
  const dir = scratch();
  git(dir, "init", "-q");
  for (const [file, text] of Object.entries(files)) put(dir, file, text);
  git(dir, "add", "-A");
  git(dir, "commit", "-q", "-m", "base", "--allow-empty");
  return dir;
}

/** Commit whatever is in the working tree as the change under test. */
function commitChange(dir) {
  git(dir, "add", "-A");
  git(dir, "commit", "-q", "-m", "change", "--allow-empty");
}

/** The script's own command line, run in `dir` against the previous commit. */
function check(dir, ...args) {
  const run = spawnSync(
    process.execPath,
    [SCRIPT, ...(args.length ? args : ["--base", "HEAD~1"])],
    {
      cwd: dir,
      encoding: "utf8",
    }
  );
  return { status: run.status, out: run.stdout, err: run.stderr };
}

const FORMATTED_TS = "const value = { a: 1 };\n";
const UNFORMATTED_TS = "const value = {a:1}\n";

describe("which files the check covers: the ones the hook formats", () => {
  it.skipIf(process.platform === "win32")(
    "selects exactly the paths lint-staged hands Prettier under the real configuration",
    async () => {
      // The reference is lint-staged ITSELF, running the repository's own
      // configuration: a `prettier` first on the PATH records what it is
      // given, and `oxlint` and the changeset checker are stood in for, so the
      // run reaches every task. A second matcher written here would agree with
      // the check however both read a pattern.
      const dir = scratch();
      git(dir, "init", "-q");
      put(
        dir,
        "lint-staged.config.mjs",
        readFileSync(path.join(ROOT, "lint-staged.config.mjs"), "utf8")
      );
      put(
        dir,
        "bin/prettier",
        `#!/bin/sh\nfor a in "$@"; do echo "$a" >> "${dir}/prettier.log"; done\n`
      );
      put(dir, "bin/oxlint", "#!/bin/sh\nexit 0\n");
      chmodSync(path.join(dir, "bin/prettier"), 0o755);
      chmodSync(path.join(dir, "bin/oxlint"), 0o755);
      put(dir, "scripts/release/check-changesets.mjs", "process.exit(0);\n");

      const samples = [
        "a.ts",
        "b.tsx",
        "c.js",
        "d.jsx",
        "e.mjs",
        "f.cjs",
        "g.mts",
        "h.json",
        "i.css",
        "j.scss",
        "k.md",
        "l.yml",
        "m.html",
        ".hidden.json",
        ".changeset/note.md",
        "packages/x/src/deep.ts",
        "app/[slug]/page.tsx",
        "docs/guide.mdx",
      ];
      for (const file of samples) put(dir, file, "x\n");
      git(dir, "add", "-A");

      execFileSync(
        process.execPath,
        [LINT_STAGED_BIN, "--no-stash", "--quiet"],
        {
          cwd: dir,
          env: {
            ...process.env,
            PATH: `${path.join(dir, "bin")}${path.delimiter}${process.env.PATH}`,
          },
        }
      );
      const handed = readFileSync(path.join(dir, "prettier.log"), "utf8")
        .split("\n")
        .filter(arg => arg !== "" && !arg.startsWith("-"))
        .map(arg => path.relative(dir, arg).split(path.sep).join("/"))
        .filter(file => samples.includes(file));

      // A floor, so a run in which lint-staged formatted nothing cannot pass
      // by agreeing with a check that selects nothing.
      expect(handed.length).toBeGreaterThanOrEqual(8);
      expect(
        selectFormatted(samples, await formattedPatterns()).sort()
      ).toEqual([...new Set(handed)].sort());
    }
  );

  it("takes a pattern whose commands run Prettier, in each form lint-staged allows", async () => {
    const config = {
      "*.a": "prettier --write",
      "*.b": ["eslint --fix", "prettier --write"],
      "*.c": files => [
        `oxlint ${files.join(" ")}`,
        `prettier --write ${files.join(" ")}`,
      ],
      "*.d": async files => `pnpm exec prettier --check ${files.join(" ")}`,
      "*.e": "oxlint --fix",
      "*.f": files => [`node check.mjs ${files.join(" ")}`],
      "*.g": "eslint --plugin prettier-plugin-x",
    };

    expect(await formattedPatterns(config)).toEqual([
      "*.a",
      "*.b",
      "*.c",
      "*.d",
    ]);
  });

  it("leaves out the changeset pattern, whose command is a checker, not Prettier", async () => {
    const patterns = await formattedPatterns();

    expect(patterns).not.toContain(".changeset/*.md");
    // And the patterns it does take are the hook's own keys, not invented ones.
    const { default: hook } = await import("../lint-staged.config.mjs");
    for (const pattern of patterns)
      expect(Object.keys(hook)).toContain(pattern);
    expect(patterns.length).toBeGreaterThan(0);
  });
});

describe("which paths a change adds or edits", () => {
  it("counts added, copied, modified and type-changed paths, and a rename that edits", () => {
    const output = [
      "M",
      "edited.ts",
      "A",
      "added.ts",
      "D",
      "deleted.ts",
      "R100",
      "old-name.ts",
      "new-name.ts",
      "R087",
      "before.ts",
      "after.ts",
      "C100",
      "source.ts",
      "copy.ts",
      "T",
      "became-a-file.ts",
      "",
    ].join("\0");

    expect(changedPaths(output)).toEqual([
      "edited.ts",
      "added.ts",
      "after.ts",
      "copy.ts",
      "became-a-file.ts",
    ]);
  });

  it("reads nothing from an empty diff", () => {
    expect(changedPaths("")).toEqual([]);
  });
});

describe("the check on a real change", () => {
  it("fails on an unformatted file the change adds, naming it and the command to fix it", () => {
    const dir = repository({ "keep.ts": FORMATTED_TS });
    put(dir, "src/new.ts", UNFORMATTED_TS);
    commitChange(dir);

    const result = check(dir);

    expect(result.status).toBe(1);
    expect(result.err).toContain("  src/new.ts");
    expect(result.err).toContain('pnpm exec prettier --write "src/new.ts"');
  });

  it("fails on an unformatted edit to a file that was formatted", () => {
    const dir = repository({ "src/a.ts": FORMATTED_TS });
    put(dir, "src/a.ts", UNFORMATTED_TS);
    commitChange(dir);

    expect(check(dir).status).toBe(1);
  });

  it("passes a change whose files are formatted", () => {
    const dir = repository({ "keep.ts": FORMATTED_TS });
    put(dir, "src/new.ts", FORMATTED_TS);
    put(dir, "notes.md", "# Notes\n\nSome text.\n");
    commitChange(dir);

    const result = check(dir);

    expect(result.status).toBe(0);
    expect(result.out).toContain("2 file(s) checked, all formatted");
  });

  it("never fails a change over an unformatted file it does not touch", () => {
    // Formatting someone else's file is not this change's job.
    const dir = repository({ "theirs.ts": UNFORMATTED_TS });
    put(dir, "mine.ts", FORMATTED_TS);
    commitChange(dir);

    const result = check(dir);

    expect(result.status).toBe(0);
    expect(result.out).toContain("1 file(s) checked");
  });

  it("passes a change that only deletes files, checking nothing", () => {
    const dir = repository({
      "gone.ts": UNFORMATTED_TS,
      "keep.ts": FORMATTED_TS,
    });
    rmSync(path.join(dir, "gone.ts"));
    commitChange(dir);

    const result = check(dir);

    expect(result.status).toBe(0);
    expect(result.out).toContain(
      "no file of a kind the commit hook formats to check"
    );
  });

  it("passes a change that only renames an unformatted file, checking nothing", () => {
    const dir = repository({ "old/place.ts": UNFORMATTED_TS });
    mkdirSync(path.join(dir, "new"));
    git(dir, "mv", "old/place.ts", "new/place.ts");
    commitChange(dir);

    const result = check(dir);

    expect(result.status).toBe(0);
    expect(result.out).toContain(
      "no file of a kind the commit hook formats to check"
    );
  });

  it("checks a renamed file whose content changed too, under its new name", () => {
    const lines = Array.from(
      { length: 10 },
      (_, i) => `const v${String(i)} = {a:${String(i)}}`
    );
    const dir = repository({ "old.ts": `${lines.join("\n")}\n` });
    git(dir, "mv", "old.ts", "renamed.ts");
    put(
      dir,
      "renamed.ts",
      `${[...lines.slice(0, 9), "const changed = {b:1}"].join("\n")}\n`
    );
    commitChange(dir);
    // The control: git does see this as a rename, so the case is the one it names.
    expect(
      git(dir, "diff", "--name-status", "--find-renames", "HEAD~1", "HEAD")
    ).toMatch(/^R\d+\s+old\.ts\s+renamed\.ts/m);

    const result = check(dir);

    expect(result.status).toBe(1);
    expect(result.err).toContain("  renamed.ts");
  });

  it("ignores an unformatted file of a kind the hook does not format", () => {
    const dir = repository({});
    put(dir, "tool.mjs", "export const a = {b:1}\n");
    put(dir, "config.yml", "a:   1\n");
    commitChange(dir);

    const result = check(dir);

    expect(result.status).toBe(0);
    expect(result.out).toContain(
      "no file of a kind the commit hook formats to check"
    );
  });

  it("skips a file the repository's .prettierignore names, as the hook does", () => {
    const dir = repository({ ".prettierignore": "generated/\n" });
    put(dir, "generated/out.ts", UNFORMATTED_TS);
    commitChange(dir);

    expect(check(dir).status).toBe(0);
  });

  it("judges by the repository's own Prettier settings", () => {
    // `semi: false` turns both verdicts around, so the check is reading the
    // settings rather than a fixed idea of formatted.
    const dir = repository({ ".prettierrc": '{ "semi": false }\n' });
    put(dir, "no-semicolon.ts", "const value = 1\n");
    put(dir, "semicolon.ts", "const value = 1;\n");
    commitChange(dir);

    const result = check(dir);

    expect(result.status).toBe(1);
    expect(result.err).toContain("  semicolon.ts");
    expect(result.err).not.toContain("  no-semicolon.ts");
  });

  it("fails on a file Prettier cannot read, rather than passing it", () => {
    const dir = repository({});
    put(dir, "broken.ts", "const = ;\n");
    commitChange(dir);

    const result = check(dir);

    expect(result.status).toBe(1);
    expect(result.err).toContain("broken.ts");
  });

  it("with --all, checks every tracked file, touched or not", () => {
    const dir = repository({
      "theirs.ts": UNFORMATTED_TS,
      "fine.ts": FORMATTED_TS,
    });

    const result = check(dir, "--all");

    expect(result.status).toBe(1);
    expect(result.err).toContain("  theirs.ts");
    expect(result.err).not.toContain("  fine.ts");
  });

  it("refuses to run without a base or --all", () => {
    const dir = repository({});

    expect(check(dir, "--nonsense").status).toBe(2);
  });
});

describe("where CI runs it", () => {
  const ci = load(
    readFileSync(path.join(ROOT, ".github/workflows/ci.yml"), "utf8")
  );
  const hosts = Object.entries(ci.jobs).flatMap(([id, job]) =>
    (job.steps ?? [])
      .filter(step =>
        String(step.run ?? "").includes("scripts/check-format.mjs")
      )
      .map(step => ({ id, job, step }))
  );

  it("runs in exactly one step, inside the existing comment-convention job", () => {
    // That job is a required check, and the one that runs on every pull
    // request: the build job skips a change the scope calls inert, and a
    // Markdown-only change is inert there. No job is added for it.
    expect(hosts.map(host => host.id)).toEqual(["comments"]);
    expect(hosts[0].job.name).toBe(
      "Comment convention (describes code, not process)"
    );
    expect(String(hosts[0].job.if)).not.toContain("inert");
  });

  it("judges a pull request against its base and a queued group against the queue's base", () => {
    const { step } = hosts[0];

    expect(step.if).toContain("github.event_name == 'pull_request'");
    expect(step.if).toContain("github.event_name == 'merge_group'");
    expect(step.if).toContain("steps.install.outcome == 'success'");
    expect(step.env.QUEUE_BASE).toBe(
      "${{ github.event.merge_group.base_sha }}"
    );
    expect(step.run).toContain('base="HEAD^1"');
    expect(step.run).toContain('base="$QUEUE_BASE"');
    expect(step.run).toContain('node scripts/check-format.mjs --base "$base"');
  });

  it("checks out the base commit a pull request is compared with", () => {
    // `HEAD^1` of a pull request's merge commit is its base. A depth-one
    // checkout does not hold it, and the diff would fail rather than judge.
    const checkout = hosts[0].job.steps.find(step =>
      String(step.uses).startsWith("actions/checkout@")
    );

    expect(checkout.with["fetch-depth"]).toBeGreaterThanOrEqual(2);
  });
});
