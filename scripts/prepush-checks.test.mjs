/**
 * The pre-push runner of CI's quick checks: how it reads a check's ending,
 * that it runs real processes and keeps their order, when the doc-sample check
 * runs, and that the hook starts it where the list says and hands it the
 * pushed refs.
 *
 * The case that matters most is a check that cannot run. A missing command, or
 * one ended by a signal, has to refuse the push as firmly as a finding, and
 * say that it could not run: read as a pass, the check would be off while the
 * push went through looking checked.
 *
 * @module prepush-checks.test
 */
import { execFileSync, spawnSync } from "node:child_process";
import {
  chmodSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { fileURLToPath } from "node:url";

import { afterAll, beforeAll, describe, expect, it } from "vitest";

import {
  commandToRun,
  docSamplesNeeded,
  isDocSampleInput,
  outcomeOf,
  runChecks,
} from "./prepush-checks.mjs";

const ROOT = join(fileURLToPath(new URL(".", import.meta.url)), "..");
const NODE = JSON.stringify(process.execPath);
const ZERO = "0".repeat(40);
const OLD = "1".repeat(40);
const NEW = "2".repeat(40);

describe("how the runner reads a check's ending", () => {
  it("passes on 0 and reads 1 as the check's own finding", () => {
    expect(outcomeOf({ status: 0, signal: null })).toEqual({
      verdict: "passed",
      detail: "",
    });
    expect(outcomeOf({ status: 1, signal: null })).toEqual({
      verdict: "found",
      detail: "",
    });
  });

  it("reads any other ending as a check that could not run, never as a pass", () => {
    expect(outcomeOf({ status: 127, signal: null })).toEqual({
      verdict: "could not run",
      detail: "it exited with status 127",
    });
    expect(outcomeOf({ status: null, signal: "SIGKILL" })).toEqual({
      verdict: "could not run",
      detail: "it was ended by SIGKILL",
    });
    // As a shell that waited for the command reports the same ending.
    expect(outcomeOf({ status: 137, signal: null })).toEqual({
      verdict: "could not run",
      detail: "it was ended by SIGKILL",
    });
    expect(outcomeOf({ error: new Error("spawn sh ENOENT") })).toEqual({
      verdict: "could not run",
      detail: "spawn sh ENOENT",
    });
  });
});

describe("running checks", () => {
  it.runIf(process.platform !== "win32")(
    "runs real processes side by side, holds each one's output, and answers in the order given",
    async () => {
      const results = await runChecks(
        [
          {
            job: "ci",
            step: "slow pass",
            command: `${NODE} -e "setTimeout(() => console.log('slow'), 300)"`,
          },
          {
            job: "ci",
            step: "finding",
            command: `${NODE} -e "console.error('two problems'); process.exit(1)"`,
          },
          {
            job: "ci",
            step: "missing tool",
            command: "nextly-no-such-command-4471 --check",
          },
          {
            job: "ci",
            step: "killed",
            command: `${NODE} -e "process.kill(process.pid, 'SIGKILL')"`,
          },
        ],
        { concurrency: 4 }
      );
      expect(results.map(result => [result.step, result.verdict])).toEqual([
        ["slow pass", "passed"],
        ["finding", "found"],
        ["missing tool", "could not run"],
        ["killed", "could not run"],
      ]);
      expect(results[0].output).toBe("slow\n");
      expect(results[1].output).toBe("two problems\n");
      expect(results[2].detail).toMatch(/status 127/);
      expect(results[3].detail).toBe("it was ended by SIGKILL");
    }
  );

  it("runs a pnpm script as the root manifest writes it, and any other command as written", () => {
    const scripts = {
      "check:drizzle-kit-pin": "node scripts/check-drizzle-kit-pin.cjs",
    };
    expect(commandToRun("pnpm check:drizzle-kit-pin", scripts)).toBe(
      "node scripts/check-drizzle-kit-pin.cjs"
    );
    expect(commandToRun("pnpm run check:drizzle-kit-pin", scripts)).toBe(
      "node scripts/check-drizzle-kit-pin.cjs"
    );
    expect(commandToRun("pnpm check:not-a-script", scripts)).toBe(
      "pnpm check:not-a-script"
    );
    expect(
      commandToRun("node scripts/release/check-lockstep.mjs", scripts)
    ).toBe("node scripts/release/check-lockstep.mjs");
  });

  it("names, as pnpm would run them, only scripts the root manifest has", () => {
    const { scripts } = JSON.parse(
      readFileSync(join(ROOT, "package.json"), "utf8")
    );
    expect(commandToRun("pnpm check:drizzle-v1-legacy", scripts)).toBe(
      scripts["check:drizzle-v1-legacy"]
    );
  });
});

describe("whether a push needs the doc-sample check", () => {
  /** A git stand-in answering each question from `answers`, or throwing. */
  const gitWith = answers => args => {
    const key = args.join(" ");
    if (!(key in answers)) throw new Error(`git ${key}: not answered`);
    return answers[key];
  };
  const notShallow = { "rev-parse --is-shallow-repository": "false\n" };
  const update = `refs/heads/feature ${NEW} refs/heads/feature ${OLD}`;

  it("reads docs pages, the package and template READMEs and the check's own inputs as its inputs", () => {
    for (const path of [
      "docs/guides/direct-api.mdx",
      "packages/nextly/README.md",
      "templates/blog/README.md",
      "scripts/doc-samples-baseline.json",
      "scripts/check-doc-samples.mjs",
      "scripts/check-doc-samples/audit.mjs",
    ]) {
      expect(isDocSampleInput(path)).toBe(true);
    }
    for (const path of [
      "packages/nextly/src/README.md",
      "README.md",
      "scripts/check-docs-compile.mjs",
      "packages/nextly/src/index.ts",
    ]) {
      expect(isDocSampleInput(path)).toBe(false);
    }
  });

  it("runs it when a pushed commit changes a docs page", () => {
    const git = gitWith({
      ...notShallow,
      [`cat-file -e ${OLD}^{commit}`]: "",
      [`diff --name-only ${OLD} ${NEW}`]:
        "packages/nextly/src/a.ts\ndocs/guides/direct-api.mdx\n",
    });
    expect(docSamplesNeeded(update, git)).toEqual({
      run: true,
      why: "the push changes docs/guides/direct-api.mdx",
    });
  });

  it("skips it when no pushed commit changes what it reads", () => {
    const git = gitWith({
      ...notShallow,
      [`cat-file -e ${OLD}^{commit}`]: "",
      [`diff --name-only ${OLD} ${NEW}`]: "packages/nextly/src/a.ts\n",
    });
    expect(docSamplesNeeded(update, git).run).toBe(false);
  });

  it("runs it when there is no upstream: a new branch, whose remote side is zeros", () => {
    const git = gitWith(notShallow);
    expect(
      docSamplesNeeded(
        `refs/heads/feature ${NEW} refs/heads/feature ${ZERO}`,
        git
      )
    ).toEqual({
      run: true,
      why: "refs/heads/feature is a new branch, so the pushed range is not known",
    });
  });

  it("runs it when the range cannot be worked out: no refs, a shallow clone, a remote commit not here", () => {
    expect(docSamplesNeeded(undefined, gitWith(notShallow)).run).toBe(true);
    expect(docSamplesNeeded("", gitWith(notShallow)).run).toBe(true);
    expect(
      docSamplesNeeded(
        update,
        gitWith({ "rev-parse --is-shallow-repository": "true\n" })
      ).why
    ).toMatch(/shallow clone/);
    expect(docSamplesNeeded(update, gitWith(notShallow)).why).toBe(
      "refs/heads/feature's remote commit is not in this clone"
    );
    expect(
      docSamplesNeeded("refs/heads/feature", gitWith(notShallow)).run
    ).toBe(true);
  });

  it("reads a real repository's pushed range", () => {
    const repo = mkdtempSync(join(tmpdir(), "prepush-docs-"));
    try {
      const run = (...args) =>
        execFileSync("git", args, {
          cwd: repo,
          encoding: "utf8",
          stdio: ["ignore", "pipe", "pipe"],
        });
      run("init", "-q");
      run("config", "user.email", "test@example.com");
      run("config", "user.name", "Test");
      run("commit", "-q", "--allow-empty", "-m", "base");
      const base = run("rev-parse", "HEAD").trim();
      writeFileSync(join(repo, "a.ts"), "export {};\n");
      run("add", "a.ts");
      run("commit", "-q", "-m", "code");
      const code = run("rev-parse", "HEAD").trim();
      execFileSync("mkdir", ["-p", join(repo, "docs")]);
      writeFileSync(join(repo, "docs", "page.mdx"), "# Page\n");
      run("add", "docs/page.mdx");
      run("commit", "-q", "-m", "docs");
      const docs = run("rev-parse", "HEAD").trim();
      const git = args => run(...args);
      expect(
        docSamplesNeeded(`refs/heads/f ${code} refs/heads/f ${base}`, git).run
      ).toBe(false);
      expect(
        docSamplesNeeded(`refs/heads/f ${docs} refs/heads/f ${code}`, git)
      ).toEqual({
        run: true,
        why: "the push changes docs/page.mdx",
      });
    } finally {
      rmSync(repo, { recursive: true, force: true });
    }
  });
});

describe("the hook and the runner", () => {
  const hook = readFileSync(join(ROOT, ".husky", "pre-push"), "utf8");
  const at = line => {
    const index = hook.split("\n").indexOf(line);
    expect(index).toBeGreaterThan(-1);
    return index;
  };

  it("runs the quick checks after the cheap lints and before the build", () => {
    expect(at("node scripts/prepush-checks.mjs quick")).toBeGreaterThan(
      at("pnpm lint:scripts")
    );
    expect(at("node scripts/prepush-checks.mjs quick")).toBeLessThan(
      at("pnpm run build")
    );
  });

  it("runs the built-tree checks right after the build, before lint", () => {
    expect(at("node scripts/prepush-checks.mjs built")).toBeGreaterThan(
      at("pnpm run build")
    );
    expect(at("node scripts/prepush-checks.mjs built")).toBeLessThan(
      at("pnpm lint")
    );
  });

  describe("hands the gates' run the refs git pushed", () => {
    let stubs;
    beforeAll(() => {
      stubs = mkdtempSync(join(tmpdir(), "pre-push-refs-"));
      // `node` passes the CI question through, and at the hand-over prints the
      // refs it was given; `pnpm` is never reached.
      writeFileSync(
        join(stubs, "node"),
        `#!/bin/sh\nif [ "$1" = "scripts/bounded.mjs" ] && [ "$2" = "--is-ci" ]; then exec ${NODE} "$@"; fi\nprintf 'refs=[%s]\\n' "$NEXTLY_PREPUSH_REFS" >&2\nexit 99\n`
      );
      writeFileSync(join(stubs, "pnpm"), "#!/bin/sh\nexit 98\n");
      chmodSync(join(stubs, "node"), 0o755);
      chmodSync(join(stubs, "pnpm"), 0o755);
    });
    afterAll(() => rmSync(stubs, { recursive: true, force: true }));

    const push = input => {
      const env = {
        ...process.env,
        PATH: `${stubs}${delimiter}${process.env.PATH}`,
      };
      for (const name of ["CI", "NEXTLY_BOUNDED", "NEXTLY_PREPUSH_REFS"])
        delete env[name];
      return spawnSync(
        "sh",
        ["-e", ".husky/pre-push", "origin", "git@example.com:o/r.git"],
        {
          cwd: ROOT,
          input,
          encoding: "utf8",
          env,
        }
      );
    };

    it.runIf(process.platform !== "win32")(
      "every ref line, as git gave it",
      () => {
        const refs = `refs/heads/a ${NEW} refs/heads/a ${OLD}\nrefs/heads/b ${NEW} refs/heads/b ${ZERO}\n`;
        const result = push(refs);
        expect(result.status).toBe(99);
        expect(result.stderr).toContain(`refs=[${refs}]`);
      }
    );
  });
});
