/**
 * The connection string is a secret. Given with `--database-url <url>` or on
 * standard input (`--database-url -`), it lands only in the ignored `.env`,
 * the example file keeps a placeholder, and no user name, password or query
 * parameter from it is printed or passed to any command the scaffold runs.
 */
import { mkdir, readFile, readdir, stat } from "node:fs/promises";
import path from "node:path";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  connectionSecrets,
  holdsCredentials,
  redactConnection,
  redactUrlsIn,
  safeConnection,
} from "../lib/connection-string";

import { createNextly } from "../create-nextly";

import { KEYS, ui } from "./clack-recorder";
import { REVIEW, drive, freshTerminal } from "./questions-harness";
import {
  type FakeRun,
  HERMETIC,
  TEMPLATES,
  USER_AGENTS,
  captureConsole,
  installFakeManagers,
  makeWorkdir,
  removeWorkdir,
  printed,
  runCli,
} from "./scaffold-harness";

vi.mock("@clack/prompts", async () =>
  (await import("./clack-recorder")).clack()
);
vi.mock("@nextlyhq/telemetry", async () =>
  (await import("./clack-recorder")).telemetry()
);
// These runs are about other things than the connection: the server they
// name is not there, so the test before writing answers "connected". What it
// does with a real or an unreachable server is connection-test*.test.ts's.
// The guided setup draws on a terminal of the test's own.
vi.mock("../prompts/guided-terminal", async () =>
  (await import("./questions-harness")).guidedTerminalModule()
);
vi.mock("../connection-test/test-connection", async importOriginal => ({
  ...(await importOriginal<
    typeof import("../connection-test/test-connection")
  >()),
  testConnection: async () => ({
    ok: true,
    server: "PostgreSQL 17.2",
    database: "app",
  }),
}));

const USER = "scaffold_user";
const PASSWORD = "S3cr3t-Pa55";
const QUERY_SECRET = "Qu3ry-S3cret";
const URL_WITH_SECRETS = `postgresql://${USER}:${PASSWORD}@db.example.com:5432/app?sslpassword=${QUERY_SECRET}`;
const SECRETS = [USER, PASSWORD, QUERY_SECRET];

let dir: string;
let work: string;
let fakes: FakeRun;

beforeEach(async () => {
  ui.reset();
  captureConsole();
  dir = await makeWorkdir("nextly-url-secret-");
  work = path.join(dir, "work");
  await mkdir(work);
  fakes = await installFakeManagers(dir);
  vi.stubEnv("npm_config_user_agent", USER_AGENTS.pnpm);
  // A DATABASE_URL on the machine running the tests would answer for a
  // missing --database-url.
  vi.stubEnv("DATABASE_URL", "");
});
afterEach(async () => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  await removeWorkdir(dir);
});

const allOutput = () => [...ui.out, ...printed].join("\n");

/** Every file under `root` but `.env`, which holds the real values. */
async function filesOtherThanEnv(root: string): Promise<string[]> {
  const found: string[] = [];
  for (const entry of await readdir(root)) {
    const file = path.join(root, entry);
    if ((await stat(file)).isDirectory()) {
      if (entry === "node_modules") continue;
      found.push(...(await filesOtherThanEnv(file)));
    } else if (!(root === path.join(work, "my-app") && entry === ".env")) {
      found.push(file);
    }
  }
  return found;
}

async function expectKeptSecret(project: string): Promise<void> {
  // In the ignored env file, as given.
  expect(await readFile(path.join(project, ".env"), "utf-8")).toContain(
    `DATABASE_URL=${URL_WITH_SECRETS}`
  );
  const ignored = (await readFile(path.join(project, ".gitignore"), "utf-8"))
    .split(/\r?\n/)
    .map(line => line.trim());
  expect(ignored).toContain(".env");
  // A placeholder in the example file.
  expect(await readFile(path.join(project, ".env.example"), "utf-8")).toMatch(
    /DATABASE_URL=postgres(ql)?:\/\/.*localhost/
  );
  // Nowhere else: no other file, nothing printed, no command's arguments.
  for (const file of await filesOtherThanEnv(project)) {
    const text = await readFile(file, "utf-8").catch(() => "");
    for (const secret of SECRETS) expect(text, file).not.toContain(secret);
  }
  const said = allOutput();
  for (const secret of SECRETS) expect(said).not.toContain(secret);
  const commands = JSON.stringify(await fakes.calls());
  for (const secret of SECRETS) expect(commands).not.toContain(secret);
}

const FLAGS = ["my-app", "-t", "blank", "-d", "postgresql", "--yes"];

describe("the connection string is kept secret", () => {
  it("given as --database-url <url>: in .env only, printed nowhere", async () => {
    const code = await runCli(
      [...FLAGS, "--database-url", URL_WITH_SECRETS, ...HERMETIC],
      { cwd: work }
    );

    expect(code).toBe(0);
    await expectKeptSecret(path.join(work, "my-app"));
    // And the run says how to keep it out of the command line next time.
    expect(allOutput()).toContain("--database-url -");
  });

  it("given on standard input (--database-url -): absent from the arguments too", async () => {
    const args = [...FLAGS, "--database-url", "-", ...HERMETIC];

    const code = await runCli(args, {
      cwd: work,
      stdin: `${URL_WITH_SECRETS}\n`,
    });

    expect(code).toBe(0);
    for (const secret of SECRETS) {
      expect(args.join(" ")).not.toContain(secret);
    }
    await expectKeptSecret(path.join(work, "my-app"));
    expect(allOutput()).not.toContain("went through the command line");
  });

  it("an error that quotes the connection string prints only its safe form", async () => {
    vi.stubEnv("FAKE_PM_FAIL_WITH", URL_WITH_SECRETS);

    const code = await runCli(
      [...FLAGS, "--database-url", URL_WITH_SECRETS, ...HERMETIC],
      { cwd: work }
    );

    expect(code).toBe(1);
    const said = allOutput();
    expect(said).toContain("install failed: postgresql://***@db.example.com");
    for (const secret of SECRETS) expect(said).not.toContain(secret);
  });

  it("a URL for another database than --database is refused, nothing written", async () => {
    const code = await runCli(
      [
        "my-app",
        "-d",
        "mysql",
        "--yes",
        "--database-url",
        URL_WITH_SECRETS,
        ...HERMETIC,
      ],
      { cwd: work }
    );

    expect(code).toBe(1);
    expect(await readdir(work)).toEqual([]);
    expect(allOutput()).toContain(
      "is a postgresql connection string, but --database is mysql"
    );
    for (const secret of SECRETS) expect(allOutput()).not.toContain(secret);
  });

  it("a URL without --database is refused, naming the flag", async () => {
    const code = await runCli(
      ["my-app", "--yes", "--database-url", URL_WITH_SECRETS, ...HERMETIC],
      { cwd: work }
    );

    expect(code).toBe(1);
    expect(await readdir(work)).toEqual([]);
    expect(allOutput()).toContain("Pass -d postgresql");
  });

  it("a misspelt --database-url=<url> is refused without printing the URL's secrets", async () => {
    const code = await runCli(
      ["my-app", "-d", "postgresql", `--database-urll=${URL_WITH_SECRETS}`],
      { cwd: work }
    );

    expect(code).toBe(1);
    expect(await readdir(work)).toEqual([]);
    expect(allOutput()).toContain(
      "unknown option '--database-urll=postgresql://***@db.example.com:5432/app?***'"
    );
    for (const secret of SECRETS) expect(allOutput()).not.toContain(secret);
  });

  it("a connection string given to another flag is masked in a runtime error", async () => {
    // --local-template takes a path, so the error quotes the value back, with
    // its `//` collapsed: no URL pattern finds it there.
    const code = await runCli(
      [...FLAGS, "--local-template", URL_WITH_SECRETS],
      { cwd: work }
    );

    expect(code).toBe(1);
    const said = allOutput();
    for (const secret of SECRETS) expect(said).not.toContain(secret);
  });

  for (const password of ['pa"ss', "pa'ss", "pa ss"]) {
    it(`a misspelt --database-urll=<url> with ${JSON.stringify(password)} in the password prints none of it`, async () => {
      const url = `postgresql://dbuser:${password}@db.example.com/app`;

      const code = await runCli(["my-app", `--database-urll=${url}`], {
        cwd: work,
      });

      expect(code).toBe(1);
      const said = allOutput();
      expect(said).toContain("unknown option");
      for (const fragment of [password, "dbuser", "ss@db"]) {
        expect(said).not.toContain(fragment);
      }
    });
  }

  it("a direct createNextly call with a URL for another database is refused, nothing written", async () => {
    vi.spyOn(process, "exit").mockImplementation(code => {
      throw new Error(`process.exit(${String(code)})`);
    });

    await expect(
      createNextly({
        cwd: work,
        defaults: true,
        projectNameFromArg: "my-app",
        database: "postgresql",
        databaseUrl: "mysql://host/app",
        skills: false,
        localTemplatePath: TEMPLATES,
      })
    ).rejects.toThrow("process.exit(1)");
    expect(await readdir(work)).toEqual([]);
    expect(allOutput()).toContain(
      "is a mysql connection string, but --database is postgresql"
    );
  });

  it("--database-url - with nothing on standard input is refused, nothing written", async () => {
    const code = await runCli([...FLAGS, "--database-url", "-", ...HERMETIC], {
      cwd: work,
      stdin: "",
    });

    expect(code).toBe(1);
    expect(await readdir(work)).toEqual([]);
    expect(allOutput()).toContain("read nothing from standard input");
  });

  it("asked at a terminal, the connection string is masked as it is typed", async () => {
    const term = freshTerminal();
    // Everything drawn on the terminal, every frame, not only what stays.
    const drawn: string[] = [];
    const write = term.output.write.bind(term.output);
    term.output.write = ((chunk: unknown, ...rest: never[]) => {
      drawn.push(String(chunk));
      return write(chunk as string, ...rest);
    }) as typeof term.output.write;
    const driver = drive([
      { on: "◆ Where will the site run?", keys: [KEYS.enter] },
      {
        on: "◆ PostgreSQL connection string",
        keys: [
          ...Array.from({ length: 60 }, () => KEYS.backspace),
          ...URL_WITH_SECRETS,
          KEYS.enter,
        ],
      },
      { on: "◆ Features", keys: [KEYS.tab] },
      { on: REVIEW, keys: [KEYS.enter] },
    ]);

    const code = await runCli(
      ["my-app", "-t", "blank", "-d", "postgresql", ...HERMETIC],
      { cwd: work, tty: true }
    );
    await driver.done;

    expect(code).toBe(0);
    expect(ui.asked).toEqual([]);
    for (const secret of SECRETS) {
      expect(drawn.join("")).not.toContain(secret);
    }
    expect(term.screen()).toContain(
      "◇ PostgreSQL connection string · postgresql://•••••••••••••:•••••••••••@db.example.com:5432/app?••••••••••••••••••••••••"
    );
    await expectKeptSecret(path.join(work, "my-app"));
  });
});

describe("scrubbing printed text", () => {
  it("masks the URL, the user name, the password and every query value", () => {
    const message = `connect to ${URL_WITH_SECRETS} failed for user "${USER}" (password ${PASSWORD}, sslpassword=${QUERY_SECRET})`;

    const scrubbed = redactConnection(message, URL_WITH_SECRETS);

    for (const secret of SECRETS) expect(scrubbed).not.toContain(secret);
    expect(scrubbed).toContain("db.example.com");
  });

  it("masks percent-encoded credentials in both spellings", () => {
    const url = "mysql://us%40er:p%40ss%21word@localhost/app";
    const scrubbed = redactConnection(
      "us@er p@ss!word us%40er p%40ss%21word",
      url
    );
    expect(scrubbed).not.toMatch(/us@er|p@ss!word|us%40er|p%40ss%21word/);
    expect(connectionSecrets(undefined)).toEqual([]);
  });

  it("masks a password holding an unencoded @, and one no URL parser reads", () => {
    const withAt = "mysql://root:p@ss@localhost/db";
    expect(
      redactConnection("Access denied for root:p@ss@localhost", withAt)
    ).not.toMatch(/p@ss|ss@/);
    const unparsable = "postgresql://admin:pa#ss/wd@db.example.com/app";
    const said = redactConnection(
      'auth failed for "admin" with pa#ss/wd',
      unparsable
    );
    expect(said).not.toContain("admin");
    expect(said).not.toContain("pa#ss/wd");
    expect(redactConnection(unparsable, unparsable)).toBe(
      "postgresql://***@db.example.com/app"
    );
  });

  it("masks a fragment only where it stands alone, so messages stay readable", () => {
    const url =
      "postgresql://postgres:pw-secret@localhost:5432/app?sslmode=require";
    expect(redactConnection(`connect to ${url}`, url)).toBe(
      "connect to postgresql://***@localhost:5432/app?***"
    );
    expect(redactConnection('SSL is required for user "postgres"', url)).toBe(
      'SSL is required for user "***"'
    );
  });

  it("masks a one- or two-character user name and password", () => {
    const url = "postgresql://ab:xy@host/db";
    expect(
      redactConnection(
        'authentication failed for user "ab" (password "xy")',
        url
      )
    ).toBe('authentication failed for user "***" (password "***")');
  });

  it("masks the whole of an ambiguous URL, whose host may be the password's end", () => {
    const url = "postgresql://user:pa@ss?word@db.example/app";
    expect(safeConnection(url)).toBe("postgresql://***");
    const said = redactConnection(`cannot reach ${url}; user:pa@ss?word`, url);
    expect(said).not.toMatch(/pa@ss|ss\?word|word@/);
  });

  it("masks a query value whose valid escapes sit beside a malformed one", () => {
    const url = "postgresql://db.example.com/app?sslpassword=secret%20word%ZZ";
    const said = redactConnection(
      "could not authenticate with sslpassword 'secret word%ZZ'",
      url
    );
    expect(said).not.toContain("secret word");
  });

  it("masks a query value in its form-decoded spelling, where + reads as a space", () => {
    const url = "postgresql://db.example.com/app?sslpassword=secret+word";
    const said = redactConnection(
      "could not authenticate with sslpassword 'secret word'",
      url
    );
    expect(said).not.toContain("secret word");
  });

  it("masks a query value holding an @, which reads like the credentials' end", () => {
    const url = "postgresql://localhost/app?sslpassword=S3cr3t@TailSecret";
    expect(safeConnection(url)).toBe("postgresql://***");
    const said = redactConnection(
      `cannot reach ${url}; sslpassword=S3cr3t@TailSecret, TailSecret`,
      url
    );
    expect(said).not.toMatch(/S3cr3t|TailSecret/);
  });

  it("masks the whole of a URL whose @ was left out, keeping file: messages intact", () => {
    const url = "postgresql://alice:swordfish/db";
    expect(safeConnection(url)).toBe("postgresql://***");
    const said = redactConnection(`connect to ${url} failed for alice`, url);
    expect(said).not.toMatch(/alice|swordfish/);
    const file = "file:./data/nextly.db";
    expect(redactConnection(`file not found: ${file}`, file)).toBe(
      "file not found: ***"
    );
  });

  it("reduces every URL in a message to its safe form", () => {
    expect(
      redactUrlsIn(
        `error: unknown option '--database-urll=${URL_WITH_SECRETS}'`
      )
    ).toBe(
      "error: unknown option '--database-urll=postgresql://***@db.example.com:5432/app?***'"
    );
  });

  it("knows a URL with no credentials from one with them", () => {
    expect(holdsCredentials("postgresql://localhost:5432/app")).toBe(false);
    expect(holdsCredentials(URL_WITH_SECRETS)).toBe(true);
    expect(holdsCredentials("not a url")).toBe(true);
  });
});
