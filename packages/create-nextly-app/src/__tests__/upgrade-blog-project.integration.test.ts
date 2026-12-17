/**
 * A project made from the Blog template before it was removed keeps working
 * on this checkout's packages: its code and its own sample-content route are
 * the project's, and nothing in Nextly removes or needs them.
 *
 * The project is made by the last published `create-nextly-app` that had the
 * Blog, from that release's own templates: the repository archive at its
 * tag, which is what that installer downloaded. The archive is fetched here
 * and handed over with `--local-template`, since the installer's own
 * download gives up after 30 seconds and the archive is large. Its Nextly
 * packages are then moved to this checkout's, packed as a release packs
 * them, as an upgrade moves them. It builds with its own build
 * script, starts, gets its first administrator, loads its sample content
 * through its own `/admin/api/seed` route, and serves the posts it loaded.
 *
 * Server calls became checked by default after that release, a breaking
 * change the upgrade guide walks a site through; the project takes that step
 * too, as a person upgrading it does.
 *
 * Heavy and on the network (npm and GitHub), so it runs only when asked:
 * `NEXTLY_TEST_BLOG_UPGRADE=1`, after `pnpm build`, from this package:
 * `pnpm exec vitest run --config vitest.integration.config.ts upgrade-blog-project`.
 */
import { type ChildProcess, spawn } from "node:child_process";
import {
  copyFileSync,
  existsSync,
  readdirSync,
  readFileSync,
  writeFileSync,
} from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { execa } from "execa";
import { afterAll, describe, expect, it } from "vitest";

/**
 * The last release whose installer made the Blog. Fixed rather than read from
 * this package's version, which moves past the Blog's removal with the next
 * release.
 */
const LAST_RELEASE_WITH_THE_BLOG = "0.0.2-alpha.84";

const ROOT = fileURLToPath(new URL("../../../../", import.meta.url));
const PORT = 3197;
const BASE = `http://localhost:${PORT}`;
const SETUP_TOKEN = "upgrade-check-setup-token-Qx7Vb2Lm9Rt4Wz8Np3Hk6Jd1";
const OWNER = {
  email: "owner@example.com",
  name: "Owner",
  password: "Owner-Passw0rd!-check",
};

/** No usage data, and no telemetry from Next.js, from a test. */
const QUIET = { NEXTLY_TELEMETRY_DISABLED: "1", NEXT_TELEMETRY_DISABLED: "1" };

const asked = process.env.NEXTLY_TEST_BLOG_UPGRADE === "1";

let work: string | undefined;
let server: ChildProcess | undefined;
let serverLog = "";

afterAll(async () => {
  await stopServer();
  if (work) await rm(work, { recursive: true, force: true, maxRetries: 5 });
});

/**
 * Stops the server and every process it started, then waits for it to exit.
 * `npm start` runs Next.js as a child, which outlives a signal sent to npm
 * alone, so the server runs in a process group of its own and the whole
 * group is signalled, before the project it serves is removed.
 */
async function stopServer(): Promise<void> {
  const running = server;
  if (!running?.pid || running.exitCode !== null) return;
  const exited = new Promise(resolve => running.once("exit", resolve));
  try {
    process.kill(-running.pid, "SIGTERM");
  } catch {
    // The group is already gone.
  }
  const stopped = await Promise.race([
    exited.then(() => true),
    new Promise(resolve => setTimeout(() => resolve(false), 10_000)),
  ]);
  if (!stopped) {
    try {
      process.kill(-running.pid, "SIGKILL");
    } catch {
      // The group is already gone.
    }
    await exited;
  }
  server = undefined;
}

/** Whether anything answers on the test's port. */
async function portAnswers(): Promise<boolean> {
  try {
    await fetch(`${BASE}/api/health`);
    return true;
  } catch {
    return false;
  }
}

/**
 * Whether the project's installed `nextly` is the packed one, byte for byte
 * in its main entry: a published copy carries the same name and version, so
 * nothing in its manifest tells the two apart.
 */
async function installedIsPacked(
  project: string,
  tarball: string
): Promise<boolean> {
  const { stdout: packed } = await execa(
    "tar",
    ["-xzOf", tarball, "package/dist/index.mjs"],
    // Byte for byte: execa would otherwise drop the file's last newline.
    { encoding: "buffer", stripFinalNewline: false }
  );
  const installed = readFileSync(
    path.join(project, "node_modules/nextly/dist/index.mjs")
  );
  return Buffer.compare(Buffer.from(packed), installed) === 0;
}

/**
 * The repository's `templates/` folder at the release's tag, into `into`, as
 * the release's installer downloaded it.
 */
async function releaseTemplates(into: string): Promise<string> {
  const archive = path.join(into, "release.tar.gz");
  const url = `https://codeload.github.com/nextlyhq/nextly/tar.gz/v${LAST_RELEASE_WITH_THE_BLOG}`;
  // The archive is large, and GitHub sometimes closes the connection part
  // way through: a few tries, each from the start.
  for (let attempt = 1; ; attempt += 1) {
    try {
      const response = await fetch(url);
      if (!response.ok) {
        throw new Error(`the release archive answered ${response.status}`);
      }
      writeFileSync(archive, Buffer.from(await response.arrayBuffer()));
      break;
    } catch (error) {
      if (attempt === 3) throw error;
    }
  }
  // The archive's one top folder is named for the tag without its `v`.
  const top = `nextly-${LAST_RELEASE_WITH_THE_BLOG}`;
  await execa("tar", ["-xzf", archive, "-C", into, `${top}/templates`]);
  return path.join(into, top, "templates");
}

/** Every workspace package a project can install, packed into `into`. */
async function packWorkspace(into: string): Promise<Map<string, string>> {
  const packed = new Map<string, string>();
  const packages = path.join(ROOT, "packages");
  for (const dir of readdirSync(packages)) {
    const manifestPath = path.join(packages, dir, "package.json");
    if (!existsSync(manifestPath)) continue;
    const manifest = JSON.parse(readFileSync(manifestPath, "utf8")) as {
      name?: string;
      private?: boolean;
    };
    // The installer is what made the project, not something it installs.
    if (
      !manifest.name ||
      manifest.private ||
      manifest.name === "create-nextly-app"
    ) {
      continue;
    }
    const before = new Set(readdirSync(into));
    await execa("pnpm", ["pack", "--pack-destination", into], {
      cwd: path.join(packages, dir),
    });
    const tarball = readdirSync(into).find(file => !before.has(file));
    if (!tarball)
      throw new Error(`pnpm pack wrote no tarball for ${manifest.name}`);
    packed.set(manifest.name, path.join(into, tarball));
  }
  return packed;
}

/**
 * The project's Nextly packages at the release that made it. Given a local
 * templates folder, that installer declares the `alpha` line rather than its
 * own release, which moves on once a newer release is out.
 */
function pinRelease(project: string): void {
  const file = path.join(project, "package.json");
  const manifest = JSON.parse(readFileSync(file, "utf8")) as Record<
    string,
    Record<string, string> | undefined
  >;
  for (const field of ["dependencies", "devDependencies"] as const) {
    for (const name of Object.keys(manifest[field] ?? {})) {
      if (name === "nextly" || name.startsWith("@nextlyhq/")) {
        manifest[field]![name] = LAST_RELEASE_WITH_THE_BLOG;
      }
    }
  }
  writeFileSync(file, `${JSON.stringify(manifest, null, 2)}\n`);
}

/** The project's manifest with every Nextly package moved to the packed one. */
function upgradeManifest(
  project: string,
  packed: Map<string, string>
): string[] {
  const file = path.join(project, "package.json");
  const manifest = JSON.parse(readFileSync(file, "utf8")) as Record<
    string,
    Record<string, string> | undefined
  >;
  const moved: string[] = [];
  for (const field of ["dependencies", "devDependencies"] as const) {
    for (const name of Object.keys(manifest[field] ?? {})) {
      const tarball = packed.get(name);
      if (tarball === undefined) continue;
      manifest[field]![name] = `file:${tarball}`;
      moved.push(name);
    }
  }
  // The packages these depend on in turn come from this checkout too.
  manifest.overrides = Object.fromEntries(
    [...packed].map(([name, tarball]) => [
      name,
      moved.includes(name) ? `$${name}` : `file:${tarball}`,
    ])
  );
  writeFileSync(file, `${JSON.stringify(manifest, null, 2)}\n`);
  return moved;
}

/** Resolves once the server answers, or fails with its log. */
async function waitForServer(): Promise<void> {
  for (let attempt = 0; attempt < 120; attempt += 1) {
    if (server?.exitCode != null) break;
    try {
      const response = await fetch(`${BASE}/api/health`);
      if (response.status < 500) return;
    } catch {
      // Not listening yet.
    }
    await new Promise(resolve => setTimeout(resolve, 1000));
  }
  throw new Error(`the server did not start:\n${serverLog.slice(-4000)}`);
}

/** A session that sends its cookies and the double-submitted CSRF token. */
async function signIn(): Promise<
  (url: string, init?: RequestInit) => Promise<Response>
> {
  const cookies = new Map<string, string>();
  const keep = (response: Response) => {
    for (const line of response.headers.getSetCookie()) {
      const [pair] = line.split(";");
      const at = pair!.indexOf("=");
      cookies.set(pair!.slice(0, at), pair!.slice(at + 1));
    }
  };
  const header = () =>
    [...cookies].map(([name, value]) => `${name}=${value}`).join("; ");

  const csrfResponse = await fetch(`${BASE}/admin/api/auth/csrf`);
  keep(csrfResponse);
  const csrfBody = (await csrfResponse.json()) as {
    token?: string;
    data?: { token?: string };
  };
  const csrf = csrfBody.token ?? csrfBody.data?.token;
  if (!csrf) throw new Error("the csrf route gave no token");

  const send = async (url: string, init: RequestInit = {}) => {
    const response = await fetch(url, {
      ...init,
      headers: {
        "Content-Type": "application/json",
        Origin: BASE,
        "x-csrf-token": csrf,
        Cookie: header(),
        ...init.headers,
      },
    });
    keep(response);
    return response;
  };

  const setup = await send(`${BASE}/admin/api/auth/setup`, {
    method: "POST",
    body: JSON.stringify({ ...OWNER, setupToken: SETUP_TOKEN }),
  });
  expect(setup.status, await setup.clone().text()).toBe(201);
  const login = await send(`${BASE}/admin/api/auth/login`, {
    method: "POST",
    body: JSON.stringify({ email: OWNER.email, password: OWNER.password }),
  });
  expect(login.status, await login.clone().text()).toBe(200);
  return send;
}

describe.skipIf(!asked)(
  "a Blog project made before the Blog was removed",
  () => {
    it(
      "builds on this checkout's packages and loads its sample content through its own route",
      async () => {
        work = await mkdtemp(path.join(tmpdir(), "nextly-blog-upgrade-"));
        const project = path.join(work, "my-blog");

        // Made by the release before, from its own templates.
        const templates = await releaseTemplates(work);
        await execa(
          "npm",
          [
            "exec",
            "--yes",
            `--package=create-nextly-app@${LAST_RELEASE_WITH_THE_BLOG}`,
            "--",
            "create-nextly-app",
            "my-blog",
            "--template",
            "blog",
            "--approach",
            "code-first",
            "--database",
            "sqlite",
            "--yes",
            "--skip-install",
            "--no-skills",
            "--no-git",
            "--local-template",
            templates,
          ],
          { cwd: work, env: QUIET, stdin: "ignore" }
        );
        // The control: the Blog's own sample-content route came with it.
        expect(
          existsSync(path.join(project, "src/app/admin/api/seed/route.ts"))
        ).toBe(true);

        // Installed at that release, with the first migration that
        // release's installer wrote from the code-first config once it had
        // installed, as a person's project has it.
        pinRelease(project);
        await execa("npm", ["install", "--no-audit", "--no-fund"], {
          cwd: project,
          env: QUIET,
        });
        await execa(
          "npx",
          ["--no-install", "nextly", "migrate:create", "initial"],
          {
            cwd: project,
            env: QUIET,
            stdin: "ignore",
          }
        );

        // Upgraded to this checkout's packages.
        const packs = path.join(work, "packs");
        await execa("mkdir", ["-p", packs]);
        const packed = await packWorkspace(packs);
        const nextlyTarball = packed.get("nextly");
        if (nextlyTarball === undefined)
          throw new Error("nextly was not packed");
        // The control for the check below: the release's own copy is not
        // the packed one, so the check can tell them apart.
        expect(await installedIsPacked(project, nextlyTarball)).toBe(false);
        const moved = upgradeManifest(project, packed);
        expect(moved).toContain("nextly");
        // A fresh install: the packed packages carry the release's version
        // numbers, so npm would keep the copies the lockfile already holds.
        await rm(path.join(project, "node_modules"), {
          recursive: true,
          force: true,
        });
        await rm(path.join(project, "package-lock.json"), { force: true });
        await execa("npm", ["install", "--no-audit", "--no-fund"], {
          cwd: project,
          env: QUIET,
        });
        // The install took the packed copy, not the release's.
        expect(await installedIsPacked(project, nextlyTarball)).toBe(true);

        // The upgrade's migration, as the upgrade guide has a site write it:
        // the plugins the Blog registers can bring tables of their own.
        await execa(
          "npx",
          ["--no-install", "nextly", "migrate:create", "--name", "upgrade"],
          { cwd: project, env: QUIET, stdin: "ignore" }
        );

        // Server calls are checked by default since the release that made
        // it. As the upgrade guide has a site do, the codemod lists the
        // calls that relied on the old trusted default, the seed's among
        // them, and a person decides each: here, the decision the Blog
        // template itself took for the same file, trust for every call.
        const listed = await execa(
          "npx",
          ["--no-install", "nextly", "codemods", "run", "checked-server-calls"],
          { cwd: project, env: QUIET, stdin: "ignore" }
        );
        expect(`${listed.stdout}${listed.stderr}`).toContain(
          path.join("src", "endpoints", "seed", "index.ts")
        );
        copyFileSync(
          path.join(ROOT, "templates/blog/src/endpoints/seed/index.ts"),
          path.join(project, "src/endpoints/seed/index.ts")
        );

        // Its own build script: migrations, the plugin installs, next build.
        await execa("npm", ["run", "build"], { cwd: project, env: QUIET });

        // A server left on the port would answer in this one's place.
        expect(
          await portAnswers(),
          `something already answers on ${PORT}`
        ).toBe(false);
        server = spawn("npm", ["start"], {
          cwd: project,
          env: {
            ...process.env,
            ...QUIET,
            PORT: String(PORT),
            NEXTLY_SETUP_TOKEN: SETUP_TOKEN,
          },
          stdio: ["ignore", "pipe", "pipe"],
          // A process group of its own, so stopServer reaches Next.js too.
          detached: true,
        });
        server.stdout?.on("data", chunk => (serverLog += String(chunk)));
        server.stderr?.on("data", chunk => (serverLog += String(chunk)));
        await waitForServer();

        // Its sample content, through its own route, as its admin loads it.
        const send = await signIn();
        const seeded = await send(`${BASE}/admin/api/seed`, { method: "POST" });
        expect(seeded.status, await seeded.clone().text()).toBeLessThan(300);

        // The posts it loaded are served: the list links to one, which answers.
        const list = await fetch(`${BASE}/blog`);
        expect(list.status).toBe(200);
        const html = await list.text();
        const link = /href="(\/blog\/[a-z0-9-]+)"/.exec(html)?.[1];
        expect(link, "the blog lists no post").toBeDefined();
        const post = await fetch(`${BASE}${link}`);
        expect(post.status, serverLog.slice(-4000)).toBe(200);
      },
      30 * 60_000
    );
  }
);
