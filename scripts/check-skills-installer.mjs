#!/usr/bin/env node
/**
 * Installs the skills for people building with Nextly from this checkout with
 * the real `skills` installer, the way the coding-agents guide tells people to,
 * and fails unless what it installed is exactly the skills in `skills/`.
 *
 * `check-agent-contract` holds the rule that makes this true: every SKILL.md
 * outside `skills/` carries the installer's `metadata.internal: true`, which
 * hides it. But that check reads files. It cannot see what the installer does
 * with the flag, so a release that read it differently, or searched folders it
 * did not before, would offer contributor skills while every file stayed
 * correct. This runs the installer itself, at a pinned release, and reads both
 * what it reports and what it wrote.
 *
 * Exit status: 0 when the installed skills are exactly `skills/`, 1 when they
 * differ, 2 when the installer could not be run or its answer not read. "Could
 * not ask" is not "the answer is no", and neither is a pass.
 */
import { spawnSync } from "node:child_process";
import {
  existsSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import {
  CLAUDE_COPY,
  SKILLS_HOME,
  USER_SKILLS_HOME,
  userSkillSeparation,
} from "./agent-skills.mjs";
import { isCliEntry } from "./cli-entry.mjs";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");

/**
 * The installer release this runs. Pinned, never floating, so a new release
 * cannot change the verdict between two runs of one commit: move it on
 * purpose, and say why in the change that moves it. 1.7.2 was the current
 * release when this check was written, and its `--json` output is what
 * `installedSkills` reads.
 */
export const INSTALLER = "skills@1.7.2";

/** The coding-agents guide, whose install command this runs. */
export const GUIDE = "docs/guides/coding-agents.mdx";

/**
 * The source the guide's command installs from: this repository at the
 * release the reader fills in. This check runs the command against the
 * checkout instead, so it holds the source to that one spelling rather than
 * pass while the guide sends people somewhere else. `create-nextly-app`'s
 * test of the update command holds the same text to the command the CLI
 * prints.
 */
export const GUIDE_SOURCE = "nextlyhq/nextly#v<version>";

/**
 * The arguments the guide's install command passes after its source, read
 * from the guide itself, so the check runs whatever the guide tells people to
 * run: change its agents or its install mode there and this follows. It is
 * split into words as the shell would ({@link shellWords}). Null when the
 * guide holds no such command, or more than one, since then which one people
 * run is unknown; when its source is not {@link GUIDE_SOURCE}; or when its
 * words cannot be read.
 *
 * @param {string} text the guide's text
 * @returns {string[] | null}
 */
export function guideArguments(text) {
  const commands = [...text.matchAll(/^npx skills add '([^']+)' (.+)$/gm)];
  if (commands.length !== 1 || commands[0][1] !== GUIDE_SOURCE) return null;
  return shellWords(commands[0][2]);
}

/**
 * The words a POSIX shell makes of `line`, for the one kind of quoting the
 * guide uses: a single-quoted run is one word with its quotes removed,
 * spaces and all, and unquoted runs split on whitespace. Null for anything
 * else a shell would read differently (a double quote, a backslash, `$`, a
 * backtick) and for an unclosed single quote, which a shell refuses: the
 * check then runs nothing rather than a command people do not run.
 *
 * @param {string} line
 * @returns {string[] | null}
 */
export function shellWords(line) {
  const quotes = line.split("'").length - 1;
  if (/["\\$`]/.test(line) || quotes % 2 !== 0) return null;
  return [...line.matchAll(/(?:'[^']*'|[^\s'])+/g)].map(found =>
    found[0].replace(/'([^']*)'/g, "$1")
  );
}

/**
 * The folder the pinned installer copies a project's skills into for each
 * agent the guide may name, by the installer's agent ids, as it was
 * measured: the Claude Code copy for `claude-code`, and the shared
 * `.agents/skills/` for the other two. Re-measure it when the pin moves.
 */
export const AGENT_HOMES = {
  "claude-code": CLAUDE_COPY,
  codex: SKILLS_HOME,
  cursor: SKILLS_HOME,
};

/**
 * The folders the guide's command installs into, derived from its own agent
 * groups ({@link agentsIn}), or null for a command this cannot check: one without
 * `--copy`, which links the skills rather than copying them, one naming no
 * agents, or one naming an agent outside {@link AGENT_HOMES}.
 *
 * @param {string[]} args the guide's arguments
 * @returns {string[] | null}
 */
export function installedHomes(args) {
  const agents = agentsIn(args);
  if (!args.includes("--copy") || agents.length === 0) return null;
  if (!agents.every(agent => Object.hasOwn(AGENT_HOMES, agent))) return null;
  return [...new Set(agents.map(agent => AGENT_HOMES[agent]))].sort();
}

/** The pinned installer's options that name agents: its long and its short spelling. */
const AGENT_OPTIONS = new Set(["--agent", "-a"]);

/**
 * The agents the guide's command names, read as the pinned installer reads
 * them: the words after each `--agent` or `-a`, up to the next option, every
 * group added together. Each agent is listed once, in the order first named.
 * Reading only the first group would check none of a guide that writes `-a`,
 * and only part of one that names agents in several groups.
 *
 * @param {string[]} args the guide's arguments
 * @returns {string[]}
 */
export function agentsIn(args) {
  const agents = new Set();
  let inGroup = false;
  for (const arg of args) {
    if (arg.startsWith("-")) inGroup = AGENT_OPTIONS.has(arg);
    else if (inGroup) agents.add(arg);
  }
  return [...agents];
}

/**
 * The installer's `--json` report, read into one entry per skill. Null when
 * the output is not the array of `{ name, status }` it prints, so a changed
 * format is reported as unreadable rather than read as no skills.
 *
 * @param {string | undefined} stdout absent when the installer never started
 * @returns {{ name: string, status: string }[] | null}
 */
export function installedSkills(stdout) {
  let parsed;
  try {
    parsed = JSON.parse(stdout);
  } catch {
    return null;
  }
  if (!Array.isArray(parsed)) return null;
  const entries = parsed.filter(
    entry =>
      typeof entry?.name === "string" && typeof entry?.status === "string"
  );
  return entries.length === parsed.length
    ? entries.map(({ name, status }) => ({ name, status }))
    : null;
}

/**
 * How what was installed differs from `skills/`, one line per difference,
 * empty when they agree. The installer's report and the folders it wrote are
 * each compared, since either could be wrong without the other.
 *
 * @param {{ expected: string[], reported: { name: string, status: string }[], written: Record<string, string[]> }} found
 * @returns {string[]}
 */
export function installerFindings({ expected, reported, written }) {
  const empty = `${USER_SKILLS_HOME}/ holds no skills, so there was nothing to compare the installer with`;
  return [
    ...(expected.length === 0 ? [empty] : []),
    ...reported
      .filter(entry => entry.status !== "installed")
      .map(
        ({ name, status }) =>
          `${name}: the installer reported "${status}", not "installed"`
      ),
    ...setDifferences(
      "the installer reported",
      reported.map(entry => entry.name),
      expected
    ),
    ...Object.entries(written).flatMap(([home, names]) =>
      setDifferences(`${home}/ holds`, names, expected)
    ),
  ];
}

/** Each name one side has and the other lacks, worded for the side that has it. */
function setDifferences(label, actual, expected) {
  return [
    ...actual
      .filter(name => !expected.includes(name))
      .map(name => `${label} ${name}, which is not in ${USER_SKILLS_HOME}/`),
    ...expected
      .filter(name => !actual.includes(name))
      .map(name => `${label} no ${name}, which ${USER_SKILLS_HOME}/ holds`),
  ];
}

/** The skill folders one installed home holds, by name. */
function foldersIn(dir) {
  if (!existsSync(dir)) return [];
  return readdirSync(dir, { withFileTypes: true })
    .filter(entry => entry.isDirectory())
    .map(entry => entry.name)
    .sort();
}

/**
 * Runs the guide's command in `project`, with `args` from the guide, aimed at
 * this checkout instead of the repository on GitHub, and with `--json` added
 * so its report can be read. INSTALL_INTERNAL_SKILLS would show the
 * contributor skills on purpose, so it is removed; telemetry is off, since
 * this is no real install.
 */
function runInstaller(base, project, args) {
  const env = {
    ...process.env,
    CI: "1",
    DISABLE_TELEMETRY: "1",
    DO_NOT_TRACK: "1",
  };
  delete env.INSTALL_INTERNAL_SKILLS;
  return spawnSync(
    "npx",
    ["--yes", INSTALLER, "add", base, ...args, "--json"],
    {
      cwd: project,
      env,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
      timeout: 300_000,
    }
  );
}

/**
 * What the installer reported, or null when its run gave no answer this can
 * read. The report is read whatever the exit status, since a failed install
 * still names the skill that failed; but a non-zero exit with every skill
 * reported installed is a failure the report does not explain.
 */
export function reportOf(run) {
  const reported = installedSkills(run.stdout);
  const unexplained =
    run.status !== 0 && reported?.every(entry => entry.status === "installed");
  return reported === null || unexplained ? null : reported;
}

/** Says the installer could not be asked, and why, as exit status 2. */
function notChecked(why, stderr = "") {
  console.error(`skills installer: NOT CHECKED — ${why}`);
  if (stderr) console.error(stderr.slice(-2000));
  return 2;
}

/** Why a run that {@link reportOf} could not read gave no answer. */
function unanswered(run) {
  return run.error
    ? `${INSTALLER} could not start (${run.error.message})`
    : `${INSTALLER} exited ${run.status}, and printed no report this reads that explains it`;
}

/** Prints the verdict, first so a reader's `head` cannot cut it off, and returns the exit status. */
function verdict(findings, expected, homes) {
  if (findings.length === 0) {
    console.log(
      `skills installer: OK — ${INSTALLER} installed exactly ${USER_SKILLS_HOME}/ (${expected.join(", ")}) into ${homes.join(" and ")}`
    );
    return 0;
  }
  console.error(
    `skills installer: FAIL — ${INSTALLER} did not install exactly ${USER_SKILLS_HOME}/`
  );
  console.error(findings.map(finding => `  ${finding}`).join("\n"));
  console.error(
    `\nA skill outside ${USER_SKILLS_HOME}/ needs \`metadata: internal: true\` in its frontmatter, ` +
      `or belongs in ${USER_SKILLS_HOME}/ if people building with Nextly need it.`
  );
  return 1;
}

/**
 * Runs the check on the checkout at `base`, and returns its exit status.
 * Exported so a test can run it on a checkout of its own.
 */
export function main(base = root) {
  const args = guideArguments(readFileSync(join(base, GUIDE), "utf8"));
  if (args === null) {
    return notChecked(
      `${GUIDE} does not hold exactly one \`npx skills add '${GUIDE_SOURCE}'\` command to run`
    );
  }
  const homes = installedHomes(args);
  if (homes === null) {
    return notChecked(
      `${GUIDE}'s command installs in a way this check does not know: it knows --copy for the agents ${Object.keys(AGENT_HOMES).join(", ")}`
    );
  }
  // The skills in `skills/`, as the repository's skill check reads them.
  const expected = [...userSkillSeparation(base).user].sort();
  const project = mkdtempSync(join(tmpdir(), "skills-installer-"));
  try {
    writeFileSync(
      join(project, "package.json"),
      '{ "name": "skills-installer-check", "private": true }\n'
    );
    const run = runInstaller(base, project, args);
    const reported = reportOf(run);
    if (reported === null) return notChecked(unanswered(run), run.stderr);
    const written = Object.fromEntries(
      homes.map(home => [home, foldersIn(join(project, home))])
    );
    return verdict(
      installerFindings({ expected, reported, written }),
      expected,
      homes
    );
  } finally {
    rmSync(project, { recursive: true, force: true });
  }
}

if (isCliEntry(import.meta.url)) process.exit(main());
