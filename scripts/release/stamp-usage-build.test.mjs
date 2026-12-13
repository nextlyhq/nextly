/**
 * Only a published release sends usage data to production.
 *
 * The chain, link by link, each on the real thing: the sender's own source,
 * stamped by the publish step's own rewrite, sends to production, and
 * unstamped to the test project; pnpm runs the publish step for a publish and
 * not for a pack, shown with a real `pnpm publish` to a registry on this
 * machine, whose uploaded tarball is read back; and the release's checks
 * refuse a tarball still carrying the placeholder, a sending package whose
 * publish would not stamp, and a build with nothing to stamp.
 *
 * @module stamp-usage-build.test
 */
import { spawn } from "node:child_process";
import {
  copyFileSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import { pnpmInvocation } from "../pnpm-invocation.mjs";

import { getReleaseManifest, tarballFiles } from "./lib.mjs";
import {
  countStamps,
  publishedStampProblems,
  RELEASE_STAMP,
  rewriteStamps,
  STAMP_SCRIPTS,
  stampPackage,
  stampWiringProblems,
  UNRELEASED_STAMP,
  unstampableBuilds,
  usageSendingPackages,
} from "./stamp-usage-build.mjs";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, "..", "..");
const TELEMETRY = path.join(ROOT, "packages/telemetry/src");
const STAMP_MODULE = path.join(TELEMETRY, "usage/build-stamp.ts");

const scratch = mkdtempSync(path.join(tmpdir(), "usage-stamp-"));
afterAll(() => rmSync(scratch, { recursive: true, force: true }));

/** The project a CLI session's first batch names, given its environment. */
async function projectSent(env) {
  const { openToolsUsage } = await import(
    pathToFileURL(path.join(TELEMETRY, "index.ts")).href
  );
  let body;
  const session = openToolsUsage({
    source: "cli",
    nextlyVersion: "1.2.3",
    distinctId: "a".repeat(64),
    machineEnabled: true,
    env,
    fetch: (_url, init) => {
      body = JSON.parse(String(init.body));
      return Promise.resolve(new Response("{}"));
    },
  });
  session.capture("command_run", {
    command: "schema pull",
    alias: false,
    environment: "local",
  });
  await session.flush();
  return body.project;
}

describe("the sender, from its own source", () => {
  afterAll(() => {
    vi.doUnmock(STAMP_MODULE);
    vi.resetModules();
  });

  it("sends an unstamped build's events to the test project", async () => {
    vi.resetModules();
    expect(await projectSent({})).toBe("test");
    expect(
      await projectSent({ NEXTLY_TELEMETRY_PROJECT: "production" })
    ).toBe("test");
  });

  describe("stamped by the publish step's rewrite", () => {
    beforeAll(() => {
      const source = readFileSync(STAMP_MODULE, "utf8");
      const stamped = rewriteStamps(source, UNRELEASED_STAMP, RELEASE_STAMP);
      // Exactly the one placeholder the module declares: a rewrite that
      // found none would leave the module unstamped and this test proving
      // nothing.
      expect(stamped.count).toBe(1);
      const copy = path.join(scratch, "build-stamp.ts");
      writeFileSync(copy, stamped.text);
      vi.doMock(STAMP_MODULE, () => import(pathToFileURL(copy).href));
      vi.resetModules();
    });

    it("sends to the production project", async () => {
      expect(await projectSent({})).toBe("production");
    });

    it("sends to the test project when NEXTLY_TELEMETRY_PROJECT=test", async () => {
      expect(await projectSent({ NEXTLY_TELEMETRY_PROJECT: "test" })).toBe(
        "test"
      );
      expect(await projectSent({ NEXTLY_TELEMETRY_PROJECT: " TEST " })).toBe(
        "test"
      );
    });
  });
});

/**
 * A registry on this machine that accepts one publish and keeps the tarball
 * it was sent, as npm would serve it.
 */
async function startRegistry() {
  const uploads = [];
  const server = createServer((req, res) => {
    let raw = "";
    req.on("data", chunk => (raw += chunk));
    req.on("end", () => {
      if (req.method !== "PUT") {
        res.writeHead(404, { "content-type": "application/json" });
        res.end('{"error":"not found"}');
        return;
      }
      const document = JSON.parse(raw);
      for (const attachment of Object.values(document._attachments ?? {})) {
        uploads.push(Buffer.from(attachment.data, "base64"));
      }
      res.writeHead(201, { "content-type": "application/json" });
      res.end('{"ok":true}');
    });
  });
  await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
  return {
    url: `http://127.0.0.1:${server.address().port}/`,
    uploads,
    close: () =>
      new Promise(resolve => {
        server.closeAllConnections();
        server.close(resolve);
      }),
  };
}

/** Runs pnpm in `cwd` and resolves with its exit code and output. */
function runPnpm(args, cwd) {
  const { command, args: argv, shell } = pnpmInvocation(args);
  return new Promise((resolve, reject) => {
    const child = spawn(command, argv, { cwd, shell, stdio: "pipe" });
    let output = "";
    child.stdout.on("data", chunk => (output += chunk));
    child.stderr.on("data", chunk => (output += chunk));
    child.on("error", reject);
    child.on("close", code => resolve({ code, output }));
  });
}

/** The built JavaScript in a gzipped tarball, as the release checks read it. */
function codeIn(tarball) {
  return tarballFiles(tarball)
    .filter(file => file.path.endsWith(".mjs"))
    .map(file => ({ path: file.path, text: file.bytes.toString("utf8") }));
}

describe("the publish step, run by pnpm itself", () => {
  // A repository in miniature: the publish step at the path a sending
  // package's scripts name, and a package two levels down carrying exactly
  // those scripts and a build holding the placeholder.
  const repo = path.join(scratch, "repo");
  const pkg = path.join(repo, "packages", "probe");
  const built = path.join(pkg, "dist", "index.mjs");
  let packed;
  let published;
  let publishRun;

  beforeAll(async () => {
    mkdirSync(path.join(repo, "scripts", "release"), { recursive: true });
    mkdirSync(path.dirname(built), { recursive: true });
    copyFileSync(
      path.join(HERE, "stamp-usage-build.mjs"),
      path.join(repo, "scripts", "release", "stamp-usage-build.mjs")
    );
    copyFileSync(
      path.join(ROOT, "scripts", "cli-entry.mjs"),
      path.join(repo, "scripts", "cli-entry.mjs")
    );
    const { packageManager } = JSON.parse(
      readFileSync(path.join(ROOT, "package.json"), "utf8")
    );
    writeFileSync(
      path.join(pkg, "package.json"),
      JSON.stringify({
        name: "@nextly-test/usage-stamp-probe",
        version: "1.0.0",
        packageManager,
        files: ["dist"],
        scripts: STAMP_SCRIPTS,
      })
    );
    writeFileSync(built, `export const BUILD_STAMP = "${UNRELEASED_STAMP}";\n`);

    const pack = await runPnpm(["pack", "--pack-destination", scratch], pkg);
    expect(pack.code, pack.output).toBe(0);
    const tgz = readdirSync(scratch).find(name => name.endsWith(".tgz"));
    packed = readFileSync(path.join(scratch, tgz));

    // The flags `changeset publish` passes, against the registry here.
    const registry = await startRegistry();
    try {
      writeFileSync(
        path.join(pkg, ".npmrc"),
        `//127.0.0.1:${new URL(registry.url).port}/:_authToken=not-a-real-token\n`
      );
      publishRun = await runPnpm(
        [
          "publish",
          "--registry",
          registry.url,
          "--access",
          "public",
          "--tag",
          "alpha",
          "--no-git-checks",
          "--json",
        ],
        pkg
      );
      published = registry.uploads[0];
    } finally {
      await registry.close();
    }
  }, 180_000);

  it("leaves a packed tarball unstamped", () => {
    const files = codeIn(packed);
    expect(files.map(file => file.path)).toEqual(["package/dist/index.mjs"]);
    expect(countStamps(files[0].text)).toEqual({ unreleased: 1, release: 0 });
  });

  it("stamps the tarball a publish uploads", () => {
    expect(publishRun.code, publishRun.output).toBe(0);
    expect(published).toBeDefined();
    const files = codeIn(published);
    expect(files.map(file => file.path)).toEqual(["package/dist/index.mjs"]);
    expect(countStamps(files[0].text)).toEqual({ unreleased: 0, release: 1 });
  });

  it("puts the placeholder back in the build on disk once published", () => {
    expect(countStamps(readFileSync(built, "utf8"))).toEqual({
      unreleased: 1,
      release: 0,
    });
  });

  it("verification refuses the unstamped tarball and accepts the stamped one", () => {
    const name = "@nextly-test/usage-stamp-probe";
    expect(
      publishedStampProblems([{ name, sends: true, files: codeIn(packed) }])
    ).toEqual([
      {
        name,
        reason: expect.stringMatching(/published unstamped/),
      },
    ]);
    expect(
      publishedStampProblems([{ name, sends: true, files: codeIn(published) }])
    ).toEqual([]);
  });
});

describe("the publish step and the release checks", () => {
  it("refuses to stamp a build with no stamp in it", () => {
    const pkg = mkdtempSync(path.join(scratch, "empty-"));
    mkdirSync(path.join(pkg, "dist"));
    writeFileSync(path.join(pkg, "dist", "index.mjs"), "export {};\n");
    expect(() => stampPackage(pkg)).toThrow(/no usage-data build stamp/);
  });

  it("leaves a build already stamped stamped", () => {
    const pkg = mkdtempSync(path.join(scratch, "stamped-"));
    mkdirSync(path.join(pkg, "dist"));
    const file = path.join(pkg, "dist", "index.mjs");
    writeFileSync(file, `const s = "${RELEASE_STAMP}";\n`);
    expect(stampPackage(pkg)).toBe(0);
    expect(countStamps(readFileSync(file, "utf8")).release).toBe(1);
  });

  it("verification refuses a sending package's tarball with no stamp, and not another's", () => {
    const files = [{ path: "package/dist/index.mjs", text: "export {};\n" }];
    expect(
      publishedStampProblems([
        { name: "sends", sends: true, files },
        { name: "quiet", sends: false, files },
      ]).map(problem => problem.name)
    ).toEqual(["sends"]);
  });

  it("finds the packages that bundle the sender in the workspace's manifests", () => {
    expect(
      usageSendingPackages(getReleaseManifest())
        .map(entry => entry.name)
        .sort()
    ).toEqual(["create-nextly-app", "nextly"]);
  });

  it("finds every sending package's publish wired to stamp", () => {
    expect(stampWiringProblems(getReleaseManifest())).toEqual([]);
  });

  it("refuses a sending package whose publish would not stamp", () => {
    const manifest = getReleaseManifest().map(entry =>
      entry.name === "nextly"
        ? {
            ...entry,
            pkg: {
              ...entry.pkg,
              scripts: { ...entry.pkg.scripts, prepublishOnly: undefined },
            },
          }
        : entry
    );
    expect(stampWiringProblems(manifest)).toEqual([
      { name: "nextly", reason: expect.stringMatching(/prepublishOnly is missing/) },
    ]);
  });

  it("refuses, before publishing, a sending package whose build has nothing to stamp", () => {
    const dir = mkdtempSync(path.join(scratch, "unbuilt-"));
    mkdirSync(path.join(dir, "dist"));
    writeFileSync(path.join(dir, "dist", "index.mjs"), "export {};\n");
    const stampedDir = mkdtempSync(path.join(scratch, "built-"));
    mkdirSync(path.join(stampedDir, "dist"));
    writeFileSync(
      path.join(stampedDir, "dist", "index.mjs"),
      `const s = "${UNRELEASED_STAMP}";\n`
    );
    const sender = { devDependencies: { "@nextlyhq/telemetry": "workspace:*" } };
    expect(
      unstampableBuilds([
        { name: "unbuilt", dir, pkg: sender },
        { name: "built", dir: stampedDir, pkg: sender },
        { name: "missing", dir: path.join(scratch, "nowhere"), pkg: sender },
        { name: "quiet", dir, pkg: {} },
      ]).map(problem => problem.name)
    ).toEqual(["unbuilt", "missing"]);
  });
});
