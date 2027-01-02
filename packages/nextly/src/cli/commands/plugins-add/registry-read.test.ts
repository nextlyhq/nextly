/**
 * Reading a plugin from the package registry before anything is installed:
 * which address is asked, how each answer is read, and which version would be
 * installed. The registry is a stand-in fetch, or a server on this machine;
 * nothing reaches the network.
 */
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createServer, type RequestListener, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import { FIXTURE_REGISTRY } from "../__tests__/fixtures/plugins/registry";

import {
  NPM_REGISTRY,
  newestInRange,
  pluginRegistry,
  publisherOf,
  registryPackageOf,
  sourceAsked,
  versionToInstall,
  type RegistryFetch,
} from "./registry-read";

/** A fetch that answers `status` with `body`, recording each address asked and its headers. */
function answering(status: number, body: unknown = {}) {
  const asked: string[] = [];
  const headers: Record<string, string>[] = [];
  const fetch: RegistryFetch = async (url, init) => {
    asked.push(url);
    headers.push(init.headers);
    return {
      ok: status >= 200 && status < 300,
      status,
      json: async () => body,
    };
  };
  return { asked, headers, fetch };
}

/** Folders with no .npmrc, so a test reads none of this machine's. */
const NO_NPMRC = {
  cwd: join(tmpdir(), "nextly-no-npmrc"),
  home: join(tmpdir(), "nextly-no-npmrc"),
};

const folders: string[] = [];
const servers: Server[] = [];
afterEach(() => {
  for (const server of servers.splice(0)) server.close();
  for (const dir of folders.splice(0))
    rmSync(dir, { recursive: true, force: true });
});

/** A folder holding `.npmrc` with `text`. */
function withNpmrc(text: string): string {
  const dir = mkdtempSync(join(tmpdir(), "nextly-npmrc-"));
  folders.push(dir);
  writeFileSync(join(dir, ".npmrc"), text);
  return dir;
}

describe("pluginRegistry", () => {
  it("asks npm's registry for a scoped package by its escaped name, unless the environment names another", async () => {
    const npm = answering(200, FIXTURE_REGISTRY["@acme/p"]);
    await pluginRegistry({ env: {}, ...NO_NPMRC, fetch: npm.fetch }).read(
      "@acme/p"
    );
    expect(npm.asked).toEqual([`${NPM_REGISTRY}@acme%2fp`]);

    const own = answering(200, FIXTURE_REGISTRY["@acme/p"]);
    await pluginRegistry({
      env: { npm_config_registry: "http://127.0.0.1:4873" },
      ...NO_NPMRC,
      fetch: own.fetch,
    }).read("@acme/p");
    expect(own.asked).toEqual(["http://127.0.0.1:4873/@acme%2fp"]);
  });

  it("follows the project's .npmrc: a scope's own registry with its token, and the default for the rest", async () => {
    const project = withNpmrc(
      [
        "@acme:registry=https://npm.acme.example/",
        "//npm.acme.example/:_authToken=${ACME_TOKEN}",
        "# a comment",
      ].join("\n")
    );
    const home = withNpmrc("registry=https://mirror.example/\n");
    const npm = answering(200, FIXTURE_REGISTRY["@acme/p"]);
    const registry = pluginRegistry({
      env: { ACME_TOKEN: "s3cret" },
      cwd: project,
      home,
      fetch: npm.fetch,
    });
    await registry.read("@acme/p");
    await registry.read("nextly-plugin-seo");
    expect(npm.asked).toEqual([
      "https://npm.acme.example/@acme%2fp",
      "https://mirror.example/nextly-plugin-seo",
    ]);
    // The token goes to its own registry, and to no other.
    // Compared, never printed: a failure shows true or false, not the value.
    expect(npm.headers[0]?.authorization === "Bearer s3cret").toBe(true);
    expect(npm.headers[1]?.authorization === undefined).toBe(true);
    expect(registry.addressOf("@acme/p")).toBe("https://npm.acme.example/");
  });

  it.each(["NPM_CONFIG_USERCONFIG", "npm_config_userconfig"])(
    "reads the person's settings from the file %s names, in place of ~/.npmrc",
    async name => {
      const elsewhere = withNpmrc("registry=https://user-config.example/\n");
      const home = withNpmrc("registry=https://home.example/\n");
      const registry = pluginRegistry({
        env: { [name]: join(elsewhere, ".npmrc") },
        cwd: join(tmpdir(), "nextly-no-npmrc"),
        home,
        fetch: answering(404).fetch,
      });
      expect(registry.addressOf("x")).toBe("https://user-config.example/");
    }
  );

  describe("a registry's Basic credentials", () => {
    /** Base64 of `text`, as npm stores credentials. */
    const base64 = (text: string) => Buffer.from(text).toString("base64");
    // Made up for the test: nothing real is ever written here or printed.
    const PAIR = base64("fixture-user:fixture-pass");

    /** The authorization header each request carried, for `.npmrc` lines `rc`. */
    async function sent(rc: string[]): Promise<(string | undefined)[]> {
      const project = withNpmrc(rc.join("\n"));
      const npm = answering(404);
      const registry = pluginRegistry({
        env: {},
        cwd: project,
        home: join(tmpdir(), "nextly-no-npmrc"),
        fetch: npm.fetch,
      });
      await registry.read("@acme/p");
      await registry.read("nextly-plugin-seo");
      return npm.headers.map(each => each.authorization);
    }

    it("sends _auth as Basic to its own registry, and to no other", async () => {
      const headers = await sent([
        "@acme:registry=https://npm.acme.example/",
        `//npm.acme.example/:_auth=${PAIR}`,
      ]);
      // Compared, never printed: a failure shows true or false, not the value.
      expect(headers[0] === `Basic ${PAIR}`).toBe(true);
      expect(headers[1] === undefined).toBe(true);
    });

    it("sends username and _password as Basic, the password read from base64", async () => {
      const headers = await sent([
        "@acme:registry=https://npm.acme.example/",
        "//npm.acme.example/:username=fixture-user",
        `//npm.acme.example/:_password=${base64("fixture-pass")}`,
      ]);
      expect(headers[0] === `Basic ${PAIR}`).toBe(true);
      expect(headers[1] === undefined).toBe(true);
    });
  });

  describe("credentials for a registry whose address is plain http", () => {
    /** What a read of `@acme/p` came to, and the header it carried, if it was asked. */
    async function read(address: string, ...rc: string[]) {
      const npm = answering(200, FIXTURE_REGISTRY["@acme/p"]);
      const registry = pluginRegistry({
        env: {},
        cwd: withNpmrc([`@acme:registry=${address}`, ...rc].join("\n")),
        home: join(tmpdir(), "nextly-no-npmrc"),
        fetch: npm.fetch,
      });
      const { kind } = await registry.read("@acme/p");
      // Told without asking, for a package the package manager would fetch.
      expect(registry.inTheClear("@acme/p")).toBe(kind === "not-https");
      return { kind, sent: npm.headers.map(each => each.authorization) };
    }
    // Made up for the test: nothing real is ever written here or printed.
    const TOKEN = "fixture-token";
    const PASSWORD = Buffer.from("fixture-pass").toString("base64");

    it.each([
      ["a token", [`_authToken=${TOKEN}`]],
      ["_auth", [`_auth=${PASSWORD}`]],
      ["a name and password", ["username=sam", `_password=${PASSWORD}`]],
    ])(
      "never leave for another machine: with %s the registry isn't asked",
      async (_what, settings) => {
        expect(
          await read(
            "http://npm.acme.example/",
            ...settings.map(each => `//npm.acme.example/:${each}`)
          )
        ).toEqual({ kind: "not-https", sent: [] });
      }
    );

    it.each([
      "HTTP://NPM.acme.example/",
      "http://localhost.acme.example/",
      "http://127.0.0.1.acme.example/",
      "http://192.168.1.20:4873/",
    ])("know another machine however %s is spelled", async address => {
      const host = address.replace(/^http:/i, "");
      expect(await read(address, `${host}:_authToken=${TOKEN}`)).toEqual({
        kind: "not-https",
        sent: [],
      });
    });

    it.each([
      "http://localhost:4873/",
      "http://127.0.0.1:4873/",
      "http://[::1]:4873/",
      "https://npm.acme.example/",
    ])("are sent to %s", async address => {
      const host = address.replace(/^https?:/, "");
      const { kind, sent } = await read(address, `${host}:_authToken=${TOKEN}`);
      expect(kind).toBe("found");
      // Compared, never printed: a failure shows true or false, not the value.
      expect(sent.map(each => each === `Bearer ${TOKEN}`)).toEqual([true]);
    });

    it("are the registry's however its address spells the port that is its scheme's own", async () => {
      const token = `//npm.acme.example/:_authToken=${TOKEN}`;
      expect(await read("http://npm.acme.example:80/", token)).toEqual({
        kind: "not-https",
        sent: [],
      });
      const { kind, sent } = await read("https://npm.acme.example:443/", token);
      expect(kind).toBe("found");
      expect(sent.map(each => each === `Bearer ${TOKEN}`)).toEqual([true]);
      // Another port is another registry's.
      expect(await read("http://npm.acme.example:4873/", token)).toEqual({
        kind: "found",
        sent: [undefined],
      });
    });

    it("are the host's where its path's own are half given", async () => {
      const settings = [
        `//npm.acme.example/:_authToken=${TOKEN}`,
        "//npm.acme.example/private/:username=sam",
      ];
      expect(
        await read("http://npm.acme.example/private/", ...settings)
      ).toEqual({ kind: "not-https", sent: [] });
      const { sent } = await read(
        "https://npm.acme.example/private/",
        ...settings
      );
      expect(sent.map(each => each === `Bearer ${TOKEN}`)).toEqual([true]);
    });

    it("leave a plain http registry with none, or with another's, to be read", async () => {
      expect(await read("http://npm.acme.example/")).toEqual({
        kind: "found",
        sent: [undefined],
      });
      expect(
        await read(
          "http://npm.acme.example/",
          `//other.acme.example/:_authToken=${TOKEN}`
        )
      ).toEqual({ kind: "found", sent: [undefined] });
    });

    it.each([
      ["http://", "npm.acme.example", "not-https"],
      ["https://", "npm.acme.example", "unreachable"],
      ["http://", "localhost:4873", "unreachable"],
    ])(
      "count in the address itself too: %sname:password@%s is not asked, and shown without them",
      async (scheme, host, kind) => {
        const npm = answering(200, FIXTURE_REGISTRY["@acme/p"]);
        const registry = pluginRegistry({
          env: { npm_config_registry: `${scheme}sam:fixture-word@${host}/` },
          ...NO_NPMRC,
          fetch: npm.fetch,
        });
        const answer = await registry.read("@acme/p");
        expect(answer.kind).toBe(kind);
        expect(npm.asked).toEqual([]);
        expect(JSON.stringify(answer)).not.toContain("fixture-word");
        expect(registry.addressOf("@acme/p")).toBe(`${scheme}${host}/`);
      }
    );

    it("stay with the registry they are for where it redirects to another", async () => {
      // The real fetch, between two servers on this machine.
      const carried: [string, boolean][] = [];
      const serve = async (name: string, answer: RequestListener) => {
        const server = createServer((request, response) => {
          carried.push([name, request.headers.authorization !== undefined]);
          answer(request, response);
        });
        servers.push(server);
        await new Promise<void>(ready => {
          server.listen(0, "127.0.0.1", ready);
        });
        return `127.0.0.1:${(server.address() as AddressInfo).port}`;
      };
      const other = await serve("other", (_request, response) => {
        response.end(JSON.stringify(FIXTURE_REGISTRY["@acme/p"]));
      });
      const own = await serve("own", (request, response) => {
        response.writeHead(302, { location: `http://${other}${request.url}` });
        response.end();
      });
      const registry = pluginRegistry({
        env: {},
        cwd: withNpmrc(
          `registry=http://${own}/\n//${own}/:_authToken=${TOKEN}`
        ),
        home: join(tmpdir(), "nextly-no-npmrc"),
      });
      expect((await registry.read("@acme/p")).kind).toBe("found");
      expect(carried).toEqual([
        ["own", true],
        ["other", false],
      ]);
    });
  });

  it("judges an archive's web address by the credentials the settings hold for it", () => {
    const registry = pluginRegistry({
      env: {},
      cwd: withNpmrc(
        [
          "//npm.acme.example/:_authToken=t",
          "//localhost:4873/:_authToken=t",
          "//cdn.acme.example/h.tgz:_authToken=t",
          "@acme:registry=https://private.acme.example/npm/",
          "//private.acme.example/npm/:_authToken=t",
        ].join("\n")
      ),
      home: join(tmpdir(), "nextly-no-npmrc"),
    });
    expect(
      [
        "http://npm.acme.example/h.tgz",
        "https://npm.acme.example/h.tgz",
        "http://files.acme.example/h.tgz",
        "http://localhost:4873/h.tgz",
        "http://sam:word@files.acme.example/h.tgz",
        "http://cdn.acme.example/h.tgz",
        "http://cdn.acme.example/h.tgz?of=1",
        "http://cdn.acme.example/h.tgz.sig",
        // Outside its registry's path, where npm sends the registry's own.
        "http://private.acme.example/archives/h.tgz",
        "https://private.acme.example/archives/h.tgz",
        "http://private.acme.example:8080/archives/h.tgz",
      ].map(registry.inTheClear)
    ).toEqual([
      ...[true, false, false, false, true, true, true, false],
      ...[true, false, false],
    ]);
    expect(registry.addressOf("http://sam:word@files.acme.example/h.tgz")).toBe(
      "http://files.acme.example/h.tgz"
    );
  });

  it.each(["http", "https"])(
    "sends a credential the settings hold for one package to that package alone, and never over http: %s",
    async scheme => {
      const npm = answering(404);
      const registry = pluginRegistry({
        env: {},
        cwd: withNpmrc(
          [
            `registry=${scheme}://npm.acme.example/`,
            "//npm.acme.example/@acme%2fp:_authToken=fixture-token",
          ].join("\n")
        ),
        home: join(tmpdir(), "nextly-no-npmrc"),
        fetch: npm.fetch,
      });
      const kinds = [
        (await registry.read("@acme/p")).kind,
        (await registry.read("@acme/other")).kind,
      ];
      // Compared, never printed: a failure shows true or false, not the value.
      const sent = npm.headers.map(
        ({ authorization }) => authorization === "Bearer fixture-token"
      );
      expect({
        kinds,
        sent,
        clear: ["@acme/p", "@acme/other"].map(registry.inTheClear),
      }).toEqual(
        scheme === "http"
          ? {
              kinds: ["not-https", "missing"],
              sent: [false],
              clear: [true, false],
            }
          : {
              kinds: ["missing", "missing"],
              sent: [true, false],
              clear: [false, false],
            }
      );
    }
  );

  it("matches a credential's path in its own case: a token for /Private/ is not sent to /private/", async () => {
    const project = withNpmrc(
      [
        "@acme:registry=https://REGISTRY.example/Private/",
        "@other:registry=https://registry.example/private/",
        "//registry.example/Private/:_authToken=fixture-token",
      ].join("\n")
    );
    const npm = answering(404);
    const registry = pluginRegistry({
      env: {},
      cwd: project,
      home: join(tmpdir(), "nextly-no-npmrc"),
      fetch: npm.fetch,
    });
    await registry.read("@acme/p");
    await registry.read("@other/p");
    // Compared, never printed: a failure shows true or false, not the value.
    expect(npm.headers[0]?.authorization === "Bearer fixture-token").toBe(true);
    expect(npm.headers[1]?.authorization === undefined).toBe(true);
  });

  describe("a package inside a workspace", () => {
    /** A repository with a pnpm workspace at its root, `rootRc` its .npmrc, and a package in it. */
    function workspace(rootRc: string, packageRc?: string): string {
      const root = mkdtempSync(join(tmpdir(), "nextly-workspace-"));
      folders.push(root);
      mkdirSync(join(root, ".git"));
      writeFileSync(join(root, "pnpm-lock.yaml"), "lockfileVersion: '9.0'\n");
      writeFileSync(join(root, ".npmrc"), rootRc);
      const site = join(root, "apps", "site");
      mkdirSync(site, { recursive: true });
      writeFileSync(join(site, "package.json"), '{ "name": "site" }\n');
      if (packageRc !== undefined)
        writeFileSync(join(site, ".npmrc"), packageRc);
      return site;
    }

    it("reads the workspace root's .npmrc: its registry and its scoped token", async () => {
      const site = workspace(
        [
          "registry=https://workspace.example/",
          "@acme:registry=https://npm.acme.example/",
          "//npm.acme.example/:_authToken=fixture-token",
        ].join("\n")
      );
      const npm = answering(404);
      const registry = pluginRegistry({
        env: {},
        cwd: site,
        home: join(tmpdir(), "nextly-no-npmrc"),
        fetch: npm.fetch,
      });
      expect(registry.addressOf("x")).toBe("https://workspace.example/");
      await registry.read("@acme/p");
      expect(npm.asked).toEqual(["https://npm.acme.example/@acme%2fp"]);
      // Compared, never printed: a failure shows true or false, not the value.
      expect(npm.headers[0]?.authorization === "Bearer fixture-token").toBe(
        true
      );
    });

    it("puts the package's own .npmrc over the workspace root's", () => {
      const site = workspace(
        "registry=https://workspace.example/\n",
        "registry=https://package.example/\n"
      );
      const registry = pluginRegistry({
        env: {},
        cwd: site,
        home: join(tmpdir(), "nextly-no-npmrc"),
        fetch: answering(404).fetch,
      });
      expect(registry.addressOf("x")).toBe("https://package.example/");
    });
  });

  it("puts the environment over the project's .npmrc, and the project's over the person's", async () => {
    const project = withNpmrc("registry=https://project.example/\n");
    const home = withNpmrc("registry=https://home.example/\n");
    const fetch = answering(404).fetch;
    expect(
      pluginRegistry({ env: {}, cwd: project, home, fetch }).addressOf("x")
    ).toBe("https://project.example/");
    expect(
      pluginRegistry({
        env: { npm_config_registry: "https://env.example" },
        cwd: project,
        home,
        fetch,
      }).addressOf("x")
    ).toBe("https://env.example/");
  });

  it("reads a 404 as no such package, and any other failure as unreachable", async () => {
    const read = (fetch: RegistryFetch) =>
      pluginRegistry({ env: {}, ...NO_NPMRC, fetch }).read("@acme/p");
    expect(await read(answering(404).fetch)).toEqual({ kind: "missing" });
    expect(await read(answering(503).fetch)).toEqual({
      kind: "unreachable",
      reason: "it answered with status 503",
    });
    expect(
      await read(async () => {
        throw new TypeError("fetch failed");
      })
    ).toEqual({ kind: "unreachable", reason: "fetch failed" });
  });

  it("reads downloads from npm's registry only", async () => {
    const npm = answering(200, { downloads: 42 });
    expect(
      await pluginRegistry({
        env: {},
        ...NO_NPMRC,
        fetch: npm.fetch,
      }).weeklyDownloads("nextly-plugin-seo")
    ).toBe(42);
    const own = answering(200, { downloads: 42 });
    expect(
      await pluginRegistry({
        env: { npm_config_registry: "http://127.0.0.1:4873/" },
        ...NO_NPMRC,
        fetch: own.fetch,
      }).weeklyDownloads("nextly-plugin-seo")
    ).toBeUndefined();
    expect(own.asked).toEqual([]);
  });
});

describe("sourceAsked", () => {
  it.each([
    ["^1.0.0", "@acme/helper"],
    [">=1 <3 || 4.x", "@acme/helper"],
    ["1.0.0-beta.1+build.5", "@acme/helper"],
    ["latest", "@acme/helper"],
    ["*", "@acme/helper"],
    ["", "@acme/helper"],
    // An alias is asked for by the package it stands for.
    ["npm:other@^1.0.0", "other"],
    ["npm:@other/helper@^1.0.0", "@other/helper"],
    ["npm:@other/helper", "@other/helper"],
    ["NPM:@other/helper@^1.0.0", "@other/helper"],
    // An archive by the address it is fetched from.
    ["http://npm.acme.example/h.tgz", "http://npm.acme.example/h.tgz"],
    // From no registry.
    ["file:../helper", undefined],
    ["link:../helper", undefined],
    ["../helper", undefined],
    ["~/helper", undefined],
    ["helper-1.0.0.tgz", undefined],
    ["git+http://git.acme.example/helper.git", undefined],
    ["git+ssh://git@github.com/acme/helper.git#v1", undefined],
    ["github:acme/helper", undefined],
    ["acme/helper#semver:^1.0.0", undefined],
    ["workspace:^", undefined],
  ])("reads %j", (spec, asked) => {
    expect(sourceAsked("@acme/helper", spec)).toBe(asked);
  });
});

describe("versionToInstall", () => {
  const two = registryPackageOf(FIXTURE_REGISTRY["@acme/two-versions"]);

  it("takes the latest tag when nothing is asked for", () => {
    expect(versionToInstall(two, undefined, undefined)).toBe("2.0.0");
  });

  it("takes the version, tag or newest in the range asked for", () => {
    expect(versionToInstall(two, "1.0.0", undefined)).toBe("1.0.0");
    expect(versionToInstall(two, "latest", undefined)).toBe("2.0.0");
    expect(versionToInstall(two, "^1", undefined)).toBe("1.0.0");
  });

  it("takes the pinned version when nothing is asked for, and nothing when it is not published", () => {
    expect(versionToInstall(two, undefined, "1.0.0")).toBe("1.0.0");
    expect(versionToInstall(two, undefined, "3.0.0")).toBeUndefined();
    expect(versionToInstall(two, "4.0.0", undefined)).toBeUndefined();
  });
});

describe("a version that is none", () => {
  const name = "@acme/odd";
  const odd = registryPackageOf({
    name,
    "dist-tags": { latest: "2.0.0 x", next: "2.0.0&x", beta: "1.0.0" },
    versions: Object.fromEntries(
      ["1.0.0", "2.0.0 x", "2.0.0&x", "3.0.0\n"].map(version => [
        version,
        { name, version },
      ])
    ),
  });

  it("is never installed, whatever tag names it", () => {
    expect(versionToInstall(odd, "next", undefined)).toBeUndefined();
    // With `latest` on such a one, the newest that is a version is taken.
    expect(versionToInstall(odd, undefined, undefined)).toBe("1.0.0");
    expect(versionToInstall(odd, undefined, "2.0.0&x")).toBeUndefined();
    expect(versionToInstall(odd, "beta", undefined)).toBe("1.0.0");
    expect(versionToInstall(odd, ">=1", undefined)).toBe("1.0.0");
    expect(newestInRange(odd, ">=1")).toBe("1.0.0");
  });
});

describe("prereleases", () => {
  const beta = registryPackageOf({
    name: "@acme/beta",
    "dist-tags": { latest: "1.0.0", beta: "1.1.0-beta.1" },
    versions: {
      "1.0.0": { name: "@acme/beta", version: "1.0.0" },
      "1.1.0-beta.1": { name: "@acme/beta", version: "1.1.0-beta.1" },
    },
  });

  it("are left out of a range that names none, as npm leaves them out", () => {
    expect(versionToInstall(beta, "^1.0.0", undefined)).toBe("1.0.0");
    expect(newestInRange(beta, "^1.0.0")).toBe("1.0.0");
  });

  it("are taken when asked for exactly, by tag, or by a range that names one", () => {
    expect(versionToInstall(beta, "1.1.0-beta.1", undefined)).toBe(
      "1.1.0-beta.1"
    );
    expect(versionToInstall(beta, "beta", undefined)).toBe("1.1.0-beta.1");
    expect(versionToInstall(beta, "^1.1.0-beta.0", undefined)).toBe(
      "1.1.0-beta.1"
    );
  });
});

describe("what else the registry says of a package", () => {
  it("names the newest version in a range, the publisher and the first publish", () => {
    const two = registryPackageOf(FIXTURE_REGISTRY["@acme/two-versions"]);
    expect(newestInRange(two, ">=1.0.0")).toBe("2.0.0");
    expect(newestInRange(two, ">=5.0.0")).toBeUndefined();
    const lookAlike = registryPackageOf(FIXTURE_REGISTRY["nextly-plugin-seo"]);
    expect(publisherOf(lookAlike, "1.0.0")).toBe("someone-else");
    expect(lookAlike.created).toBe("2026-11-02T08:00:00.000Z");
  });
});
