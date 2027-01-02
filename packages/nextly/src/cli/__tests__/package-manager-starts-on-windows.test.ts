/**
 * What the two functions that start a package manager hand to the system on
 * Windows, where npm, pnpm and yarn are `.cmd` files: `cmd.exe` with one line
 * in which each argument stands whole, in quotes, whatever characters it
 * holds, and never Node's `shell` option. A folder, a version and a package's
 * name all come from outside, so each is one argument and nothing else.
 *
 * Run as on Windows wherever this runs: the platform reads `win32` while the
 * modules load and start the manager, `npm.cmd` is a file on the path, and the
 * system's own `spawn` is watched instead of run.
 */
import { EventEmitter } from "node:events";
import {
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join, relative } from "node:path";

import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";

const childProcess = createRequire(import.meta.url)(
  "node:child_process"
) as typeof import("node:child_process");

interface Started {
  command: string;
  args: string[];
  options: Record<string, unknown>;
}

/** Read before the platform is made to say so. */
const ON_WINDOWS = process.platform === "win32";
// oxlint-disable-next-line turbo/no-undeclared-env-vars
const COMSPEC = process.env.comspec;
const started: Started[] = [];
const platform = Object.getOwnPropertyDescriptor(process, "platform")!;
let bin: string;
let project: string;
let runInstall: (typeof import("../commands/plugins-add/run-install"))["runInstall"];
let runManager: (typeof import("../commands/upgrade-packages/package-manager"))["runManager"];

beforeAll(async () => {
  bin = realpathSync(mkdtempSync(join(tmpdir(), "nextly-manager-")));
  project = realpathSync(mkdtempSync(join(tmpdir(), "nextly-project-")));
  for (const folder of [bin, project]) {
    writeFileSync(join(folder, "npm.cmd"), "@echo off\r\n");
  }
  Object.defineProperty(process, "platform", { ...platform, value: "win32" });
  vi.stubEnv("PATH", bin);
  // In lower case, as the file above is, for a file system that tells the two apart.
  vi.stubEnv("PATHEXT", ".com;.exe;.bat;.cmd");
  vi.stubEnv("comspec", "cmd.exe");
  vi.spyOn(childProcess, "spawn").mockImplementation(((
    command: string,
    args: string[],
    options: Record<string, unknown>
  ) => {
    started.push({ command, args, options });
    const child = Object.assign(new EventEmitter(), {
      pid: undefined,
      stdout: new EventEmitter(),
      stderr: new EventEmitter(),
    });
    for (const stream of [child.stdout, child.stderr]) {
      Object.assign(stream, { setEncoding: () => stream });
    }
    setImmediate(() => child.emit("close", 0));
    return child;
  }) as never);
  ({ runInstall } = await import("../commands/plugins-add/run-install"));
  ({ runManager } = await import(
    "../commands/upgrade-packages/package-manager"
  ));
});

afterAll(() => {
  Object.defineProperty(process, "platform", platform);
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
  rmSync(bin, { recursive: true, force: true });
  rmSync(project, { recursive: true, force: true });
});

beforeEach(() => {
  started.length = 0;
});

/** Each text from outside, and how it stands in the line. */
const TEXTS: [what: string, text: string, inLine: string][] = [
  ["a folder with a space", "./my plugin", '"./my plugin"'],
  ["a folder with an ampersand", "./a & b", '"./a & b"'],
  ["a percent sign", "./100%PATH%", '"./100%%cd:~,%PATH%%cd:~,%"'],
  ["a range with a caret", "@acme/seo@^1 || ^2", '"@acme/seo@^1 || ^2"'],
  [
    "a range that would redirect",
    "@acme/seo@>=1.0.0 <2.0.0",
    '"@acme/seo@>=1.0.0 <2.0.0"',
  ],
  ["a quote", './a" & b', '"./a"" & b"'],
];

describe.each([
  ["runInstall", (args: string[], cwd: string) => runInstall("npm", args, cwd)],
  ["runManager", (args: string[], cwd: string) => runManager("npm", args, cwd)],
] as const)("%s, started on Windows", (_name, run) => {
  it.each(TEXTS)(
    "hands over %s as one argument",
    async (_what, text, inLine) => {
      await run(["install", text], project);

      expect(started).toHaveLength(1);
      const [{ command, args, options }] = started;
      expect(command).toBe("cmd.exe");
      // No startup commands (/d), no `!name!` read as a variable (/v:off), one quoted line (/s).
      expect(args.slice(0, -1)).toEqual(["/d", "/e:on", "/v:off", "/s", "/c"]);
      expect(args.at(-1)).toBe(
        `""${join(bin, "npm.cmd")}" "install" ${inLine}"`
      );
      expect(options.shell).toBeFalsy();
      // As written, so that nothing quotes the line a second time.
      expect(options.windowsVerbatimArguments).toBe(true);
      // The project's folder is where it starts, never a part of the line.
      expect(options.cwd).toBe(project);
    }
  );
});

it("finds a manager in a folder of the PATH that stands in quotes", async () => {
  vi.stubEnv("PATH", `"${bin}"`);
  await runInstall("npm", ["install"], project);
  vi.stubEnv("PATH", bin);
  expect(started[0]?.args.at(-1)).toContain(join(bin, "npm.cmd"));
});

describe("the command line's own code", () => {
  const SRC = join(import.meta.dirname, "..", "..");

  /** Every source file of the package that starts a process. */
  const starters = readdirSync(SRC, { recursive: true, encoding: "utf8" })
    .filter(
      file => /\.ts$/.test(file) && !/(?:\.test|\.d)\.ts$|__tests__/.test(file)
    )
    .map(file => ({ file, text: readFileSync(join(SRC, file), "utf8") }))
    .filter(({ text }) =>
      /["'](?:(?:node:)?child_process|cross-spawn|execa)["']/.test(text)
    );

  it("starts no process through a shell", () => {
    // The control: the files read are the ones that start something.
    const names = starters.map(({ file }) => file.replaceAll("\\", "/"));
    expect(names).toContain("cli/utils/start-package-manager.ts");
    expect(names).toContain("cli/open-address/index.ts");

    const throughAShell = starters.flatMap(({ file, text }) =>
      text
        .split("\n")
        .map((line, at) => ({ line, at: at + 1 }))
        .filter(
          ({ line }) =>
            // `shell: false` says there is none; the other two always use one.
            (/\bshell\s*(?::(?!\s*false\b)|[,}])/.test(line) &&
              !/^\s*(?:\*|\/\/)/.test(line)) ||
            (/\b(?:exec|execSync)\s*(?:,|\}|\()/.test(line) &&
              /child_process|execSync\(/.test(line))
        )
        .map(
          ({ line, at }) =>
            `${relative(SRC, join(SRC, file))}:${at} ${line.trim()}`
        )
    );
    expect(throughAShell).toEqual([]);
  });
});

// The system's own word on it: a real `.cmd` file, in a folder with a space, given each text.
describe.runIf(ON_WINDOWS)("a manager that is a .cmd file, run", () => {
  beforeAll(() => {
    // The system's own from here on: its `spawn`, and its command line by its whole path.
    vi.mocked(childProcess.spawn).mockRestore();
    vi.stubEnv("comspec", COMSPEC);
  });

  it.each(TEXTS)("is given %s as it was handed over", async (_what, text) => {
    const folder = join(bin, "a folder");
    mkdirSync(folder, { recursive: true });
    writeFileSync(
      join(folder, "echo.mjs"),
      'import { writeFileSync } from "node:fs"; writeFileSync(process.env.TOLD, JSON.stringify(process.argv.slice(2)));'
    );
    writeFileSync(
      join(folder, "npm.cmd"),
      `@"${process.execPath}" "%~dp0\\echo.mjs" %*\r\n`
    );
    const told = join(folder, "told.json");
    vi.stubEnv("TOLD", told);
    vi.stubEnv("PATH", folder);

    expect(await runInstall("npm", ["install", text], project)).toEqual({
      code: 0,
      stopped: false,
    });
    expect(JSON.parse(readFileSync(told, "utf8"))).toEqual(["install", text]);
  });
});
