/**
 * `nextly sites add <name> <url> | list | remove <name>`, run through the real program as the
 * operations the list builds them from, against a site on this machine (`fixture-site`) and in a
 * project folder of the test's own, named with `--cwd`.
 *
 * - `add` reads the site's discovery document, naming the command line's protocol version, and
 *   saves the name, the address and the issuer the document names, and nothing else: a document
 *   carrying more (a token among it) leaves no trace of it in the file.
 * - It saves nothing and says why where the site's AI access is Off (404), the site can't be
 *   reached, answers with something that is not a document, or serves no protocol version this
 *   command line speaks; where the name is taken; and, before calling the site at all, where the
 *   address is not https or the name not a site's name. `--dry-run` calls no site.
 * - `list` lists them by name, as text and as the one JSON document; `remove` removes one, and
 *   refuses a name not saved.
 * - A file the command line can't read is refused, naming it, and left as it is.
 * - `add --env` saves the environment the person expects the site to be in; a second site saved
 *   as production is refused, naming the first, before the site is called. `list` shows each
 *   one's saved environment. A key the command line does not know, in an entry or beside
 *   `sites`, survives every change.
 *
 * What separates a correct `add` from a plausible broken one: saving what the site sent (its
 * sign-in block, say) rather than the three fields; saving before the document is checked; and
 * writing into the folder the run started in rather than the project `--cwd` names.
 */
import {
  existsSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  fixtureDocument,
  startFixtureSite,
  type FixtureSite,
} from "../../../../cli/__tests__/helpers/fixture-site";
import { runProgram } from "../../__tests__/run-program";
import { SITES_OPERATIONS } from "..";

let project: string;
let home: string;
let site: FixtureSite;

beforeEach(async () => {
  project = realpathSync(mkdtempSync(join(tmpdir(), "nextly-sites-")));
  home = realpathSync(mkdtempSync(join(tmpdir(), "nextly-sites-home-")));
  // A change to the list takes a lock in the person's settings folder: the test's own.
  vi.stubEnv("HOME", home);
  vi.stubEnv("XDG_CONFIG_HOME", join(home, ".config"));
  vi.stubEnv("APPDATA", join(home, "AppData", "Roaming"));
  site = await startFixtureSite();
});
afterEach(async () => {
  await site.close();
  vi.unstubAllEnvs();
  rmSync(project, { recursive: true, force: true });
  rmSync(home, { recursive: true, force: true });
});

/** Escape sequences a site could send: one setting the clipboard (OSC 52), one clearing the screen. */
const ESCAPES = "\u001b]52;c;aGk=\u0007\u001b[2J";

/** Whether `text` holds a control character a terminal acts on. */
const holdsControl = (text: string) =>
  /[\u0000-\u0008\u000b-\u001f\u007f-\u009f]/.test(text);

/** `nextly sites <args>` in the test's project. */
function sites(...args: string[]) {
  return runProgram(["sites", ...args, "--cwd", project]);
}

/** The project's saved-sites file, as JSON, or undefined where there is none. */
function savedFile(): unknown {
  const path = join(project, "nextly.sites.json");
  return existsSync(path)
    ? (JSON.parse(readFileSync(path, "utf8")) as unknown)
    : undefined;
}

/** The one JSON document a `--json` run wrote. */
function documentOf(stdout: string): Record<string, unknown> {
  const lines = stdout.split("\n").filter(line => line !== "");
  expect(lines).toHaveLength(1);
  return JSON.parse(lines[0] ?? "") as Record<string, unknown>;
}

describe("nextly sites add", () => {
  it("reads the site's discovery document and saves its name, address and issuer", async () => {
    const run = await sites("add", "live", site.url);
    expect(run.code).toBe(0);
    expect(run.stdout).toBe(
      `Saved "live": ${site.url}, running Nextly 0.0.2-alpha.90.\n` +
        `Sign in to it with \`nextly login ${site.url}\`.\n`
    );
    expect(savedFile()).toEqual({
      sites: { live: { url: site.url, issuer: site.url } },
    });
    // One call, for the document, naming the protocol version the command line speaks.
    expect(site.requests).toEqual([
      expect.objectContaining({
        method: "GET",
        path: "/admin/api/command/discovery",
      }),
    ]);
    expect(site.requests[0]?.headers["nextly-protocol-version"]).toBe("1");
    expect(site.requests[0]?.headers.authorization).toBeUndefined();
  });

  it("saves nothing secret, whatever the site's document carries", async () => {
    const TOKEN = "nxs_fixture_secret_token_d41d8cd9";
    const document = fixtureDocument(site.url);
    site.answer = {
      kind: "document",
      document: {
        ...document,
        signIn: { ...document.signIn, accessToken: TOKEN },
        token: TOKEN,
      },
    };
    expect((await sites("add", "live", site.url)).code).toBe(0);
    const text = readFileSync(join(project, "nextly.sites.json"), "utf8");
    expect(text).not.toContain(TOKEN);
    // Each saved site holds exactly its address and its issuer, under its name.
    const file = savedFile() as { sites: Record<string, object> };
    expect(Object.keys(file)).toEqual(["sites"]);
    for (const saved of Object.values(file.sites)) {
      expect(Object.keys(saved).sort()).toEqual(["issuer", "url"]);
    }
  });

  it("answers as one JSON document under --json", async () => {
    const run = await sites("add", "live", site.url, "--json");
    expect(run.code).toBe(0);
    expect(documentOf(run.stdout)).toMatchObject({
      schema: "nextly.sites.add/1",
      ok: true,
      result: {
        name: "live",
        url: site.url,
        issuer: site.url,
        nextly: "0.0.2-alpha.90",
      },
      errors: [],
    });
  });

  it("saves into the project --cwd names, not the folder the run started in", async () => {
    const startedIn = process.cwd();
    expect((await sites("add", "live", site.url)).code).toBe(0);
    expect(savedFile()).toBeDefined();
    expect(process.cwd()).toBe(startedIn);
    expect(existsSync(join(startedIn, "nextly.sites.json"))).toBe(false);
  });

  it("names what it would do under --dry-run, calling no site and saving nothing", async () => {
    const run = await sites("add", "live", site.url, "--dry-run");
    expect(run.code).toBe(0);
    expect(run.stdout.split("\n")).toEqual(
      expect.arrayContaining([
        "Dry run: nothing was changed.",
        `  - Read the discovery document of ${site.url}`,
        `  - Save "live" (${site.url}) in nextly.sites.json`,
      ])
    );
    expect(site.requests).toEqual([]);
    expect(savedFile()).toBeUndefined();
  });

  it("says AI access is off where the site's door answers 404, saving nothing", async () => {
    site.answer = { kind: "status", status: 404 };
    const run = await sites("add", "live", site.url);
    expect(run.code).toBe(1);
    expect(run.stderr).toContain(
      `AI access is off on ${new URL(site.url).host}: an owner turns it on in Settings › AI › Access.`
    );
    expect(run.stderr).toContain("AI_ACCESS_OFF");
    expect(savedFile()).toBeUndefined();
  });

  it("refuses a site that serves no protocol version this command line speaks, naming which to upgrade", async () => {
    site.answer = {
      kind: "document",
      document: {
        ...fixtureDocument(site.url),
        protocol: { current: 3, served: [3, 2] },
      },
    };
    const run = await sites("add", "live", site.url);
    expect(run.code).toBe(1);
    expect(run.stderr).toContain("PROTOCOL_VERSION_UNSUPPORTED");
    expect(run.stderr).toContain("Upgrade the command line");
    expect(savedFile()).toBeUndefined();
  });

  it("refuses an answer that is not a discovery document, saving nothing", async () => {
    site.answer = { kind: "document", document: { hello: "world" } };
    const run = await sites("add", "live", site.url);
    expect(run.code).toBe(1);
    expect(run.stderr).toContain("SITE_DISCOVERY_UNREADABLE");
    expect(savedFile()).toBeUndefined();
  });

  it("says a site it can't reach can't be reached, saving nothing", async () => {
    const gone = site.url;
    await site.close();
    site = await startFixtureSite();
    const run = await sites("add", "live", gone);
    expect(run.code).toBe(1);
    expect(run.stderr).toContain("SITE_UNREACHABLE");
    expect(savedFile()).toBeUndefined();
  });

  it("refuses a name already saved, leaving the file as it was", async () => {
    expect((await sites("add", "live", site.url)).code).toBe(0);
    const before = savedFile();
    const run = await sites("add", "live", "https://example.com");
    expect(run.code).toBe(1);
    expect(run.stderr).toContain("SITE_NAME_TAKEN");
    expect(savedFile()).toEqual(before);
  });

  it("refuses an address that is not https, and a name that is not a site's, before calling anything", async () => {
    for (const [args, says] of [
      [["live", "http://example.com"], "Give the site's https address"],
      [["Live Site", site.url], "A site's name is lowercase letters"],
    ] as const) {
      const run = await sites("add", ...args);
      expect(run.code, args.join(" ")).toBe(1);
      expect(run.stderr, args.join(" ")).toContain(says);
    }
    expect(site.requests).toEqual([]);
    expect(savedFile()).toBeUndefined();
  });
});

describe("nextly sites add --env", () => {
  it("saves the environment the person expects the site to be in", async () => {
    const run = await sites("add", "staging", site.url, "--env", "staging");
    expect(run.code).toBe(0);
    expect(run.stdout.split("\n")[0]).toBe(
      `Saved "staging": ${site.url}, running Nextly 0.0.2-alpha.90, expected to be staging.`
    );
    expect(savedFile()).toEqual({
      sites: { staging: { url: site.url, issuer: site.url, env: "staging" } },
    });
    const json = await sites(
      "add",
      "live",
      site.url,
      "--env",
      "production",
      "--json"
    );
    expect(documentOf(json.stdout).result).toMatchObject({
      name: "live",
      env: "production",
    });
  });

  it("refuses a second production site, naming the first, before calling the site", async () => {
    expect(
      (await sites("add", "live", site.url, "--env", "production")).code
    ).toBe(0);
    const before = savedFile();
    const calls = site.requests.length;
    const run = await sites("add", "shop", site.url, "--env", "production");
    expect(run.code).toBe(1);
    expect(run.stderr).toContain("SITE_PRODUCTION_TAKEN");
    expect(run.stderr).toContain(
      `This project already saves "live" (${site.url}) as its production site. "shop" was not saved.`
    );
    expect(savedFile()).toEqual(before);
    expect(site.requests.length).toBe(calls);
    // Refused in the plan as well: a dry run names the same refusal.
    const dry = await sites(
      "add",
      "shop",
      site.url,
      "--env",
      "production",
      "--dry-run"
    );
    expect(dry.code).toBe(1);
    expect(dry.stderr).toContain("SITE_PRODUCTION_TAKEN");
  });

  it("saves a second site of any other environment, and one with none (the control)", async () => {
    expect(
      (await sites("add", "live", site.url, "--env", "production")).code
    ).toBe(0);
    expect(
      (await sites("add", "staging", site.url, "--env", "staging")).code
    ).toBe(0);
    expect((await sites("add", "qa", site.url, "--env", "staging")).code).toBe(
      0
    );
    expect((await sites("add", "other", site.url)).code).toBe(0);
    expect(
      Object.keys((savedFile() as { sites: object }).sites).sort()
    ).toEqual(["live", "other", "qa", "staging"]);
  });

  it("refuses an environment that is not one of the three, before calling anything", async () => {
    const run = await sites("add", "preview", site.url, "--env", "preview");
    expect(run.code).toBe(1);
    expect(site.requests).toEqual([]);
    expect(savedFile()).toBeUndefined();
  });

  it("lists each saved site's saved environment, as text and in the document", async () => {
    expect(
      (await sites("add", "live", site.url, "--env", "production")).code
    ).toBe(0);
    expect((await sites("add", "other", site.url)).code).toBe(0);
    const text = await sites("list");
    expect(text.stdout).toBe(
      `live   ${site.url}  saved as production\nother  ${site.url}\n`
    );
    const json = await sites("list", "--json");
    expect(documentOf(json.stdout).result).toEqual({
      items: [
        { name: "live", url: site.url, issuer: site.url, env: "production" },
        { name: "other", url: site.url, issuer: site.url, env: null },
      ],
    });
  });

  it("keeps every key it does not know, in an entry and beside the sites, through an add and a remove", async () => {
    writeFileSync(
      join(project, "nextly.sites.json"),
      JSON.stringify({
        version: 2,
        sites: {
          live: {
            url: site.url,
            issuer: site.url,
            env: "preview",
            region: "eu",
          },
          old: { url: site.url, issuer: site.url },
        },
      })
    );
    expect(
      (await sites("add", "staging", site.url, "--env", "staging")).code
    ).toBe(0);
    expect((await sites("remove", "old")).code).toBe(0);
    expect(savedFile()).toEqual({
      version: 2,
      sites: {
        // An environment this command line does not know is kept as written, and read as none.
        live: { url: site.url, issuer: site.url, env: "preview", region: "eu" },
        staging: { url: site.url, issuer: site.url, env: "staging" },
      },
    });
    const json = await sites("list", "--json");
    expect(documentOf(json.stdout).result).toMatchObject({
      items: [
        { name: "live", env: null },
        { name: "staging", env: "staging" },
      ],
    });
  });
});

describe("a site's own text in the terminal", () => {
  it("refuses a document whose version is not a version, printing none of its escape sequences", async () => {
    const document = fixtureDocument(site.url);
    site.answer = {
      kind: "document",
      document: { ...document, nextly: { version: `0.0.2${ESCAPES}` } },
    };
    const run = await sites("add", "live", site.url);
    expect(run.code).toBe(1);
    expect(run.stderr).toContain("SITE_DISCOVERY_UNREADABLE");
    expect(holdsControl(run.stdout + run.stderr)).toBe(false);
    expect(savedFile()).toBeUndefined();
  });

  it("prints what a site sent with every control character made a space", () => {
    const added = SITES_OPERATIONS.find(op => op.id === "sites.add");
    const lines =
      added?.text?.(
        {
          name: "live",
          url: "https://example.com",
          issuer: "https://example.com",
          nextly: `0.0.2${ESCAPES}`,
          env: null,
        },
        { color: false, again: [] }
      ) ?? [];
    expect(lines[0]).toBe(
      'Saved "live": https://example.com, running Nextly 0.0.2 ]52;c;aGk=  [2J.'
    );
    expect(lines.some(holdsControl)).toBe(false);
  });
});

describe("nextly sites list and remove", () => {
  /** Saves `live` and `staging`, both at the fixture site. */
  async function saveTwo(): Promise<void> {
    expect((await sites("add", "staging", site.url)).code).toBe(0);
    expect((await sites("add", "live", site.url)).code).toBe(0);
  }

  it("lists the saved sites by name, as text and as one document", async () => {
    await saveTwo();
    const text = await sites("list");
    expect(text.code).toBe(0);
    expect(text.stdout).toBe(`live     ${site.url}\nstaging  ${site.url}\n`);
    const json = await sites("list", "--json");
    expect(documentOf(json.stdout).result).toEqual({
      items: [
        { name: "live", url: site.url, issuer: site.url, env: null },
        { name: "staging", url: site.url, issuer: site.url, env: null },
      ],
    });
    const page = await sites(
      "list",
      "--after",
      "live",
      "--limit",
      "1",
      "--fields",
      "name",
      "--json"
    );
    expect(documentOf(page.stdout).result).toEqual({
      items: [{ name: "staging" }],
    });
  });

  it("says no site is saved where none is", async () => {
    const run = await sites("list");
    expect(run.code).toBe(0);
    expect(run.stdout).toBe(
      "No site is saved in nextly.sites.json. Save one with `nextly sites add <name> <url>`.\n"
    );
  });

  it("removes a saved site, keeping the others, and calls no site", async () => {
    await saveTwo();
    const calls = site.requests.length;
    const run = await sites("remove", "staging");
    expect(run.code).toBe(0);
    expect(run.stdout).toBe(
      `Removed "staging" (${site.url}) from nextly.sites.json.\n` +
        `A sign-in to it stays on this machine; \`nextly logout ${site.url}\` signs out.\n`
    );
    expect(savedFile()).toEqual({
      sites: { live: { url: site.url, issuer: site.url } },
    });
    expect(site.requests.length).toBe(calls);
  });

  it("refuses to remove a name not saved, naming the ones that are", async () => {
    await saveTwo();
    const run = await sites("remove", "prod");
    expect(run.code).toBe(1);
    expect(run.stderr).toContain("SITE_NOT_SAVED");
    expect(run.stderr).toContain("live, staging");
  });

  it("refuses a saved-sites file it can't read, naming it, and leaves it as it is", async () => {
    const path = join(project, "nextly.sites.json");
    const damaged = '{ "sites": { "live": { "url": "ftp://example.com" } } }';
    writeFileSync(path, damaged);
    for (const args of [
      ["list"],
      ["add", "staging", site.url],
      ["remove", "live"],
    ]) {
      const run = await sites(...args);
      expect(run.code, args.join(" ")).toBe(1);
      expect(run.stderr).toContain("SITES_FILE_DAMAGED");
    }
    expect(readFileSync(path, "utf8")).toBe(damaged);
  });
});
