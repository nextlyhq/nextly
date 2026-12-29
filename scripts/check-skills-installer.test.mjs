/**
 * The installer check's reading and comparison. Running the installer itself
 * needs the network, so it is watched in its own CI job; what is decided here
 * is whether a given report and set of folders pass.
 */
import { execFileSync, spawnSync } from "node:child_process";
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import { afterEach, describe, expect, it, vi } from "vitest";

import {
  GUIDE,
  GUIDE_SOURCE,
  AGENT_HOMES,
  INSTALLER,
  agentsIn,
  guideArguments,
  shellWords,
  installedHomes,
  installedSkills,
  installerFindings,
  main,
  reportOf,
} from "./check-skills-installer.mjs";

const SCRIPT = fileURLToPath(
  new URL("./check-skills-installer.mjs", import.meta.url)
);
const ROOT = join(dirname(SCRIPT), "..");

const installed = names => names.map(name => ({ name, status: "installed" }));
const both = names => ({ ".agents/skills": names, ".claude/skills": names });

describe("reading the installer's report", () => {
  it("reads one entry per skill from its --json output", () => {
    const stdout = JSON.stringify([
      {
        name: "nextly-install",
        status: "installed",
        path: "/p/.claude/skills/nextly-install",
        agents: ["Codex"],
      },
      { name: "nextly-deploy", status: "failed", error: "no space" },
    ]);
    expect(installedSkills(stdout)).toEqual([
      { name: "nextly-install", status: "installed" },
      { name: "nextly-deploy", status: "failed" },
    ]);
  });

  // A changed format must read as "could not tell", never as "installed nothing".
  it("is null for output that is not that report", () => {
    expect(installedSkills("Found 4 skills")).toBeNull();
    expect(installedSkills('{ "skills": [] }')).toBeNull();
    expect(installedSkills('[{ "skill": "nextly-install" }]')).toBeNull();
    expect(
      installedSkills(
        '[{ "name": "nextly-install", "status": "installed" }, 3]'
      )
    ).toBeNull();
  });
});

describe("comparing what was installed with skills/", () => {
  const expected = ["nextly-deploy", "nextly-install"];

  it("passes when the report and both folders are exactly skills/", () => {
    expect(
      installerFindings({
        expected,
        reported: installed(expected),
        written: both(expected),
      })
    ).toEqual([]);
  });

  it("names a contributor skill the installer offered, in the report and in each folder", () => {
    const offered = [...expected, "derived-checks"];
    expect(
      installerFindings({
        expected,
        reported: installed(offered),
        written: both(offered),
      })
    ).toEqual([
      "the installer reported derived-checks, which is not in skills/",
      ".agents/skills/ holds derived-checks, which is not in skills/",
      ".claude/skills/ holds derived-checks, which is not in skills/",
    ]);
  });

  it("names a user skill that was left out", () => {
    expect(
      installerFindings({
        expected,
        reported: installed(["nextly-install"]),
        written: both(expected),
      })
    ).toEqual(["the installer reported no nextly-deploy, which skills/ holds"]);
  });

  // The report alone could claim a skill the installer never wrote.
  it("reads the folders as well as the report", () => {
    const written = {
      ".agents/skills": expected,
      ".claude/skills": ["nextly-install"],
    };
    expect(
      installerFindings({ expected, reported: installed(expected), written })
    ).toEqual([".claude/skills/ holds no nextly-deploy, which skills/ holds"]);
  });

  it("refuses a skill the installer reported as anything but installed", () => {
    const reported = [
      { name: "nextly-install", status: "installed" },
      { name: "nextly-deploy", status: "failed" },
    ];
    expect(
      installerFindings({ expected, reported, written: both(expected) })
    ).toEqual([
      'nextly-deploy: the installer reported "failed", not "installed"',
    ]);
  });

  // With nothing to compare, agreement would be two empty sets matching.
  it("refuses an empty skills/ even when the installer installed nothing", () => {
    expect(
      installerFindings({ expected: [], reported: [], written: both([]) })
    ).toEqual([
      "skills/ holds no skills, so there was nothing to compare the installer with",
    ]);
  });
});

describe("the installer it runs", () => {
  it("is one exact release, never a range or a tag", () => {
    expect(INSTALLER).toMatch(/^skills@\d+\.\d+\.\d+$/);
  });
});

describe("reading the command from the guide", () => {
  it("takes the arguments after the source, without the quotes the shell removes", () => {
    const text =
      "Install:\n\n```bash\nnpx skills add 'nextlyhq/nextly#v<version>' --skill '*' --agent claude-code codex --copy -y\n```\n";
    expect(guideArguments(text)).toEqual([
      "--skill",
      "*",
      "--agent",
      "claude-code",
      "codex",
      "--copy",
      "-y",
    ]);
  });

  // A quoted skill name may hold spaces; the shell passes it as one word.
  it("keeps a single-quoted argument with spaces in it as one word", () => {
    expect(shellWords("--skill 'Convex Best Practices' --agent codex")).toEqual(
      ["--skill", "Convex Best Practices", "--agent", "codex"]
    );
    expect(shellWords("--skill '*'  -y")).toEqual(["--skill", "*", "-y"]);
    expect(shellWords("--name=a' b'c")).toEqual(["--name=a bc"]);
  });

  // A shell reads these differently from the plain words this splits, or
  // refuses them, so the check runs nothing rather than a different command.
  it.each([
    ['--skill "Convex Best Practices"'],
    ["--skill \\* -y"],
    ["--skill $NAME"],
    ["--skill `name`"],
    ["--skill '* --agent codex"],
  ])("refuses %s", line => {
    expect(shellWords(line)).toBeNull();
  });

  // The check runs against the checkout, so a source people could not install
  // from must not pass for the one they can.
  it("is null for a command whose source is not this repository's release tag", () => {
    for (const source of [
      "nextlyhq/nextly",
      "nextlyhq/nexlty#v<version>",
      "nextlyhq/nextly#<version>",
    ]) {
      expect(
        guideArguments(`npx skills add '${source}' --skill '*'\n`)
      ).toBeNull();
    }
  });

  // Which command people run is unknown then, so nothing is run in its place.
  it("is null for a guide with no such command, or two", () => {
    const one = "npx skills add 'nextlyhq/nextly#v<version>' --skill '*'";
    expect(guideArguments("no command here")).toBeNull();
    expect(guideArguments(`${one}\n${one}\n`)).toBeNull();
  });

  it("finds the command in the guide as it stands", () => {
    expect(guideArguments(readFileSync(join(ROOT, GUIDE), "utf8"))).toContain(
      "--skill"
    );
  });
});

describe("reading the installer's run", () => {
  const report = entries => JSON.stringify(entries);

  // A failed install still names the skill that failed, which is the answer.
  it("reads the report of a run that failed", () => {
    const run = {
      status: 1,
      stdout: report([{ name: "nextly-install", status: "failed" }]),
    };
    expect(reportOf(run)).toEqual([
      { name: "nextly-install", status: "failed" },
    ]);
  });

  it("gives no answer for a failed run that reports every skill installed, or prints no report", () => {
    expect(
      reportOf({
        status: 1,
        stdout: report([{ name: "nextly-install", status: "installed" }]),
      })
    ).toBeNull();
    expect(reportOf({ status: 1, stdout: "" })).toBeNull();
    expect(
      reportOf({ status: null, error: new Error("spawn npx ENOENT") })
    ).toBeNull();
  });
});

describe("the command itself", () => {
  /*
   * Run as CI runs it, with an `npx` first on the PATH that exits 127 and
   * prints nothing, so it must say it could not check and exit 2. A module
   * whose entry guard never fired would exit 0 having printed nothing, which
   * a green job could not tell from a pass. The stand-in is a shell script,
   * which Windows does not run by that name.
   */
  it.skipIf(process.platform === "win32")(
    "runs from the command line and reports an installer that gave no answer",
    () => {
      const bin = mkdtempSync(join(tmpdir(), "skills-installer-path-"));
      try {
        writeFileSync(join(bin, "npx"), "#!/bin/sh\nexit 127\n", {
          mode: 0o755,
        });
        const run = spawnSync(process.execPath, [SCRIPT], {
          cwd: ROOT,
          env: {
            ...process.env,
            PATH: `${bin}${delimiter}${process.env.PATH ?? ""}`,
          },
          encoding: "utf8",
        });
        expect(run.stderr).toContain(
          `skills installer: NOT CHECKED — ${INSTALLER} exited 127`
        );
        expect(run.status).toBe(2);
      } finally {
        rmSync(bin, { recursive: true, force: true });
      }
    }
  );

  afterEach(() => {
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
  });

  /*
   * The installer is handed the guide's words, with the guide's source alone
   * replaced by the checkout. A checkout holding a guide whose words are known
   * here is checked, with an `npx` first on the PATH that records each word it
   * is given and exits 127. The expected words are written out, not read back
   * through the check's own parsing, so a word the check dropped, reordered or
   * left as the guide's source fails here. A shell script, as above, so not on
   * Windows.
   */
  it.skipIf(process.platform === "win32")(
    "gives the installer the guide's words, with only the source replaced by the checkout",
    () => {
      const work = mkdtempSync(join(tmpdir(), "skills-installer-args-"));
      try {
        const base = join(work, "checkout");
        mkdirSync(dirname(join(base, GUIDE)), { recursive: true });
        // The check lists the checkout's files with git, as it lists this one's.
        execFileSync("git", ["init", "-q", base]);
        writeFileSync(
          join(base, GUIDE),
          `Install:\n\n\`\`\`bash\nnpx skills add '${GUIDE_SOURCE}' --skill '*' --agent claude-code -a codex --copy -y\n\`\`\`\n`
        );
        const bin = join(work, "bin");
        const record = join(work, "installer-words");
        mkdirSync(bin);
        writeFileSync(
          join(bin, "npx"),
          `#!/bin/sh\nprintf '%s\\0' "$@" > "$INSTALLER_WORDS_FILE"\nexit 127\n`,
          { mode: 0o755 }
        );
        vi.stubEnv("PATH", `${bin}${delimiter}${process.env.PATH ?? ""}`);
        vi.stubEnv("INSTALLER_WORDS_FILE", record);
        const stderr = vi.spyOn(console, "error").mockImplementation(() => {});

        expect(main(base)).toBe(2);
        // It ran the installer: the run's answer, not a refusal before it.
        expect(stderr).toHaveBeenCalledWith(
          expect.stringContaining(
            `skills installer: NOT CHECKED — ${INSTALLER} exited 127`
          )
        );
        expect(readFileSync(record, "utf8").split("\0").slice(0, -1)).toEqual([
          "--yes",
          INSTALLER,
          "add",
          base,
          "--skill",
          "*",
          "--agent",
          "claude-code",
          "-a",
          "codex",
          "--copy",
          "-y",
          "--json",
        ]);
      } finally {
        rmSync(work, { recursive: true, force: true });
      }
    }
  );
});

describe("the agents the guide's command names", () => {
  /*
   * The pinned installer reads agents after `--agent` and after `-a`, each
   * group up to the next option, and adds every group together. A reading of
   * the first `--agent` group alone gives none for `-a`, and only the first
   * group of several.
   */
  it.each([
    [
      "`-a` alone",
      ["--skill", "*", "-a", "claude-code", "codex", "--copy"],
      ["claude-code", "codex"],
    ],
    [
      "two `--agent` groups",
      ["--agent", "claude-code", "--copy", "--agent", "codex", "cursor", "-y"],
      ["claude-code", "codex", "cursor"],
    ],
    [
      "a mix of `--agent` and `-a`",
      ["-a", "codex", "--skill", "*", "--agent", "claude-code", "--copy"],
      ["codex", "claude-code"],
    ],
    [
      "an agent named in two groups, once",
      ["--agent", "codex", "-a", "codex", "claude-code", "--copy"],
      ["codex", "claude-code"],
    ],
  ])("are every group's, added together, for %s", (_case, args, agents) => {
    expect(agentsIn(args)).toEqual(agents);
  });

  it("are none for a command naming no agent in any group", () => {
    expect(agentsIn(["--skill", "*", "--copy", "-y"])).toEqual([]);
  });
});

describe("the folders the guide's command installs into", () => {
  it("are those of the agents it names, each once", () => {
    expect(
      installedHomes([
        "--skill",
        "*",
        "--agent",
        "claude-code",
        "codex",
        "cursor",
        "--copy",
        "-y",
      ])
    ).toEqual([".agents/skills", ".claude/skills"]);
    expect(installedHomes(["--agent", "claude-code", "--copy"])).toEqual([
      ".claude/skills",
    ]);
  });

  // A guide that writes `-a`, or names agents in several groups, is checked in full.
  it("are those of every agent group, `-a` included", () => {
    expect(installedHomes(["-a", "claude-code", "--copy"])).toEqual([
      ".claude/skills",
    ]);
    expect(
      installedHomes(["--agent", "codex", "--copy", "-a", "claude-code"])
    ).toEqual([".agents/skills", ".claude/skills"]);
  });

  // Each is a command this cannot hold to what it wrote, so it is not run.
  it.each([
    ["without --copy, which links the skills", ["--agent", "codex", "-y"]],
    ["naming no agent", ["--skill", "*", "--copy"]],
    [
      "naming an agent it does not know",
      ["--agent", "codex", "windsurf", "--copy"],
    ],
  ])("are unknown for a command %s", (_why, args) => {
    expect(installedHomes(args)).toBeNull();
  });

  it("are known for every agent the guide names now", () => {
    const args = guideArguments(readFileSync(join(ROOT, GUIDE), "utf8")) ?? [];
    expect(installedHomes(args)).not.toBeNull();
    expect(Object.keys(AGENT_HOMES).length).toBeGreaterThan(0);
  });
});
