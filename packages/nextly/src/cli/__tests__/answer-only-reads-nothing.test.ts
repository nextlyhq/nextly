/**
 * `--version`, `--help` and every command's `--help` answer from the CLI
 * alone: neither the project's configuration nor its environment files are
 * read, so the answer is the same in any folder.
 *
 * Each invocation runs as a shell runs it, in a process of its own, with a
 * probe that records every file-system call naming a `.env*` or
 * `nextly.config.*` file. It runs in three folders and must touch none of
 * those files in any of them, and answer byte for byte as in an empty folder:
 * - a project whose configuration does not parse and whose `.env` cannot be
 *   read (it is a directory);
 * - a project with a readable `.env` and a configuration that parses.
 * Watching the calls, rather than the answer alone, catches a read that
 * prints nothing or swallows its failure.
 *
 * The invocations come from the program's own command list, so a new command
 * is covered by being defined.
 *
 * An unknown first word is held apart. A project's collections and Singles
 * have commands of their own (`nextly posts list`), which its configuration
 * alone declares, so inside a project such a word reads it, and the
 * environment files it may read before it, to tell a collection from a typo.
 * In a folder with no configuration it only looks whether there is one, and
 * loads nothing. The refusal stays the same words everywhere.
 */
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { createProgram } from "../program";

import {
  UNKNOWN_COMMAND,
  answerOnlyInvocations,
  wrongAnswer,
} from "./helpers/answer-only-invocations";
import { NEXTLY_RUN_TIMEOUT, runNextly } from "./helpers/run-nextly";

const PROBE = pathToFileURL(
  fileURLToPath(new URL("./helpers/file-read-probe.mjs", import.meta.url))
).href;

const ALL = answerOnlyInvocations(createProgram());
/** Those that begin with a word no command has, which a project's collection may be. */
const UNKNOWN = ALL.filter(([first]) => first === UNKNOWN_COMMAND);
const INVOCATIONS = ALL.filter(each => !UNKNOWN.includes(each));

let scratch: string;
let empty: string;
let broken: string;
let readable: string;
let runs = 0;

beforeAll(() => {
  // The real path, so the folders the assertions name are the ones the probe
  // records: on macOS the temp directory is a link (`/var` to `/private/var`),
  // and a process run in it reports where the link leads.
  scratch = realpathSync(mkdtempSync(join(tmpdir(), "nextly-answer-")));
  empty = join(scratch, "empty");
  mkdirSync(empty);
  broken = join(scratch, "broken");
  mkdirSync(broken);
  writeFileSync(join(broken, "nextly.config.ts"), "export default {{{ ;\n");
  mkdirSync(join(broken, ".env"));
  readable = join(scratch, "readable");
  mkdirSync(readable);
  writeFileSync(join(readable, ".env"), "NEXTLY_ANSWER_PROBE=1\n");
  writeFileSync(
    join(readable, "nextly.config.ts"),
    "export default { collections: [] };\n"
  );
});

afterAll(() => {
  rmSync(scratch, { recursive: true, force: true });
});

/**
 * The answer in `folder`, with the folder's own path (`--cwd`'s default)
 * named alike, and the `.env*` and `nextly.config.*` files the run touched.
 */
async function answer(args: string[], folder: string) {
  runs += 1;
  const out = join(scratch, `probe-${runs}.json`);
  const run = await runNextly(args, folder, {
    NODE_OPTIONS: `--import=${PROBE}`,
    NEXTLY_READ_PROBE_OUT: out,
  });
  const touched = JSON.parse(readFileSync(out, "utf8")) as string[];
  return {
    run,
    touched,
    shown: {
      status: run.status,
      stdout: shownAlike(run.stdout, folder),
      stderr: shownAlike(run.stderr, folder),
    },
  };
}

/**
 * `text` with the path of `folder` named alike wherever it appears, and
 * `--cwd`'s default, which is that folder too, named alike whatever form the
 * help prints it in: quoted and escaped, as commander prints a default, and on
 * Windows under the temp folder's short name, a spelling of the path the test
 * never made.
 */
function shownAlike(text: string, folder: string): string {
  return text
    .split(folder)
    .join("<folder>")
    .replace(
      /(--cwd <path>[^\n]*\(default: )"(?:[^"\\]|\\.)*"/g,
      '$1"<folder>"'
    );
}

describe("an answer-only invocation reads neither the configuration nor the environment files", () => {
  it("covers every command the CLI defines", () => {
    // The population: removing a command is a decision this count makes
    // visible, rather than a case that quietly stops being run.
    expect(INVOCATIONS.length).toBeGreaterThanOrEqual(43);
  });

  it("names the folder alike however the help prints `--cwd`'s default", () => {
    // As Windows printed it: quoted, each backslash doubled, and the temp
    // folder under its short name, which is not the path the test made.
    const help =
      '  --cwd <path>  Working directory (default: "C:\\\\Users\\\\RUNNER~1\\\\AppData\\\\Local\\\\Temp\\\\nextly-answer-kNUdBN\\\\empty")';
    expect(
      shownAlike(
        help,
        "C:\\Users\\runneradmin\\AppData\\Local\\Temp\\nextly-answer-kNUdBN\\empty"
      )
    ).toBe('  --cwd <path>  Working directory (default: "<folder>")');
  });

  // The control: the probe does see a read, so an empty list below means the
  // files were not touched, not that the probe was blind.
  it(
    "the probe records the files a command that runs reads",
    async () => {
      const { touched } = await answer(["telemetry", "status"], readable);
      expect(touched).toContain(join(readable, ".env"));
    },
    NEXTLY_RUN_TIMEOUT
  );

  it.each(INVOCATIONS.map(args => [args.join(" "), args] as const))(
    "nextly %s",
    async (_name, args) => {
      const reference = await answer([...args], empty);
      expect(wrongAnswer(args, reference.run)).toBeUndefined();
      expect(reference.touched).toEqual([]);
      for (const folder of [broken, readable]) {
        const elsewhere = await answer([...args], folder);
        expect(elsewhere.touched).toEqual([]);
        expect(elsewhere.shown).toEqual(reference.shown);
      }
    },
    3 * NEXTLY_RUN_TIMEOUT
  );
});

describe("a word no command has", () => {
  const cases = UNKNOWN.map(args => [args.join(" "), args] as const);

  it("is typed alone and asked for its help", () => {
    expect(UNKNOWN).toEqual([[UNKNOWN_COMMAND], [UNKNOWN_COMMAND, "--help"]]);
  });

  it.each(cases)(
    "nextly %s: looks for a configuration outside a project, and reads nothing",
    async (_name, args) => {
      const { run, touched } = await answer([...args], empty);
      expect(wrongAnswer(args, run)).toBeUndefined();
      // Whether the folder is a project is the one question asked there, of names it doesn't have.
      expect(touched.length).toBeGreaterThan(0);
      expect(
        touched.filter(path => !basename(path).startsWith("nextly.config."))
      ).toEqual([]);
    },
    NEXTLY_RUN_TIMEOUT
  );

  it.each(cases)(
    "nextly %s: is refused inside a project as outside, once its configuration is read",
    async (_name, args) => {
      const reference = await answer([...args], empty);
      const inside = await answer([...args], readable);
      expect(inside.touched).toEqual(
        expect.arrayContaining([
          join(readable, ".env"),
          join(readable, "nextly.config.ts"),
        ])
      );
      expect(inside.shown).toEqual(reference.shown);
    },
    2 * NEXTLY_RUN_TIMEOUT
  );

  it.each(cases)(
    "nextly %s: is still refused as unknown where the configuration can't be loaded, after why",
    async (_name, args) => {
      const reference = await answer([...args], empty);
      const { shown } = await answer([...args], broken);
      expect(shown.status).toBe(reference.shown.status);
      expect(shown.stdout).toBe(reference.shown.stdout);
      expect(shown.stderr).toContain("(CONFIG_SYNTAX_ERROR)");
      expect(shown.stderr.endsWith(reference.shown.stderr)).toBe(true);
    },
    2 * NEXTLY_RUN_TIMEOUT
  );
});
