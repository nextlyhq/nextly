/**
 * A collection's own command run by its words on a saved site (`nextly posts list --site live`),
 * through the entry point's run (`runCli`), in a project of the test's own, against a site on this
 * machine that records what it is sent (`fixture-site`). The project's configuration is the
 * test's; the system keychain is made unreachable, so the sign-in is kept in the test's own folder.
 *
 * - The local configuration only names the command: what the site is sent is the one operation,
 *   `content.list`, with the collection in its input, so the site judges the name and the person.
 *   Its refusal is printed as it answers, whether it has no such collection or the person may not
 *   read it.
 * - Words the command line can't take (no ID, a limit that is no number, an unknown flag, a field
 *   the input doesn't have) are refused with nothing sent, not even for the discovery document.
 * - A misspelt name suggests this project's nearest, and, for a run on a saved site, none of them:
 *   the site may keep a collection of that name from the person asking.
 * - Names that can't be made into commands never stop the program: why is told, and the run goes
 *   on with core's commands alone.
 * - The configuration is asked for once before the command is found, refusing what the command's
 *   own load refuses, and never for a command core has.
 *
 * What separates a correct run from a plausible broken one: a run that names `posts.list` to the
 * site, one that leaves the collection out of the input, a name checked on this machine that the
 * site should judge, and a suggestion made from this project for a run elsewhere.
 */
import { mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { defineConfig } from "../../collections/config/define-config";
import { defineCollection, defineSingle, text } from "../../config";
import { captureRun } from "../../operations/core/__tests__/run-program";
import { openSignInStore } from "../keychain";
import { settingsFolder } from "../local-settings";
import { runCli } from "../run";

import { withoutAgentMarkers } from "./helpers/agent-markers";
import {
  fixtureDocument,
  startFixtureSite,
  type FixtureSite,
} from "./helpers/fixture-site";

const state = vi.hoisted(() => ({
  config: undefined as unknown,
  /** What each load of the configuration was asked for. */
  loads: [] as { builderDefinitions?: string }[],
}));

// The project's configuration is the test's own; a real load reads it from a file.
vi.mock("../utils/config-loader", async importOriginal => ({
  ...(await importOriginal<typeof import("../utils/config-loader")>()),
  loadConfig: async (options: { builderDefinitions?: string }) => {
    state.loads.push(options);
    return {
      config: state.config,
      appConfig: state.config,
      pluginConsent: undefined,
      projectRoot: process.cwd(),
      configPath: join(process.cwd(), "nextly.config.ts"),
      dependencies: [],
    };
  },
}));

// No system keychain here: the sign-in is kept in the file of the test's own settings folder.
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

let project: string;
let home: string;
let startedIn: string;
let site: FixtureSite;
/** Whether standard input was a terminal before the test set it. */
let stdinWasTerminal: boolean | undefined;

/** Makes standard input a terminal or not: with none, a run is an agent's and asks for a pass. */
function setTerminal(value: boolean | undefined): void {
  Object.defineProperty(process.stdin, "isTTY", { value, configurable: true });
}

/** `nextly <args>` as the entry point runs it, in the test's project. */
const nextly = (...args: string[]) =>
  captureRun(() => runCli(["node", "nextly", ...args, "--no-color"]));

/** What the site was sent to run, in order. */
const runsSent = () =>
  site.requests.flatMap(({ method, path, body }) =>
    method === "POST" && path === "/admin/api/command" ? [body] : []
  );

beforeEach(async () => {
  withoutAgentMarkers();
  stdinWasTerminal = process.stdin.isTTY;
  setTerminal(true);
  project = realpathSync(mkdtempSync(join(tmpdir(), "nextly-on-a-site-")));
  home = realpathSync(mkdtempSync(join(tmpdir(), "nextly-on-a-site-home-")));
  for (const [name, value] of Object.entries({
    HOME: home,
    USERPROFILE: home,
    XDG_CONFIG_HOME: join(home, ".config"),
    APPDATA: join(home, "AppData", "Roaming"),
    NEXTLY_TELEMETRY_DISABLED: "1",
    NEXTLY_SITE: undefined,
    NEXTLY_OUTPUT: undefined,
    DATABASE_URL: undefined,
    DB_DIALECT: undefined,
  })) {
    vi.stubEnv(name, value);
  }
  const fields = [text({ name: "title" })];
  state.loads = [];
  state.config = defineConfig({
    collections: [defineCollection({ slug: "posts", fields })],
    singles: [defineSingle({ slug: "footer", fields })],
  });
  site = await startFixtureSite();
  site.answer = {
    kind: "document",
    document: {
      ...fixtureDocument(site.url),
      operations: ["list", "get"].map(verb => ({
        id: `content.${verb}`,
        version: 1,
        command: ["content", verb],
        level: "read",
        long: false,
      })),
    },
  };
  site.routes.set("GET /command/caller", () => ({
    status: 200,
    body: {
      person: { id: "u1", name: "Sara Malik" },
      credential: "cli-sign-in",
      agent: null,
    },
  }));
  writeFileSync(
    join(project, "nextly.sites.json"),
    JSON.stringify({ sites: { live: { url: site.url, issuer: site.url } } })
  );
  // Its content is the mock's: only that there is one is read from here.
  writeFileSync(join(project, "nextly.config.ts"), "export default {};\n");
  startedIn = process.cwd();
  process.chdir(project);
  const { store } = await openSignInStore({
    settingsFolder: settingsFolder(),
    projectFolder: project,
  });
  await store.replace({
    site: site.url,
    issuer: site.url,
    credentialId: "ncc_fixture",
    accessToken: "eyJfixture.access-token-0a1b2c3d.signature",
    accessTokenExpiresAt: new Date(Date.now() + 3_600_000).toISOString(),
    refreshToken: "refresh-fixture-token-7e4b",
    signInEndsAt: new Date(Date.now() + 86_400_000).toISOString(),
  });
});

afterEach(async () => {
  setTerminal(stdinWasTerminal);
  process.chdir(startedIn);
  await site.close();
  vi.unstubAllEnvs();
  rmSync(project, { recursive: true, force: true });
  rmSync(home, { recursive: true, force: true });
});

/** The site answers a run as done, with one entry. */
function answersOneEntry(): void {
  site.routes.set("POST /command", () => ({
    status: 200,
    body: {
      message: "Ran it.",
      operation: "content.list",
      status: "done",
      exitCode: 0,
      result: { items: [{ id: "p1", title: "Autumn" }] },
      page: { limit: 20, next: null, total: 1, truncated: false },
    },
  }));
}

describe("a collection's own command on a saved site", () => {
  it.each([
    [["posts", "list"], "content.list", { collection: "posts" }],
    [["content", "posts", "list"], "content.list", { collection: "posts" }],
    [["posts", "get", "p1"], "content.get", { collection: "posts", id: "p1" }],
    [["footer", "get"], "content.get", { single: "footer" }],
  ] as const)(
    "sends nextly %j as the one operation, with what it is of in the input",
    async (words, operation, input) => {
      answersOneEntry();
      const run = await nextly(...words, "--site", "live", "--json");
      expect(runsSent(), run.stderr + run.stdout).toEqual([
        { operation, input },
      ]);
      expect(run.code, run.stderr).toBe(0);
      expect(JSON.parse(run.stdout)).toMatchObject({
        ok: true,
        operation,
        command: [...words].filter((word: string) => word !== "p1").join(" "),
        target: { door: "site", site: { name: "live" } },
      });
      // Read once, to name the command; a run on a site opens no project of this machine's.
      expect(state.loads).toHaveLength(1);
    }
  );

  it.each([
    [
      "the person may not read, or it doesn't have",
      "ACTING_PERSON_NOT_PERMITTED",
      "Sara Malik needs the permission `read-posts` for `nextly content list`.",
      2,
    ],
    [
      "it doesn't have, for someone who may read any",
      "INPUT_REFUSED",
      "`nextly content list` found no collection or Single named `posts`.",
      1,
    ],
  ])(
    "prints the site's own refusal of a collection %s",
    async (_why, code, message, exit) => {
      site.routes.set("POST /command", () => ({
        status: exit === 2 ? 403 : 400,
        body: { error: { code, message, requestId: "r1" } },
      }));
      const run = await nextly("posts", "list", "--site", "live");
      expect(runsSent(), run.stderr + run.stdout).toHaveLength(1);
      expect(run.code).toBe(exit);
      expect(run.stdout).toBe("");
      expect(run.stderr).toContain(message);
      expect(run.stderr).not.toContain("unknown command");
    }
  );

  it.each([
    [["posts", "get"]],
    [["posts", "list", "--limit", "many"]],
    [["posts", "list", "--no-such-flag"]],
    [["posts", "list", "--data", '{"collection":"authors"}']],
    [["posts", "list", "--data", "{"]],
    [["footer", "get", "an-id"]],
  ])("sends nothing for nextly %j, which it can't take", async words => {
    answersOneEntry();
    const run = await nextly(...words, "--site", "live");
    expect(run.code).toBe(1);
    expect(site.requests).toEqual([]);
  });
});

describe("a misspelt name", () => {
  it("suggests this project's nearest on this machine", async () => {
    const run = await nextly("post", "list");
    expect(run.code).toBe(1);
    expect(run.stderr).toContain(
      "error: unknown command 'post'\n(Did you mean posts?)"
    );
  });

  it.each([
    ["--site live", ["--site", "live"], undefined],
    ["--site=live", ["--site=live"], undefined],
    ["NEXTLY_SITE", [], "live"],
  ] as const)(
    "suggests none of this project's names with %s",
    async (_how, flags, variable) => {
      vi.stubEnv("NEXTLY_SITE", variable);
      for (const words of [
        ["post", "list"],
        ["content", "post", "list"],
      ]) {
        const run = await nextly(...words, ...flags);
        expect(run.code).toBe(1);
        expect(run.stderr).toContain("error: unknown command 'post'");
        expect(run.stderr).not.toContain("posts");
      }
      expect(site.requests).toEqual([]);
    }
  );
});

describe("names that make no program", () => {
  // Two collections of one slug, which a real load refuses: their commands take the same words.
  beforeEach(() => {
    state.config = {
      collections: [{ slug: "posts" }, { slug: "posts" }],
      singles: [],
      plugins: [],
    };
  });

  it.each([[["posts", "list"]], [["content", "posts", "list"]]])(
    "are told, and nextly %j is refused as unknown to core",
    async words => {
      const run = await nextly(...words);
      expect(run.code).toBe(1);
      expect(run.stdout).toBe("");
      expect(run.stderr).toContain("✗");
      expect(run.stderr).toContain("nextly posts list");
      expect(run.stderr).toContain("this run knows only core's");
      expect(run.stderr).toContain("error: unknown command 'posts'");
      expect(run.stderr).not.toMatch(/^\s+at /m);
    }
  );

  it("leave a misspelt command of core's its suggestion", async () => {
    const run = await nextly("telemtry", "status");
    expect(run.code).toBe(1);
    expect(run.stderr).toContain(
      "error: unknown command 'telemtry'\n(Did you mean telemetry?)"
    );
  });
});

describe("the project's configuration", () => {
  it("is loaded as the command itself loads it, so that one is answered with this one", async () => {
    await nextly("posts", "--help");
    expect(state.loads).toEqual([
      expect.objectContaining({ builderDefinitions: "refuse" }),
    ]);
  });

  it.each([
    [["--help"]],
    [["--help", "posts"]],
    [["help"]],
    [["help", "migrate:status"]],
    [["--version"]],
    [["posts", "--version"]],
    [["content", "--help"]],
    [["content", "list", "--help"]],
    [["jobs", "nosuch"]],
  ])("is not asked for by nextly %j", async words => {
    await captureRun(() => runCli(["node", "nextly", ...words]));
    expect(state.loads).toEqual([]);
  });
});
