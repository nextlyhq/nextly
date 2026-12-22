/**
 * Each script `nextly completion <shell>` prints parses in its own shell, and each word written
 * into a script comes back from that shell exactly as it was given.
 *
 * - The script, made for a `nextly` whose path holds a space, quotes, a `$` and a backtick, parses
 *   with no error: `bash -n`, `zsh -n`, `fish --no-execute`, and PowerShell's own parser.
 * - Each parser rejects a script known to be broken, so a clean parse above means the script is
 *   sound, not that the parser was never asked (the control).
 * - `quoteForShell` gives back a word holding every character a shell treats specially, when that
 *   shell prints it, so the path a script runs is the path it was given.
 *
 * What would separate a correct script from a plausible broken one: a block left open, or a quote
 * that ends early, which the shell's parser rejects; and quoting that lets the shell expand part
 * of a path (a `$` read as a variable, a backtick run as a command), which the round trip shows.
 *
 * A machine without one of the shells skips that shell's tests, saying so in their names. Where
 * `NEXTLY_REQUIRE_SHELLS` names a shell (CI's script-test job installs each one it names), a
 * missing shell fails instead, so a lost install can't read as a pass. Kept in a file of its own,
 * importing only the scripts module, so that job runs it with no build.
 */
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterAll, describe, expect, it } from "vitest";

import {
  COMPLETION_SHELLS,
  completionScript,
  quoteForShell,
  type CompletionShell,
} from "../../operations/core/discover/completion-scripts";

/** A word holding every character the four shells treat specially inside or around quotes. */
const AWKWARD = '/opt/a dir/it\'s $HOME `id` "q" \\back ‘curly’ ;|&';

/** How each shell is run: its program, how it parses a file, and how it prints one word. */
const SHELLS: Readonly<
  Record<
    CompletionShell,
    {
      program: string;
      parse: (file: string) => { args: string[]; env?: NodeJS.ProcessEnv };
      print: (quoted: string) => string[];
      /** A script its parser must reject: a block that is never closed. */
      broken: string;
    }
  >
> = {
  bash: {
    program: "bash",
    parse: file => ({ args: ["-n", file] }),
    print: quoted => ["-c", `printf '%s' ${quoted}`],
    broken: "if true; then\n  echo open\n",
  },
  zsh: {
    program: "zsh",
    parse: file => ({ args: ["-n", file] }),
    print: quoted => ["-f", "-c", `printf '%s' ${quoted}`],
    broken: "if true; then\n  echo open\n",
  },
  fish: {
    program: "fish",
    parse: file => ({ args: ["--no-execute", file] }),
    print: quoted => ["--no-config", "-c", `printf '%s' ${quoted}`],
    broken: "function open\n  echo open\n",
  },
  powershell: {
    program: "pwsh",
    // The file's path through the environment, so nothing has to be quoted into the command.
    parse: file => ({
      args: [
        "-NoLogo",
        "-NoProfile",
        "-NonInteractive",
        "-Command",
        "$errors = $null; [void][System.Management.Automation.Language.Parser]::ParseFile($env:NEXTLY_PARSE_FILE, [ref]$null, [ref]$errors); if ($errors.Count -gt 0) { $errors | ForEach-Object { [Console]::Error.WriteLine($_.ToString()) }; exit 1 }",
      ],
      env: { ...process.env, NEXTLY_PARSE_FILE: file },
    }),
    print: quoted => [
      "-NoLogo",
      "-NoProfile",
      "-NonInteractive",
      "-Command",
      `[Console]::OutputEncoding = [System.Text.Encoding]::UTF8; [Console]::Out.Write(${quoted})`,
    ],
    broken: "Register-ArgumentCompleter -ScriptBlock {\n  'open'\n",
  },
};

/** The programs `NEXTLY_REQUIRE_SHELLS` names, separated by blanks or commas. */
const REQUIRED = new Set(
  (process.env.NEXTLY_REQUIRE_SHELLS ?? "").split(/[\s,]+/).filter(Boolean)
);

/** Whether `program` runs on this machine. */
function installed(program: string): boolean {
  const run = spawnSync(program, ["--version"], { encoding: "utf8" });
  return run.error === undefined && run.status === 0;
}

const scratch = mkdtempSync(join(tmpdir(), "nextly-completion-parse-"));

afterAll(() => {
  rmSync(scratch, { recursive: true, force: true });
});

/** `script` written to a file of the scratch folder, then parsed by `shell`. */
function parse(shell: CompletionShell, name: string, script: string) {
  const file = join(scratch, name);
  writeFileSync(file, script);
  const { args, env } = SHELLS[shell].parse(file);
  return spawnSync(SHELLS[shell].program, args, { encoding: "utf8", env });
}

describe.each(COMPLETION_SHELLS)("the %s completion script", shell => {
  const { program } = SHELLS[shell];
  const here = installed(program);
  if (!here && !REQUIRED.has(program)) {
    it.skip(`${program} is not installed on this machine, so the ${shell} script is not parsed here`, () => {});
    return;
  }

  it(`runs on this machine (${program})`, () => {
    // Reached without the shell only where NEXTLY_REQUIRE_SHELLS names it.
    expect(
      here,
      `${program} is required here (NEXTLY_REQUIRE_SHELLS) but is not installed`
    ).toBe(true);
  });

  it(`its parser rejects a script known to be broken (the control)`, () => {
    const run = parse(shell, `broken-${shell}`, SHELLS[shell].broken);
    // The shell ran and refused it: a shell that could not start has no exit code, which is not a
    // rejection.
    expect(run.error).toBeUndefined();
    expect(typeof run.status).toBe("number");
    expect(run.status, run.stderr).not.toBe(0);
  });

  it("parses with no error, for a nextly whose path needs quoting", () => {
    const { script } = completionScript(shell, ["/usr/bin/node", AWKWARD]);
    const run = parse(shell, `nextly-${shell}`, script);
    expect({ status: run.status, stderr: run.stderr }).toEqual({
      status: 0,
      stderr: "",
    });
  });

  it("gives back a quoted word exactly as it was given", () => {
    const run = spawnSync(
      program,
      SHELLS[shell].print(quoteForShell(shell, AWKWARD)),
      { encoding: "utf8" }
    );
    expect({ status: run.status, stdout: run.stdout }).toEqual({
      status: 0,
      stdout: AWKWARD,
    });
  });
});
