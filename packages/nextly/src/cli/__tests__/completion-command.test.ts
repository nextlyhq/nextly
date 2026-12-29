/**
 * `nextly completion <shell>` and the completion requests its script sends, as a shell runs them.
 *
 * - `nextly completion bash|zsh|fish|powershell` prints the script, its first line naming the
 *   shell and its header the line that installs it, and the script runs the `nextly` that printed
 *   it by its real path; `--json` gives the same as one document; another shell is refused.
 * - `nextly __complete` in a project whose configuration throws as it loads, beside an environment
 *   file, still answers with core's commands, exits 0 and prints nothing on standard error: it
 *   loads no configuration and reads no environment file (the read probe sees neither), and sends
 *   no usage data (debug mode prints no event, where a command it prints one for is the control).
 * - Through each shell's own completion machinery, where the shell is installed: bash's function
 *   with `COMP_LINE` set (a colon name completed whole), zsh's with `compadd` stood in for,
 *   fish's `complete -C`, PowerShell's `TabExpansion2`.
 *
 * What would separate a correct completion from a plausible broken one: answers read from the
 * project's catalogue (the throwing configuration, and the probe, would show it); a request run as
 * a command (its usage event, and its first line); a script that hands a shell the words after the
 * last colon as given (bash would double `migrate:`), or that sends `nextly` itself as a typed word.
 */
import { spawnSync } from "node:child_process";
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

import { CI_MARKERS, DEPLOY_BUILD_MARKERS } from "@nextlyhq/telemetry";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { COMPLETION_SHELLS } from "../../operations/core/discover/completion-scripts";
import type { CompletionShell } from "../../operations/core/discover/completion-scripts";

import { asPerson } from "./helpers/person-environment";
import { ENTRY_ENV, NEXTLY_RUN_TIMEOUT, runNextly } from "./helpers/run-nextly";

const ENTRY = realpathSync(
  fileURLToPath(new URL("../nextly.ts", import.meta.url))
);
const READ_PROBE = pathToFileURL(
  fileURLToPath(new URL("./helpers/file-read-probe.mjs", import.meta.url))
).href;
const USAGE_PRELOAD = pathToFileURL(
  fileURLToPath(
    new URL("./helpers/usage-receiver-preload.mjs", import.meta.url)
  )
).href;

/** The first line of each shell's script. */
const FIRST_LINE: Readonly<Record<CompletionShell, string>> = {
  bash: "# nextly completion for bash",
  zsh: "#compdef nextly",
  fish: "# nextly completion for fish",
  powershell: "# nextly completion for PowerShell",
};

/**
 * A path as each shell's script must write it, in single quotes: bash and zsh leave the quotes for
 * a quote in it, fish escapes a quote and every backslash, PowerShell doubles a quote.
 */
const WRITTEN: Readonly<Record<CompletionShell, (path: string) => string>> = {
  bash: path => `'${path.replaceAll("'", "'\\''")}'`,
  zsh: path => `'${path.replaceAll("'", "'\\''")}'`,
  fish: path => `'${path.replaceAll("\\", "\\\\").replaceAll("'", "\\'")}'`,
  powershell: path => `'${path.replaceAll("'", "''")}'`,
};

/** The start of each line debug mode prints for a usage event. */
const DEBUG_EVENT = /^nextly usage data \(debug, not sent/m;

let scratch: string;
let empty: string;
let throwing: string;
let home: string;
const scripts = new Map<CompletionShell, string>();
let probes = 0;

beforeAll(async () => {
  // The real path, as the processes started in it report it (macOS's temp folder is a link).
  scratch = realpathSync(mkdtempSync(join(tmpdir(), "nextly-completion-")));
  empty = join(scratch, "empty");
  mkdirSync(empty);
  home = join(scratch, "home");
  mkdirSync(home);
  throwing = join(scratch, "throwing");
  mkdirSync(throwing);
  writeFileSync(
    join(throwing, "nextly.config.ts"),
    'throw new Error("the project configuration was evaluated");\nexport default {};\n'
  );
  writeFileSync(join(throwing, ".env"), "NEXTLY_COMPLETION_PROBE=1\n");
  // One script per shell, printed once and read by the cases below.
  for (const shell of COMPLETION_SHELLS) {
    const run = await runNextly(["completion", shell], empty);
    if (run.status === 0) scripts.set(shell, run.stdout);
  }
}, NEXTLY_RUN_TIMEOUT * 4);

afterAll(() => {
  rmSync(scratch, { recursive: true, force: true });
});

/** The script `nextly completion <shell>` printed, read from the run before all. */
function scriptFor(shell: CompletionShell): string {
  const script = scripts.get(shell);
  expect(
    script,
    `nextly completion ${shell} did not print a script`
  ).toBeDefined();
  return script ?? "";
}

/**
 * The environment of a run that would send usage data if it sent any: telemetry on, in debug mode
 * (each event printed on standard error, never sent), settings in the test's own home, no CI or
 * agent marker, and the receiver redirect loaded so nothing leaves the machine.
 */
function usageEnv(imports: string[]): Record<string, string | undefined> {
  const env: Record<string, string | undefined> = {
    NODE_OPTIONS: imports.map(each => `--import=${each}`).join(" "),
    NEXTLY_TELEMETRY_DISABLED: undefined,
    NEXTLY_TELEMETRY_DEBUG: "1",
    DO_NOT_TRACK: undefined,
    NEXTLY_TEST_USAGE_RECEIVER: "offline",
    HOME: home,
    USERPROFILE: home,
    XDG_CONFIG_HOME: join(home, ".config"),
    APPDATA: join(home, "AppData", "Roaming"),
    LOCALAPPDATA: join(home, "AppData", "Local"),
  };
  for (const names of [
    ...Object.values(CI_MARKERS),
    ...Object.values(DEPLOY_BUILD_MARKERS),
  ]) {
    for (const name of names) env[name] = undefined;
  }
  const person = asPerson(process.env);
  for (const name of Object.keys(process.env)) {
    if (!(name in person)) env[name] = undefined;
  }
  return env;
}

describe("nextly completion <shell>", () => {
  it.each(COMPLETION_SHELLS)(
    "prints the %s script, with the line that installs it",
    shell => {
      const script = scriptFor(shell);
      const lines = script.split("\n");
      expect(lines[0]).toBe(FIRST_LINE[shell]);
      expect(script).toMatch(/^# Install: nextly completion /m);
      expect(script).toContain(`nextly completion ${shell}`);
      // It runs the nextly that printed it, by that entry's real path.
      expect(script).toContain(WRITTEN[shell](ENTRY));
    }
  );

  it(
    "gives the script as one JSON document with --json",
    async () => {
      const run = await runNextly(["completion", "zsh", "--json"], empty);
      expect(run.status, run.stderr).toBe(0);
      const document = JSON.parse(run.stdout) as {
        ok: boolean;
        operation: string;
        result: { shell: string; install: string; script: string };
      };
      expect(document.ok).toBe(true);
      expect(document.operation).toBe("completion");
      expect(document.result.shell).toBe("zsh");
      expect(document.result.install).toMatch(/^nextly completion zsh > /);
      expect(document.result.script.split("\n")[0]).toBe("#compdef nextly");
    },
    NEXTLY_RUN_TIMEOUT
  );

  it(
    "refuses a shell it has no script for, naming the four it has",
    async () => {
      const run = await runNextly(["completion", "tcsh"], empty);
      expect(run.status).toBe(1);
      expect(run.stdout).toBe("");
      // Naming the four it has a script for.
      expect(run.stderr).toContain('"bash"|"zsh"|"fish"|"powershell"');
    },
    NEXTLY_RUN_TIMEOUT
  );
});

describe("nextly __complete, the request a script sends", () => {
  it(
    "answers in a project whose configuration throws, reading neither it nor the environment file",
    async () => {
      probes += 1;
      const out = join(scratch, `reads-${probes}.json`);
      const run = await runNextly(
        ["__complete", "bash", "--current=com", "--"],
        throwing,
        {
          ...usageEnv([READ_PROBE, USAGE_PRELOAD]),
          NEXTLY_READ_PROBE_OUT: out,
        }
      );
      expect({
        status: run.status,
        stdout: run.stdout,
        stderr: run.stderr,
      }).toEqual({
        status: 0,
        stdout: "commands\ncompletion\n",
        stderr: "",
      });
      expect(JSON.parse(readFileSync(out, "utf8"))).toEqual([]);
    },
    NEXTLY_RUN_TIMEOUT
  );

  it(
    "sends no usage data, where a command run alike sends its event (the control)",
    async () => {
      const env = usageEnv([USAGE_PRELOAD]);
      const command = await runNextly(["completion", "bash"], empty, env);
      expect(command.stderr).toMatch(DEBUG_EVENT);
      const request = await runNextly(
        ["__complete", "zsh", "--current=sit", "--"],
        empty,
        env
      );
      expect(request.status, request.stderr).toBe(0);
      expect(request.stdout).toMatch(/^sites\t/);
      expect(request.stderr).not.toMatch(DEBUG_EVENT);
    },
    NEXTLY_RUN_TIMEOUT * 2
  );
});

/** Whether `program` runs on this machine. */
function installed(program: string): boolean {
  const run = spawnSync(program, ["--version"], { encoding: "utf8" });
  return run.error === undefined && run.status === 0;
}

/** The environment a shell runs the script's `nextly` in: the CLI from source, telemetry off. */
const SHELL_ENV: NodeJS.ProcessEnv = {
  ...process.env,
  ...ENTRY_ENV,
  NEXTLY_TELEMETRY_DISABLED: "1",
};

/**
 * The extension a shell needs on a file before it reads the file as a script. PowerShell runs only
 * a `.ps1` file as one: dot-sourcing a file without it starts the file as a program (a document,
 * where it is not executable), so the script never runs in the session and no completer is
 * registered. The installed script is read from `$PROFILE`, a `.ps1` file, so the file here is too.
 */
const SCRIPT_EXTENSION: Readonly<Partial<Record<CompletionShell, string>>> = {
  powershell: ".ps1",
};

/** `shell` running `code` after loading the script from a file, with the answers it prints. */
function throughShell(
  program: string,
  args: (file: string) => string[],
  shell: CompletionShell
): { status: number | null; stdout: string; stderr: string } {
  const file = join(scratch, `script-${shell}${SCRIPT_EXTENSION[shell] ?? ""}`);
  writeFileSync(file, scriptFor(shell));
  const run = spawnSync(program, args(file), {
    cwd: throwing,
    encoding: "utf8",
    env: SHELL_ENV,
    timeout: NEXTLY_RUN_TIMEOUT,
  });
  return { status: run.status, stdout: run.stdout, stderr: run.stderr };
}

/** bash completing `line`, as its completion function sees it: the words it puts in COMPREPLY. */
function bashCompletes(line: string, command = "nextly"): string[] {
  // bash hands the function the command word as $1, as it names the command it completes.
  const run = throughShell(
    "bash",
    file => [
      "-c",
      `source "$1"; COMP_LINE="$2"; COMP_POINT=\${#COMP_LINE}; _nextly_completion "$3"; printf '%s\\n' "\${COMPREPLY[@]}"`,
      "bash",
      file,
      line,
      command,
    ],
    "bash"
  );
  expect(run.status, run.stderr).toBe(0);
  return run.stdout.split("\n").filter(Boolean);
}

describe.skipIf(!installed("bash"))(
  "through bash's completion function",
  () => {
    it(
      "completes a command word, a group's verb and an argument's values",
      () => {
        expect(bashCompletes("nextly sit")).toEqual(["sites"]);
        expect(bashCompletes("nextly sites ")).toEqual([
          "add",
          "list",
          "remove",
        ]);
        expect(bashCompletes("nextly completion z")).toEqual(["zsh"]);
      },
      NEXTLY_RUN_TIMEOUT * 3
    );

    it(
      "completes a name holding a colon to the part bash replaces",
      () => {
        // bash replaces only `st`, after the colon: the answer is that part, so the line reads
        // `migrate:status` rather than `migrate:migrate:status`.
        expect(bashCompletes("nextly migrate:st")).toEqual(["status"]);
      },
      NEXTLY_RUN_TIMEOUT
    );

    it(
      "completes a quoted word whole, since bash splits nothing inside quotes",
      () => {
        // Inside a quote bash replaces what follows the quote, `:` and `=` included, so the answer
        // is the whole word; bash then closes the quote (`"migrate:status"`).
        expect(bashCompletes('nextly "migrate:st')).toEqual(["migrate:status"]);
        expect(bashCompletes("nextly 'migrate:st")).toEqual(["migrate:status"]);
        expect(bashCompletes('nextly --mode="p')).toEqual(["production"]);
      },
      NEXTLY_RUN_TIMEOUT * 3
    );

    it(
      "completes a flag's value written with = to the part bash replaces",
      () => {
        // bash splits at `=` too, and replaces only `p`: the line reads `--mode=production`
        // rather than `--mode=--mode=production`.
        expect(bashCompletes("nextly --mode=p")).toEqual(["production"]);
      },
      NEXTLY_RUN_TIMEOUT
    );

    it(
      "keeps a quoted or escaped value one word",
      () => {
        // Split at its blank, the folder would be two words and `sit` an argument, with nothing
        // offered.
        expect(bashCompletes('nextly --cwd "/tmp/my project" sit')).toEqual([
          "sites",
        ]);
        expect(bashCompletes("nextly --cwd '/tmp/my project' sit")).toEqual([
          "sites",
        ]);
        expect(bashCompletes("nextly --cwd /tmp/my\\ project sit")).toEqual([
          "sites",
        ]);
      },
      NEXTLY_RUN_TIMEOUT * 3
    );

    // COMP_LINE holds the whole line: only the words of nextly's own command count, after the
    // last control operator outside quotes.
    it.each([
      "cd /app && nextly sit",
      "true; nextly sit",
      "echo x | nextly sit",
      "false || nextly sit",
      "sleep 1 & nextly sit",
      "echo x |& nextly sit",
      "(nextly sit",
      "echo $(nextly sit",
      'echo "a && b" ; nextly sit',
    ])(
      "completes the command after the last control operator: %s",
      line => {
        expect(bashCompletes(line)).toEqual(["sites"]);
      },
      NEXTLY_RUN_TIMEOUT
    );

    // Before nextly on its command: assignments, and prefix commands with their own words.
    it.each([
      "NEXTLY_TELEMETRY_DISABLED=1 nextly sit",
      'A=1 B="x y" nextly sit',
      "env A=1 nextly sit",
      "env -i A=1 nextly sit",
      "command nextly sit",
      "time nextly sit",
      "nohup nextly sit",
      "exec nextly sit",
    ])(
      "completes nextly's own words after what comes before it: %s",
      line => {
        expect(bashCompletes(line)).toEqual(["sites"]);
      },
      NEXTLY_RUN_TIMEOUT
    );

    it(
      "finds nextly by the path bash names it by",
      () => {
        expect(
          bashCompletes(
            "A=1 ./node_modules/.bin/nextly sit",
            "./node_modules/.bin/nextly"
          )
        ).toEqual(["sites"]);
      },
      NEXTLY_RUN_TIMEOUT
    );

    it(
      "reads a quoted or escaped operator as an ordinary character",
      () => {
        // Inside quotes or escaped, `&&` and `;` are words of nextly's line, so `sit` is an
        // argument here, not a command word.
        expect(bashCompletes('nextly commands "a && b" sit')).toEqual([]);
        expect(bashCompletes("nextly commands a\\; sit")).toEqual([]);
      },
      NEXTLY_RUN_TIMEOUT * 2
    );

    it(
      "lets a flag whose value is optional leave the next flag alone",
      () => {
        expect(
          bashCompletes("nextly migrate --accept-data-loss --back")
        ).toEqual(["--backup-confirmed"]);
      },
      NEXTLY_RUN_TIMEOUT
    );
  }
);

describe.skipIf(!installed("zsh"))("through zsh's completion function", () => {
  it(
    "hands compadd the words that may come next",
    () => {
      const run = throughShell(
        "zsh",
        file => [
          "-f",
          "-c",
          // compadd and _files stand in for compsys's, printing what they were handed.
          [
            'compadd() { while [[ $# -gt 0 && "$1" != -- ]]; do shift; done; shift; print -rl -- "$@"; }',
            "_files() { print -r -- FILES; }",
            'source "$1"',
            "words=(nextly sites l); CURRENT=3; _nextly",
            "words=(nextly --cwd ''); CURRENT=3; _nextly",
          ].join("\n"),
          "zsh",
          file,
        ],
        "zsh"
      );
      expect({ status: run.status, stdout: run.stdout }).toEqual({
        status: 0,
        // `list`, then the file names zsh falls back to after a flag that takes a path.
        stdout: "list\nFILES\n",
      });
    },
    NEXTLY_RUN_TIMEOUT * 2
  );
});

describe.skipIf(!installed("fish"))("through fish's completion", () => {
  it(
    "completes a command word with its description",
    () => {
      const run = throughShell(
        "fish",
        file => [
          "--no-config",
          "-c",
          `source ${JSON.stringify(file)}; complete -C 'nextly sit'`,
        ],
        "fish"
      );
      expect(run.status, run.stderr).toBe(0);
      expect(run.stdout).toMatch(/^sites\t\S/);
    },
    NEXTLY_RUN_TIMEOUT
  );
});

describe.skipIf(!installed("pwsh"))("through PowerShell's completion", () => {
  it(
    "completes a command word",
    () => {
      const run = throughShell(
        "pwsh",
        file => [
          "-NoLogo",
          "-NoProfile",
          "-NonInteractive",
          "-Command",
          `. '${file.replace(/'/g, "''")}'; (TabExpansion2 'nextly sit' 10).CompletionMatches | ForEach-Object { $_.CompletionText }`,
        ],
        "powershell"
      );
      expect(run.status, run.stderr).toBe(0);
      // PowerShell exits 0 when the script it was asked to load did not run, so what it said
      // about that goes with this assertion too.
      expect(run.stdout.trim(), run.stderr).toBe("sites");
    },
    NEXTLY_RUN_TIMEOUT
  );
});
