/**
 * A command built from the operation list runs on a saved site, through its command door, only
 * when it names one: `--site <name>`, or `NEXTLY_SITE` in the process environment. Run through the
 * real program, in a project of the test's own, against a site on this machine
 * (`fixture-site`), with the system keychain made unreachable so sign-ins are kept in a file of
 * the test's own settings folder.
 *
 * - With neither, the run works on the local project, and the site hears nothing.
 * - With either, before the operation is sent: the site's discovery document; whether its door
 *   offers the operation ("needs Nextly … or later on …", nothing sent); the sign-in kept for it
 *   ("not signed in", naming `nextly login <name>`); who the door takes it to be; and then the
 *   target line on standard error, `● LIVE <host> · as <person>` (or `· <agent>, for <person>`),
 *   so `--json` stays one document. Every call names the protocol version, and no token is ever
 *   printed.
 * - The target line names the environment the site says it is in (`● STAGING <host> · …`), with
 *   `HELD` after it while the site is held, and the JSON document carries both. A site that says
 *   neither (an older Nextly) still runs, its line `● LIVE …` and both null in the document. A
 *   site that says something other than the environment the project saved it with is named by its
 *   own, with both printed and how to update the saved entry.
 * - AI access Off on the site ends the run with "AI access is off on <site>: …", even with a live
 *   `DATABASE_URL` set, which is never named or reached instead.
 * - `NEXTLY_SITE` set only in `.env` is never read: `site-flag-env-file.test.ts` runs the real
 *   process for it.
 * - A person's own change, at a terminal that can be asked, is asked about before it is sent: the
 *   site's plan from a dry run (or, where that fails, a summary of the input with its secrets
 *   hidden), then `Run this on <host>? [y/N]`, or the site's saved name typed for a run removing
 *   media. A no sends nothing to run, read from what the site received; `--yes` answers the y/N
 *   alone, and nothing for an agent; `--json` says whether the run was declined.
 *
 * What separates a correct run from a plausible broken one: a run that falls back to the database
 * when the door is shut; a target line printed on standard output, or after the operation was
 * sent; a call sent before the operation is known to be offered, or before a sign-in is found; a
 * site's text printed as it came; a run sent to the site after its question was answered no, or
 * without a question where a person could be asked.
 */
import { mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";

import {
  readOperation,
  writeOperation,
} from "../../operations/__tests__/fixtures";
import { queuedStubRun } from "../../operations/__tests__/long-run-fixtures";
import { jobOf } from "../../operations/long/job";
import { runProgram } from "../../operations/core/__tests__/run-program";
import { aiRefusalExitStatus } from "../commands/ai-status";
import { CliError } from "../errors/cli-error";
import { openSignInStore, type StoredSignIn } from "../keychain";
import { settingsFolder } from "../local-settings";
import { INTERRUPTED, type TerminalAnswer } from "../site-questions";

import {
  fixtureDocument,
  startFixtureSite,
  type FixtureSite,
} from "./helpers/fixture-site";
import { withoutAgentMarkers } from "./helpers/agent-markers";

/**
 * The answers the person types at the terminal, in order (null: the end of input; `INTERRUPTED`:
 * Ctrl-C), and each question asked.
 */
const terminal = vi.hoisted(() => ({
  answers: [] as TerminalAnswer[],
  asked: [] as string[],
}));

// The person at the terminal, played from `terminal.answers`: a question no answer is queued for
// is met as the end of input.
vi.mock("../site-questions/terminal-answer", () => ({
  answerAtTerminal: (question: string) => {
    terminal.asked.push(question);
    return Promise.resolve(terminal.answers.shift() ?? null);
  },
}));

// No system keychain here: every sign-in is kept in the file of the test's own settings folder.
vi.mock("@napi-rs/keyring", () => ({
  AsyncEntry: class {
    getPassword(): Promise<string | null> {
      return Promise.reject(new Error("no keychain on this machine"));
    }
    setPassword(): Promise<void> {
      return Promise.reject(new Error("no keychain on this machine"));
    }
    deletePassword(): Promise<boolean> {
      return Promise.reject(new Error("no keychain on this machine"));
    }
  },
}));

/** An operation the site door offers, and one only this machine's door does. */
const POSTS_LIST = readOperation({
  input: z.object({ limit: z.number().int().optional() }),
});
const LOCAL_ONLY = readOperation({
  id: "posts.tidy",
  command: ["posts", "tidy"],
  summary: "Tidy posts",
  input: z.object({}),
  examples: [{ summary: "Tidy", input: {} }],
  doors: ["local"],
});
/** A long operation: on a site, its run starts in the background and its job comes back. */
const POSTS_EXPORT = readOperation({
  id: "posts.export",
  command: ["posts", "export"],
  summary: "Export posts",
  input: z.object({}),
  examples: [{ summary: "Export", input: {} }],
  long: true,
  // A long operation records a run, so it writes: it offers a dry run.
  dryRun: true,
});
const OPERATIONS = [POSTS_LIST, LOCAL_ONLY, POSTS_EXPORT];
/** A critical run on this machine's door and the site's: it takes `--production-database`. */
const POSTS_PURGE = writeOperation({
  id: "posts.purge",
  command: ["posts", "purge"],
  summary: "Purge posts",
  level: "critical",
});

/** A run ID as a site's run record makes one. */
const RUN_ID = "0b6f1c2e-6d0a-4c3e-9a51-2f1e8d7c4b39";

/** The access token kept for the site: never to be printed. */
const TOKEN = "eyJfixture.access-token-d41d8cd98f00.signature";

let project: string;
let home: string;
let startedIn: string;
let site: FixtureSite;

/** The site's document, offering `posts.list` unless `offered` says otherwise. */
function documentOffering(offered: boolean) {
  return {
    ...fixtureDocument(site.url),
    operations: offered
      ? [
          {
            id: "posts.list",
            version: 1,
            command: ["posts", "list"],
            level: "read",
            long: false,
          },
        ]
      : [],
  };
}

/** Keeps a sign-in to the site, its access token good for an hour unless `expired`. */
async function signIn(expired = false): Promise<void> {
  const { store } = await openSignInStore({
    settingsFolder: settingsFolder(),
    projectFolder: project,
  });
  const kept: StoredSignIn = {
    site: site.url,
    issuer: site.url,
    credentialId: "ncc_fixture",
    accessToken: TOKEN,
    accessTokenExpiresAt: new Date(
      Date.now() + (expired ? -60_000 : 3_600_000)
    ).toISOString(),
    refreshToken: "refresh-fixture-token-7e4b",
    signInEndsAt: new Date(Date.now() + 86_400_000).toISOString(),
  };
  await store.replace(kept);
}

/**
 * The door's answer naming who the token acts for, and, where `about` is given, what the site
 * says of itself; without it, the answer an older site gives.
 */
function answersCaller(
  name: string,
  agent: string | null = null,
  about?: Record<string, unknown>
): void {
  site.routes.set("GET /command/caller", () => ({
    status: 200,
    body: {
      person: { id: "u1", name },
      credential: agent === null ? "cli-sign-in" : "agent-pass",
      agent,
      ...about,
    },
  }));
}

/** The project's saved-sites file, saving the fixture site as `live` with `entry`'s other keys. */
function savesLive(entry: Record<string, unknown> = {}): void {
  writeFileSync(
    join(project, "nextly.sites.json"),
    JSON.stringify({
      sites: { live: { url: site.url, issuer: site.url, ...entry } },
    })
  );
}

/**
 * What the run had written to standard error when the site received the run itself, read from
 * the spy the program's runner puts on it: the target line must be there already.
 */
let stderrWhenSent: string | undefined;

/** `stderrWhenSent` as the run left it, read after the run. */
const stderrAtSending = (): string | undefined => stderrWhenSent;

/** Everything written to standard error so far in this run. */
function stderrSoFar(): string {
  const write = process.stderr.write;
  return vi.isMockFunction(write)
    ? write.mock.calls.map(call => String(call[0])).join("")
    : "";
}

/** The door's answer to a run: done, with one post. */
function runsPostsList(): void {
  site.routes.set("POST /command", () => {
    stderrWhenSent = stderrSoFar();
    return {
      status: 200,
      body: {
        message: "Ran `nextly posts list`.",
        operation: "posts.list",
        status: "done",
        exitCode: 0,
        result: { items: [{ id: "p1" }] },
      },
    };
  });
}

/** `nextly <args>` with the fixture operations, in the test's project. */
const nextly = (...args: string[]) => runProgram(args, OPERATIONS);

/** The one JSON document a `--json` run wrote. */
function documentOf(stdout: string): Record<string, unknown> {
  const lines = stdout.split("\n").filter(line => line !== "");
  expect(lines).toHaveLength(1);
  return JSON.parse(lines[0] ?? "") as Record<string, unknown>;
}

/** The paths the site was sent, in order. */
const sent = () =>
  site.requests.map(request => `${request.method} ${request.path}`);

/** Whether standard input was a terminal before the test set it. */
let stdinWasTerminal: boolean | undefined;

/**
 * The run as a person at a terminal: no variable marking an agent, and standard input a
 * terminal. A test of an agent's run sets a marker, or takes the terminal away.
 */
function asPersonAtTerminal(): void {
  withoutAgentMarkers();
  stdinWasTerminal = process.stdin.isTTY;
  Object.defineProperty(process.stdin, "isTTY", {
    value: true,
    configurable: true,
  });
}

beforeEach(async () => {
  asPersonAtTerminal();
  project = realpathSync(mkdtempSync(join(tmpdir(), "nextly-site-flag-")));
  home = realpathSync(mkdtempSync(join(tmpdir(), "nextly-site-flag-home-")));
  for (const [name, value] of Object.entries({
    HOME: home,
    USERPROFILE: home,
    XDG_CONFIG_HOME: join(home, ".config"),
    APPDATA: join(home, "AppData", "Roaming"),
    NEXTLY_SITE: undefined,
    NEXTLY_OUTPUT: undefined,
    DATABASE_URL: undefined,
    DB_DIALECT: undefined,
  })) {
    vi.stubEnv(name, value);
  }
  site = await startFixtureSite();
  site.answer = { kind: "document", document: documentOffering(true) };
  savesLive();
  startedIn = process.cwd();
  process.chdir(project);
});
afterEach(async () => {
  Object.defineProperty(process.stdin, "isTTY", {
    value: stdinWasTerminal,
    configurable: true,
  });
  process.chdir(startedIn);
  await site.close();
  vi.unstubAllEnvs();
  rmSync(project, { recursive: true, force: true });
  rmSync(home, { recursive: true, force: true });
});

describe("a command with no site named", () => {
  it("works on the local project, and the site hears nothing", async () => {
    await signIn();
    const run = await nextly("posts", "list", "--json");
    expect(documentOf(run.stdout).target).toEqual({ door: "local" });
    expect(run.stderr).not.toContain("● LIVE");
    expect(site.requests).toEqual([]);
  });
});

describe("a command run on a saved site", () => {
  it("runs through its door, with the target line on standard error before the run is sent", async () => {
    await signIn();
    answersCaller("Sara Malik");
    runsPostsList();
    stderrWhenSent = undefined;
    const run = await nextly("posts", "list", "--site", "live", "--json");
    expect(run.code).toBe(0);
    const host = new URL(site.url).host;
    expect(run.stderr.split("\n")).toContain(`● LIVE ${host} · as Sara Malik`);
    // Written before the site received the run, not after its answer.
    expect(stderrAtSending()?.split("\n")).toContain(
      `● LIVE ${host} · as Sara Malik`
    );
    expect(documentOf(run.stdout)).toMatchObject({
      ok: true,
      target: { door: "site", site: { name: "live", role: "live" } },
      actor: { person: "Sara Malik" },
      // This site says neither, as an older Nextly does: neither is made up.
      environment: null,
      held: null,
      result: { items: [{ id: "p1" }] },
    });
    expect(sent()).toEqual([
      "GET /admin/api/command/discovery",
      "GET /admin/api/command/caller",
      "POST /admin/api/command",
    ]);
    // Each call names the protocol version; the token goes only to the door, as a bearer.
    for (const request of site.requests) {
      expect(request.headers["nextly-protocol-version"]).toBe("1");
    }
    expect(site.requests[1]?.headers.authorization).toBe(`Bearer ${TOKEN}`);
    expect(site.requests[2]?.body).toEqual({
      operation: "posts.list",
      input: {},
    });
    expect(run.stdout + run.stderr).not.toContain(TOKEN);

    // As text too, the line goes to standard error, and standard output holds the result alone.
    const text = await nextly("posts", "list", "--site", "live");
    expect(text.code).toBe(0);
    expect(text.stderr.split("\n")).toContain(`● LIVE ${host} · as Sara Malik`);
    expect(text.stdout).not.toContain("● LIVE");
  });

  it("hands on a list's page from the site, so the next one can be asked for", async () => {
    await signIn();
    answersCaller("Sara Malik");
    const page = { limit: 1, next: "cursor-2", total: null, truncated: false };
    site.routes.set("POST /command", () => ({
      status: 200,
      body: {
        message: "Ran `nextly posts list`.",
        operation: "posts.list",
        status: "done",
        exitCode: 0,
        result: { items: [{ id: "p1" }] },
        page,
      },
    }));
    const run = await nextly("posts", "list", "--site", "live", "--json");
    expect(run.code).toBe(0);
    expect(documentOf(run.stdout)).toMatchObject({ ok: true, page });
  });

  it("is named by NEXTLY_SITE set in the process environment", async () => {
    await signIn();
    answersCaller("Sara Malik");
    runsPostsList();
    vi.stubEnv("NEXTLY_SITE", "live");
    const run = await nextly("posts", "list", "--json");
    expect(run.code).toBe(0);
    expect(documentOf(run.stdout).target).toMatchObject({ door: "site" });
    expect(sent()).toContain("POST /admin/api/command");
  });

  it("names the agent and the person it acts for with an agent pass", async () => {
    await signIn();
    answersCaller("Sara Malik", "an agent");
    runsPostsList();
    const run = await nextly("posts", "list", "--site", "live");
    expect(run.code).toBe(0);
    expect(run.stderr.split("\n")).toContain(
      `● LIVE ${new URL(site.url).host} · an agent, for Sara Malik`
    );
  });

  it("prints what the site sent with every control character made a space", async () => {
    await signIn();
    answersCaller("Sara\u001b]52;c;aGk=\u0007 Malik");
    runsPostsList();
    const run = await nextly("posts", "list", "--site", "live");
    expect(run.code).toBe(0);
    expect(run.stderr).toContain("as Sara ]52;c;aGk=  Malik");
    expect(run.stderr).not.toMatch(/\u001b|\u0007/);
  });

  it("stops before anything is sent where it is not signed in, naming nextly login <name>", async () => {
    answersCaller("Sara Malik");
    runsPostsList();
    const run = await nextly("posts", "list", "--site", "live");
    expect(run.code).toBe(2);
    expect(run.stderr).toContain("SITE_NOT_SIGNED_IN");
    expect(run.stderr).toContain("nextly login live");
    expect(run.stderr).not.toContain("● LIVE");
    expect(sent()).toEqual(["GET /admin/api/command/discovery"]);
  });

  it("says a sign-in the site no longer renews has ended, sending nothing", async () => {
    await signIn(true);
    site.routes.set("POST /cli-sign-in/renew", () => ({
      status: 401,
      body: {
        error: { code: "AUTH_REQUIRED", message: "Authentication required." },
      },
    }));
    const run = await nextly("posts", "list", "--site", "live");
    expect(run.code).toBe(2);
    expect(run.stderr).toContain("has ended");
    expect(sent()).not.toContain("POST /admin/api/command");
  });

  it("says AI access is off, and never reaches the database DATABASE_URL names", async () => {
    await signIn();
    site.answer = { kind: "status", status: 404 };
    vi.stubEnv(
      "DATABASE_URL",
      "postgres://app:secret@db.example.com:5432/shop"
    );
    const run = await nextly("posts", "list", "--site", "live");
    expect(run.code).toBe(2);
    expect(run.stderr).toContain(
      `AI access is off on ${new URL(site.url).host}: an owner turns it on in Settings › AI › Access.`
    );
    // No database was named, as the first line of a run that reaches one does.
    expect(run.stderr).not.toContain("db.example.com");
    expect(run.stderr).not.toContain("LIVE database");
    expect(sent()).toEqual(["GET /admin/api/command/discovery"]);
  });

  it("refuses an operation the site's door does not offer, before anything else is sent", async () => {
    await signIn();
    site.answer = { kind: "document", document: documentOffering(false) };
    const run = await nextly("posts", "list", "--site", "live");
    expect(run.code).toBe(2);
    expect(run.stderr).toMatch(
      new RegExp(
        `\`nextly posts list\` needs Nextly \\S+ or later on ${new URL(site.url).host.replace(".", "\\.")}`
      )
    );
    expect(sent()).toEqual(["GET /admin/api/command/discovery"]);
  });

  it("refuses --production-database with a saved site, exit 2, sending nothing", async () => {
    // The flag is leave for a production-stamped database this machine reaches: a site's own
    // rules decide through its door, so the flag is refused rather than silently ignored.
    const given = await runProgram(
      [
        "posts",
        "purge",
        "--id",
        "128",
        "--site",
        "live",
        "--production-database",
      ],
      [...OPERATIONS, POSTS_PURGE]
    );
    expect(given.code).toBe(2);
    expect(given.stderr).toContain("INPUT_REFUSED");
    expect(given.stderr).toContain(
      "--production-database and sent to the saved site"
    );
    expect(site.requests).toEqual([]);
    // The control: the same run without the flag goes to the site.
    await runProgram(
      ["posts", "purge", "--id", "128", "--site", "live"],
      [...OPERATIONS, POSTS_PURGE]
    );
    expect(site.requests.length).toBeGreaterThan(0);
  });

  it("refuses a name the project does not save, sending nothing", async () => {
    const run = await nextly("posts", "list", "--site", "staging");
    expect(run.code).toBe(2);
    expect(run.stderr).toContain("SITE_NOT_SAVED");
    expect(site.requests).toEqual([]);
  });

  it("reads the door's refusal as the command line's own code", async () => {
    await signIn();
    answersCaller("Sara Malik", "an agent");
    site.routes.set("POST /command", () => ({
      status: 403,
      body: {
        error: {
          code: "AI_ACCESS_LEVEL_EXCEEDED",
          message:
            "This site's AI access is Read only, which lets agents run reads, and this run of `nextly posts list` is a change.",
        },
      },
    }));
    const run = await nextly("posts", "list", "--site", "live");
    expect(run.code).toBe(2);
    expect(run.stderr).toContain("AI_ACCESS_LEVEL_EXCEEDED");
    expect(run.stderr).toContain("This site's AI access is Read only");
  });

  it.each([
    ["AGENT_CHANGE_LIMIT_REACHED", 429],
    ["AGENT_CHANGES_NOT_COUNTED", 503],
  ] as const)("reads %s as a refusal, with exit 2", async (code, status) => {
    await signIn();
    answersCaller("Sara Malik", "an agent");
    const what = "Nothing was changed. Try again in 3 minutes.";
    site.routes.set("POST /command", () => ({
      status,
      body: { error: { code, message: what } },
    }));
    const run = await nextly("posts", "list", "--site", "live");
    expect(run.code).toBe(2);
    expect(run.stderr).toContain(code);
    expect(run.stderr).toContain(what);
    // `nextly ai` reads a site's refusals from a list of its own.
    const refusal = new CliError(code, {
      what,
      why: "Counted.",
      next: "Wait.",
    });
    expect(aiRefusalExitStatus(refusal)).toBe(2);
  });

  it("reads the approval policy's refusal as the command line's own code, with exit 2", async () => {
    await signIn();
    answersCaller("Sara Malik");
    site.routes.set("POST /command", () => ({
      status: 409,
      body: {
        error: {
          code: "SAFETY_COPY_NOT_AVAILABLE",
          message:
            "This run changes more than 25 items at once or removes data for good, which needs a safety copy first, and this version of Nextly can't take one yet, so nothing was changed.",
        },
      },
    }));
    const run = await nextly("posts", "list", "--site", "live");
    expect(run.code).toBe(2);
    expect(run.stderr).toContain("SAFETY_COPY_NOT_AVAILABLE");
    expect(run.stderr).toContain("needs a safety copy first");
  });

  it("hands back a long operation's run started on the site, with how to follow it there", async () => {
    await signIn();
    answersCaller("Sara Malik");
    site.answer = {
      kind: "document",
      document: {
        ...fixtureDocument(site.url),
        operations: [
          {
            id: "posts.export",
            version: 1,
            command: ["posts", "export"],
            level: "read",
            long: true,
          },
        ],
      },
    };
    // The job as the site's door makes it, under a run ID as the site's run record makes one.
    const job = {
      ...(await jobOf(queuedStubRun(), undefined, "site")),
      id: RUN_ID,
    };
    site.routes.set("POST /command", () => ({
      status: 202,
      body: {
        message: "`nextly posts export` runs in the background.",
        operation: "posts.export",
        status: "started",
        exitCode: 0,
        job,
      },
    }));

    const json = await nextly("posts", "export", "--site", "live", "--json");
    expect(json.code).toBe(0);
    expect(documentOf(json.stdout)).toMatchObject({
      ok: true,
      job: { id: RUN_ID, state: "queued" },
    });

    const text = await nextly("posts", "export", "--site", "live");
    expect(text.code).toBe(0);
    expect(text.stdout).toContain(`Runs in the background as ${RUN_ID}.`);
    expect(text.stdout).toContain(`nextly jobs get ${RUN_ID} --site live`);

    // A run ID no run record makes, carrying a terminal escape: the answer is refused unread,
    // and nothing of the ID reaches the terminal.
    site.routes.set("POST /command", () => ({
      status: 202,
      body: {
        message: "`nextly posts export` runs in the background.",
        operation: "posts.export",
        status: "started",
        exitCode: 0,
        job: { ...job, id: "run-1\u001b]0;owned\u0007\u001b[2J" },
      },
    }));
    const hostile = await nextly("posts", "export", "--site", "live");
    expect(hostile.code).toBe(1);
    expect(hostile.stderr).toContain("not one this command line can read");
    expect(hostile.stdout + hostile.stderr).not.toContain("\u001b");
    expect(hostile.stdout + hostile.stderr).not.toContain("owned");
  });

  it("refuses, under NEXTLY_SITE, a command its door does not run, sending nothing", async () => {
    vi.stubEnv("NEXTLY_SITE", "live");
    const run = await nextly("posts", "tidy");
    expect(run.code).toBe(2);
    expect(run.stderr).toContain("OPERATION_DOOR_REFUSED");
    expect(site.requests).toEqual([]);
  });
});

describe("the environment a saved site says it is in", () => {
  it("names it on the target line and in the document", async () => {
    await signIn();
    answersCaller("Sara Malik", null, {
      environment: "staging",
      held: false,
      schemaVersion: "20261201_120000_add_menus",
    });
    runsPostsList();
    stderrWhenSent = undefined;
    const run = await nextly("posts", "list", "--site", "live", "--json");
    expect(run.code).toBe(0);
    const line = `● STAGING ${new URL(site.url).host} · as Sara Malik`;
    expect(run.stderr.split("\n")).toContain(line);
    expect(stderrAtSending()?.split("\n")).toContain(line);
    expect(run.stderr).not.toContain("HELD");
    expect(documentOf(run.stdout)).toMatchObject({
      ok: true,
      environment: "staging",
      held: false,
    });
  });

  it("shows HELD after the environment, on the line and in the document, while the site is held", async () => {
    await signIn();
    answersCaller("Sara Malik", "an agent", {
      environment: "production",
      held: true,
      schemaVersion: null,
    });
    runsPostsList();
    const json = await nextly("posts", "list", "--site", "live", "--json");
    expect(json.code).toBe(0);
    const line = `● PRODUCTION HELD ${new URL(site.url).host} · an agent, for Sara Malik`;
    expect(json.stderr.split("\n")).toContain(line);
    expect(documentOf(json.stdout)).toMatchObject({
      environment: "production",
      held: true,
    });
    // As text, the same words: the run is not a terminal, so there is no colour to carry them.
    const text = await nextly("posts", "list", "--site", "live");
    expect(text.code).toBe(0);
    expect(text.stderr.split("\n")).toContain(line);
    expect(text.stderr).not.toMatch(/\u001b/);
  });

  it("takes an environment this command line does not know as not said, and still runs", async () => {
    await signIn();
    answersCaller("Sara Malik", null, { environment: "preview", held: false });
    runsPostsList();
    const run = await nextly("posts", "list", "--site", "live", "--json");
    expect(run.code).toBe(0);
    expect(run.stderr.split("\n")).toContain(
      `● LIVE ${new URL(site.url).host} · as Sara Malik`
    );
    expect(documentOf(run.stdout)).toMatchObject({
      environment: null,
      held: false,
    });
  });

  it("is the site's own where the project saved another, with both printed and how to update the saved entry", async () => {
    savesLive({ env: "staging" });
    await signIn();
    answersCaller("Sara Malik", null, {
      environment: "production",
      held: false,
    });
    runsPostsList();
    const run = await nextly("posts", "list", "--site", "live", "--json");
    expect(run.code).toBe(0);
    const lines = run.stderr.split("\n");
    expect(lines).toContain(
      `● PRODUCTION ${new URL(site.url).host} · as Sara Malik`
    );
    expect(lines).toContain(
      `  The site says it is production; nextly.sites.json saves "live" as staging. The site's own environment is the one used.`
    );
    expect(lines).toContain(
      `  To save what the site says: nextly sites remove live && nextly sites add live ${site.url} --env production`
    );
    expect(documentOf(run.stdout)).toMatchObject({ environment: "production" });
  });

  it("never stands the saved environment in for the site's own", async () => {
    savesLive({ env: "staging" });
    await signIn();
    answersCaller("Sara Malik");
    runsPostsList();
    const run = await nextly("posts", "list", "--site", "live", "--json");
    expect(run.code).toBe(0);
    expect(run.stderr).not.toContain("STAGING");
    expect(run.stderr).not.toContain("The site says");
    expect(documentOf(run.stdout)).toMatchObject({ environment: null });
  });

  it("says nothing more where the site agrees with what the project saved", async () => {
    savesLive({ env: "staging" });
    await signIn();
    answersCaller("Sara Malik", null, { environment: "staging", held: false });
    runsPostsList();
    const run = await nextly("posts", "list", "--site", "live");
    expect(run.code).toBe(0);
    expect(run.stderr).toContain("● STAGING");
    expect(run.stderr).not.toContain("The site says");
  });
});

describe("a run on a saved site by an agent", () => {
  /** The pass the site makes, and how many it has made. */
  const PASS = "ncc_pass.agent-pass-token-5f1c";
  let passesMade = 0;

  /** The site makes agent passes from the kept sign-in, each one new. */
  function makesPasses(): void {
    passesMade = 0;
    site.routes.set("POST /cli-sign-in/agent-pass", request => {
      passesMade += 1;
      expect(request.headers.authorization).toBe(`Bearer ${TOKEN}`);
      const asked = (request.body ?? {}) as { agentName?: string };
      return {
        status: 201,
        body: {
          message: "Agent pass issued.",
          item: {
            kind: "agent-pass",
            credentialId: `ncc_pass_${passesMade}`,
            accessToken: `${PASS}-${passesMade}`,
            expiresAt: new Date(Date.now() + 4 * 3_600_000).toISOString(),
            agentName: asked.agentName ?? "an agent",
            machine: "laptop",
          },
        },
      };
    });
  }

  /** The bearer each call to the command door carried. */
  const doorBearers = () =>
    site.requests
      // The discovery document is asked for with no token at all.
      .filter(
        request =>
          request.path.includes("/command") &&
          !request.path.includes("/discovery")
      )
      .map(request => request.headers.authorization);

  beforeEach(async () => {
    await signIn();
    answersCaller("Ana", "Claude Code");
    runsPostsList();
    makesPasses();
  });

  it("asks the site for a pass named for the agent, and sends only the pass to the door", async () => {
    vi.stubEnv("CLAUDECODE", "1");
    const run = await nextly("posts", "list", "--site", "live");
    expect(run.code, run.stderr).toBe(0);
    const asked = site.requests.find(request =>
      request.path.endsWith("/cli-sign-in/agent-pass")
    );
    expect(asked?.body).toMatchObject({ agentName: "Claude Code" });
    expect(doorBearers()).toEqual([`Bearer ${PASS}-1`, `Bearer ${PASS}-1`]);
    expect(`${run.stdout}${run.stderr}`).not.toContain(PASS);
  });

  it("takes a pass with no terminal attached, named as an agent", async () => {
    Object.defineProperty(process.stdin, "isTTY", {
      value: undefined,
      configurable: true,
    });
    const run = await nextly("posts", "list", "--site", "live");
    expect(run.code, run.stderr).toBe(0);
    const asked = site.requests.find(request =>
      request.path.endsWith("/cli-sign-in/agent-pass")
    );
    expect(asked?.body).toMatchObject({ agentName: "an agent" });
    expect(doorBearers().every(bearer => bearer === `Bearer ${PASS}-1`)).toBe(
      true
    );
  });

  it("uses the person's own sign-in at a terminal with no agent, and asks for no pass", async () => {
    const run = await nextly("posts", "list", "--site", "live");
    expect(run.code, run.stderr).toBe(0);
    expect(passesMade).toBe(0);
    expect(doorBearers()).toEqual([`Bearer ${TOKEN}`, `Bearer ${TOKEN}`]);
  });

  it("keeps one pass for the agent's next runs, so they are one session", async () => {
    vi.stubEnv("CLAUDECODE", "1");
    await nextly("posts", "list", "--site", "live");
    const again = await nextly("posts", "list", "--site", "live");
    expect(again.code, again.stderr).toBe(0);
    expect(passesMade).toBe(1);
    expect(doorBearers().at(-1)).toBe(`Bearer ${PASS}-1`);
  });

  it("asks for a new pass once when the kept one is refused, as a revoked pass is", async () => {
    vi.stubEnv("CLAUDECODE", "1");
    await nextly("posts", "list", "--site", "live");
    site.routes.set("GET /command/caller", request =>
      request.headers.authorization === `Bearer ${PASS}-1`
        ? {
            status: 401,
            body: { error: { code: "AUTH_REQUIRED", message: "Sign in." } },
          }
        : {
            status: 200,
            body: {
              person: { id: "u1", name: "Ana" },
              credential: "agent-pass",
              agent: "Claude Code",
            },
          }
    );
    const again = await nextly("posts", "list", "--site", "live");
    expect(again.code, again.stderr).toBe(0);
    expect(passesMade).toBe(2);
    expect(doorBearers().at(-1)).toBe(`Bearer ${PASS}-2`);
  });

  it("says AI access is off where the site refuses the pass for it, and runs nothing", async () => {
    vi.stubEnv("CLAUDECODE", "1");
    site.routes.set("POST /cli-sign-in/agent-pass", () => ({
      status: 403,
      body: {
        error: {
          code: "AGENT_PASS_AI_ACCESS_OFF",
          message:
            "This site's AI access is Off, so no agent pass is issued. Someone who manages AI access can turn it on in Settings › AI › Access.",
        },
      },
    }));
    const run = await nextly("posts", "list", "--site", "live");
    expect(run.code).not.toBe(0);
    expect(run.stderr).toContain("AI access is Off");
    expect(doorBearers()).toEqual([]);
  });
});

describe("a saved site whose address and issuer name different places", () => {
  /** A second site on this machine, standing for one the saved list should not send a sign-in to. */
  let other: FixtureSite;

  beforeEach(async () => {
    other = await startFixtureSite();
    other.answer = {
      kind: "document",
      document: {
        ...documentOffering(true),
        signIn: fixtureDocument(other.url).signIn,
      },
    };
    answersCaller("Sara Malik");
    runsPostsList();
    // `elsewhere` pairs the other site's address with the signed-in site's issuer.
    writeFileSync(
      join(project, "nextly.sites.json"),
      JSON.stringify({
        sites: {
          live: { url: site.url, issuer: site.url },
          elsewhere: { url: other.url, issuer: site.url },
        },
      })
    );
  });
  afterEach(async () => {
    await other.close();
  });

  it("sends the sign-in to neither, naming both addresses", async () => {
    await signIn();
    for (const args of [
      ["posts", "list", "--site", "elsewhere"],
      ["whoami", "--site", "elsewhere"],
    ]) {
      const run = await nextly(...args);
      expect(run.code, args.join(" ")).toBe(2);
      expect(run.stderr).toContain("SITE_SIGN_IN_ELSEWHERE");
      expect(run.stderr).toContain(other.url);
      expect(run.stderr).toContain(`nextly login ${other.url}`);
      expect(run.stdout + run.stderr).not.toContain(TOKEN);
    }
    expect(
      other.requests.filter(
        request => request.headers.authorization !== undefined
      )
    ).toEqual([]);
    expect(sent()).toEqual([]);
  });

  it("sends it to the address it was made at (the control)", async () => {
    await signIn();
    const run = await nextly("posts", "list", "--site", "live");
    expect(run.code).toBe(0);
    expect(
      site.requests.map(request => request.headers.authorization)
    ).toContain(`Bearer ${TOKEN}`);
  });
});

describe("a site's own not-found", () => {
  it("is the site's message, not AI access being off", async () => {
    await signIn();
    answersCaller("Sara Malik");
    site.routes.set("POST /command", () => ({
      status: 404,
      body: { error: { code: "NOT_FOUND", message: "No post has the ID p9." } },
    }));
    const run = await nextly("posts", "list", "--site", "live");
    expect(run.code).toBe(1);
    expect(run.stderr).toContain("No post has the ID p9.");
    expect(run.stderr).not.toContain("AI access is off");
  });
});

describe("nextly whoami --site", () => {
  it("names the site's environment before its host, HELD while it is held", async () => {
    await signIn();
    answersCaller("Sara Malik", null, { environment: "staging", held: true });
    const run = await runProgram(["whoami", "--site", "live"]);
    expect(run.code).toBe(0);
    expect(run.stdout).toBe(
      `STAGING HELD ${new URL(site.url).host} · as Sara Malik\n`
    );
  });

  it("names the person signed in to the saved site", async () => {
    await signIn();
    answersCaller("Sara Malik");
    const run = await runProgram(["whoami", "--site", "live"]);
    expect(run.code).toBe(0);
    expect(run.stdout).toBe(`LIVE ${new URL(site.url).host} · as Sara Malik\n`);
    expect(sent()).toEqual([
      "GET /admin/api/command/discovery",
      "GET /admin/api/command/caller",
    ]);
  });
});

describe("a person's own change on a live site", () => {
  /** A change that offers a dry run, and one that removes media, both through the site's door. */
  const POSTS_PUBLISH = writeOperation({
    input: z.object({ id: z.string(), apiToken: z.string().optional() }),
  });
  const MEDIA_DELETE = writeOperation({
    id: "media.delete",
    command: ["media", "delete"],
    summary: "Delete a media item",
    effects: {
      destroys: true,
      idempotent: true,
      outside: false,
      spendsAi: false,
    },
    permission: { kind: "permission", name: "delete-media" },
    examples: [{ summary: "Delete media item 128", input: { id: "128" } }],
  });
  const QUESTIONED = [...OPERATIONS, POSTS_PUBLISH, MEDIA_DELETE];

  /** `nextly <args>` with the questioned operations as well. */
  const run = (...args: string[]) => runProgram(args, QUESTIONED);

  /** The calls that sent the run itself, not its dry run. */
  const realRuns = () =>
    site.requests.filter(
      request =>
        request.method === "POST" &&
        request.path.endsWith("/command") &&
        (request.body as { dryRun?: boolean } | undefined)?.dryRun !== true
    );
  /** The dry runs the site was sent. */
  const dryRuns = () =>
    site.requests.filter(
      request =>
        request.path.endsWith("/command") &&
        (request.body as { dryRun?: boolean } | undefined)?.dryRun === true
    );

  /** The site answers a dry run with a plan at `change`, and a run as done. */
  function answersRuns(): void {
    site.routes.set("POST /command", request => {
      const body = request.body as { operation: string; dryRun?: boolean };
      return body.dryRun === true
        ? {
            status: 200,
            body: {
              operation: body.operation,
              status: "planned",
              exitCode: 0,
              plan: {
                id: "plan-1",
                fingerprint: "fp-1",
                level: "change",
                steps: [`Would run ${body.operation} on item 128`],
                triggers: [],
              },
            },
          }
        : {
            status: 200,
            body: {
              operation: body.operation,
              status: "done",
              exitCode: 0,
              result: { id: "128" },
            },
          };
    });
  }

  /** Whether standard output was a terminal before the test set it. */
  let stdoutWasTerminal: boolean | undefined;

  beforeEach(async () => {
    terminal.answers = [];
    terminal.asked = [];
    // A terminal that can be asked: standard output one too, and no CI.
    stdoutWasTerminal = process.stdout.isTTY;
    Object.defineProperty(process.stdout, "isTTY", {
      value: true,
      configurable: true,
    });
    vi.stubEnv("CI", "");
    site.answer = {
      kind: "document",
      document: {
        ...fixtureDocument(site.url),
        operations: [POSTS_PUBLISH, MEDIA_DELETE, POSTS_LIST].map(op => ({
          id: op.id,
          version: 1,
          command: [...op.command],
          level: op.level,
          long: false,
        })),
      },
    };
    await signIn();
    answersCaller("Sara Malik");
    answersRuns();
  });
  afterEach(() => {
    Object.defineProperty(process.stdout, "isTTY", {
      value: stdoutWasTerminal,
      configurable: true,
    });
  });

  const host = () => new URL(site.url).host;

  it.each([
    ["Enter", ""],
    ["n", "n"],
    ["the end of input", null],
  ])(
    "shows the site's plan and asks; %s sends nothing to run, exit 2",
    async (_said, answer) => {
      terminal.answers = [answer];
      const declined = await run(
        "posts",
        "publish",
        "--id",
        "128",
        "--site",
        "live"
      );
      expect(declined.code).toBe(2);
      expect(terminal.asked).toEqual([`Run this on ${host()}? [y/N]`]);
      expect(declined.stderr).toContain("Would run posts.publish on item 128");
      expect(declined.stderr).toContain("SITE_RUN_DECLINED");
      // The site was asked for the plan, and never sent the run.
      expect(dryRuns()).toHaveLength(1);
      expect(realRuns()).toEqual([]);
    }
  );

  it("stops on Ctrl-C at the question with 130, sending nothing to run, and no decline in the document", async () => {
    terminal.answers = [INTERRUPTED];
    const stopped = await run(
      "posts",
      "publish",
      "--id",
      "128",
      "--site",
      "live"
    );
    expect(stopped.code).toBe(130);
    expect(stopped.stderr).toContain(
      `Stopped. Nothing was sent to run on ${host()}.`
    );
    expect(stopped.stderr).not.toContain("SITE_RUN_DECLINED");
    expect(dryRuns()).toHaveLength(1);
    expect(realRuns()).toEqual([]);

    terminal.answers = [INTERRUPTED];
    const asJson = await run(
      "posts",
      "publish",
      "--id",
      "128",
      "--site",
      "live",
      "--json"
    );
    expect(asJson.code).toBe(130);
    expect(documentOf(asJson.stdout)).toMatchObject({
      ok: false,
      exitCode: 130,
      declined: false,
      errors: [],
    });
    expect(realRuns()).toEqual([]);
  });

  it("refuses the person's own change with 2 where no terminal can ask it, sending nothing to run", async () => {
    // A terminal attached, but CI set: nobody may be asked, and the run is on the person's sign-in.
    vi.stubEnv("CI", "1");
    const refused = await run(
      "posts",
      "publish",
      "--id",
      "128",
      "--site",
      "live"
    );
    expect(refused.code).toBe(2);
    expect(refused.stderr).toContain("SITE_RUN_CONFIRMATION_REQUIRED");
    expect(terminal.asked).toEqual([]);
    expect(realRuns()).toEqual([]);
    // Every call carried the person's own sign-in: the run would have gone out on it.
    expect(
      site.requests
        .filter(
          request =>
            request.path.includes("/command") &&
            !request.path.includes("/discovery")
        )
        .every(request => request.headers.authorization === `Bearer ${TOKEN}`)
    ).toBe(true);

    const answered = await run(
      "posts",
      "publish",
      "--id",
      "128",
      "--site",
      "live",
      "--yes"
    );
    expect(answered.code, answered.stderr).toBe(0);
    expect(realRuns()).toHaveLength(1);
  });

  it("goes unasked with standard input piped only on an agent pass, never the person's sign-in", async () => {
    Object.defineProperty(process.stdin, "isTTY", {
      value: undefined,
      configurable: true,
    });
    const pass = "ncc_pass.piped-agent-pass-9e2a";
    site.routes.set("POST /cli-sign-in/agent-pass", request => {
      expect(request.headers.authorization).toBe(`Bearer ${TOKEN}`);
      return {
        status: 201,
        body: {
          message: "Agent pass issued.",
          item: {
            kind: "agent-pass",
            credentialId: "ncc_pass_piped",
            accessToken: pass,
            expiresAt: new Date(Date.now() + 3_600_000).toISOString(),
            agentName: "an agent",
            machine: "laptop",
          },
        },
      };
    });
    answersCaller("Sara Malik", "an agent");
    const piped = await run(
      "posts",
      "publish",
      "--id",
      "128",
      "--site",
      "live"
    );
    expect(piped.code, piped.stderr).toBe(0);
    expect(terminal.asked).toEqual([]);
    expect(
      site.requests.some(request =>
        request.path.endsWith("/cli-sign-in/agent-pass")
      )
    ).toBe(true);
    // The run itself, and every other call to the door, carried the pass and never the sign-in.
    expect(realRuns().map(request => request.headers.authorization)).toEqual([
      `Bearer ${pass}`,
    ]);
    expect(
      site.requests
        .filter(
          request =>
            request.path.includes("/command") &&
            !request.path.includes("/discovery")
        )
        .every(request => request.headers.authorization === `Bearer ${pass}`)
    ).toBe(true);
  });

  it("refuses --yes on a run with no site, exit 2, rather than taking it and ignoring it", async () => {
    // `--yes` answers only a live site's question, and never what a run on this machine asks.
    const given = await run("posts", "publish", "--id", "128", "--yes");
    expect(given.code).toBe(2);
    expect(given.stderr).toContain("INPUT_REFUSED");
    expect(given.stderr).toContain("was given --yes with no site to run on");
    expect(site.requests).toEqual([]);
    // The control: the same run without the flag is not refused for it.
    const without = await run("posts", "publish", "--id", "128");
    expect(without.stderr).not.toContain("--yes with no site");
  });

  it("sends the run once the person answers y", async () => {
    terminal.answers = ["y"];
    const ran = await run("posts", "publish", "--id", "128", "--site", "live");
    expect(ran.code, ran.stderr).toBe(0);
    expect(realRuns().map(request => request.body)).toEqual([
      { operation: "posts.publish", input: { id: "128" } },
    ]);
  });

  it("asks nothing for a run that can't write, and nothing for an agent's run", async () => {
    const read = await run("posts", "list", "--site", "live");
    expect(read.code, read.stderr).toBe(0);
    answersCaller("Sara Malik", "an agent");
    const agents = await run(
      "posts",
      "publish",
      "--id",
      "128",
      "--site",
      "live"
    );
    expect(agents.code, agents.stderr).toBe(0);
    expect(terminal.asked).toEqual([]);
    expect(realRuns()).toHaveLength(2);
  });

  it("takes the site's name typed exactly for a run removing media; another name sends nothing", async () => {
    terminal.answers = ["Live"];
    const wrong = await run("media", "delete", "--id", "128", "--site", "live");
    expect(wrong.code).toBe(2);
    expect(terminal.asked).toEqual([
      `This removes content or media on ${host()}. Type the site's name, live, to run it:`,
    ]);
    expect(wrong.stderr).toContain('the name typed is not "live"');
    expect(realRuns()).toEqual([]);

    terminal.answers = ["live"];
    const typed = await run("media", "delete", "--id", "128", "--site", "live");
    expect(typed.code, typed.stderr).toBe(0);
    expect(realRuns().map(request => request.body)).toEqual([
      { operation: "media.delete", input: { id: "128" } },
    ]);
  });

  it("says a failed dry run in one line and still asks, on a summary with secrets hidden", async () => {
    site.routes.set("POST /command", request =>
      (request.body as { dryRun?: boolean }).dryRun === true
        ? {
            status: 500,
            body: {
              error: { code: "INTERNAL_ERROR", message: "Plan failed." },
            },
          }
        : { status: 200, body: { status: "done", exitCode: 0 } }
    );
    terminal.answers = [""];
    const asked = await run(
      "posts",
      "publish",
      "--data",
      '{"id":"128","apiToken":"tok-s3cret-value"}',
      "--site",
      "live"
    );
    expect(asked.code).toBe(2);
    const lines = asked.stderr.split("\n");
    expect(
      lines.filter(line => line.startsWith("Could not get the plan from"))
    ).toHaveLength(1);
    expect(lines).toContain(`Run \`nextly posts publish\` on ${host()} with:`);
    expect(lines).toContain('  id: "128"');
    expect(lines).toContain("  apiToken: [redacted]");
    expect(asked.stdout + asked.stderr).not.toContain("tok-s3cret-value");
    expect(terminal.asked).toEqual([`Run this on ${host()}? [y/N]`]);
    expect(realRuns()).toEqual([]);
  });

  it("takes --yes for the y/N without asking", async () => {
    const ran = await run(
      "posts",
      "publish",
      "--id",
      "128",
      "--site",
      "live",
      "--yes"
    );
    expect(ran.code, ran.stderr).toBe(0);
    expect(terminal.asked).toEqual([]);
    expect(realRuns()).toHaveLength(1);
  });

  it("refuses --yes for the typed name with exit 1, sending nothing to run", async () => {
    const refused = await run(
      "media",
      "delete",
      "--id",
      "128",
      "--site",
      "live",
      "--yes"
    );
    expect(refused.code).toBe(1);
    expect(refused.stderr).toContain("YES_NOT_ACCEPTED");
    expect(refused.stderr).toContain("--yes never gives it");
    expect(terminal.asked).toEqual([]);
    expect(realRuns()).toEqual([]);
  });

  it("refuses an agent's --yes with exit 2, sending nothing to run", async () => {
    answersCaller("Sara Malik", "an agent");
    const refused = await run(
      "posts",
      "publish",
      "--id",
      "128",
      "--site",
      "live",
      "--yes"
    );
    expect(refused.code).toBe(2);
    expect(refused.stderr).toContain(
      "an agent's --yes counts only on the person's own machine"
    );
    expect(realRuns()).toEqual([]);
  });

  it("refuses --yes on a command that can't write, as a flag it does not take", async () => {
    const refused = await run("posts", "list", "--site", "live", "--yes");
    // As every flag a command does not take is refused: the usage error, before anything runs.
    expect(refused.code).toBe(1);
    expect(refused.stderr).toContain("unknown option '--yes'");
    expect(site.requests).toEqual([]);
  });

  it("says under --json whether the run was declined, apart from a run the site refused", async () => {
    terminal.answers = ["n"];
    const declined = await run(
      "posts",
      "publish",
      "--id",
      "128",
      "--site",
      "live",
      "--json"
    );
    expect(declined.code).toBe(2);
    // The question went to standard error, so standard output holds the one document.
    expect(declined.stdout).not.toContain("[y/N]");
    expect(documentOf(declined.stdout)).toMatchObject({
      ok: false,
      exitCode: 2,
      declined: true,
      plan: { id: "plan-1", level: "change" },
      errors: [{ code: "SITE_RUN_DECLINED" }],
    });

    site.routes.set("POST /command", request =>
      (request.body as { dryRun?: boolean }).dryRun === true
        ? {
            status: 200,
            body: {
              status: "planned",
              exitCode: 0,
              plan: {
                id: "plan-2",
                fingerprint: "fp-2",
                level: "change",
                steps: [],
                triggers: [],
              },
            },
          }
        : {
            status: 403,
            body: {
              error: {
                code: "ACTING_PERSON_NOT_PERMITTED",
                message: "Sara Malik may not publish posts.",
              },
            },
          }
    );
    terminal.answers = ["y"];
    const refused = await run(
      "posts",
      "publish",
      "--id",
      "128",
      "--site",
      "live",
      "--json"
    );
    expect(refused.code).toBe(2);
    expect(documentOf(refused.stdout)).toMatchObject({
      ok: false,
      exitCode: 2,
      declined: false,
    });
  });
});
