/**
 * The environment a feature's `nextly plugins add` runs in. The CLI lets the
 * process environment win over the project's `.env`, so what the project
 * sets, and every database variable, is left out of what it inherits.
 *
 * An installer started by `npm exec --package=<spec>` or `npm exec -c` hands
 * on what that start was to install or call, and the project's own
 * `npx --no nextly …` would read it as its own. What separates a right
 * environment from a wrong one: the project's command runs the project's bin
 * under such a start, and every other npm setting (registry, proxy, cache,
 * auth) still reaches it.
 */
import {
  chmod,
  mkdir,
  mkdtemp,
  readFile,
  rm,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import {
  nextlyCommand,
  projectEnvironment,
  runInProject,
} from "../installers/project-cli";

let project: string;

beforeEach(async () => {
  project = await mkdtemp(path.join(tmpdir(), "nextly-project-env-"));
});

afterEach(async () => {
  await rm(project, { recursive: true, force: true });
});

describe("projectEnvironment", () => {
  it("leaves out what the project's .env sets and every database variable, and keeps the rest", async () => {
    await writeFile(
      path.join(project, ".env"),
      "# A comment\nNEXTLY_SECRET=abc\nexport SITE_NAME = x\n\nNOT A LINE\n"
    );

    const env = await projectEnvironment(project, {
      PATH: "/bin",
      NEXTLY_SECRET: "from-the-shell",
      SITE_NAME: "from-the-shell",
      POSTGRES_URL: "postgres://elsewhere/a",
      POSTGRES_URL_NON_POOLING: "postgres://elsewhere/b",
      HOME: "/home/me",
    });

    expect(env).toEqual({ PATH: "/bin", HOME: "/home/me" });
  });

  it("keeps everything but the database variables where the project has no .env", async () => {
    const env = await projectEnvironment(project, {
      PATH: "/bin",
      DATABASE_URL: "file:./elsewhere.db",
    });

    expect(env).toEqual({ PATH: "/bin" });
  });

  it("leaves out what an npm exec start was to install or call, in any letter case, and keeps every other npm setting", async () => {
    const kept = {
      PATH: "/bin",
      npm_config_registry: "https://registry.example/",
      npm_config_https_proxy: "http://proxy.example:3128",
      npm_config_cache: "/tmp/npm-cache",
      "npm_config_//registry.example/:_authToken": "token",
      npm_config_user_agent: "npm/11.19.0 node/v24.21.0 darwin arm64",
    };

    const env = await projectEnvironment(project, {
      ...kept,
      npm_config_package: "/tmp/nextly-pack/create-nextly-app.tgz",
      NPM_CONFIG_CALL: "create-nextly-app",
    });

    expect(env).toEqual(kept);
  });

  // A real `npx --no`, offline, on the project's own bin: what decides is what
  // npm does with the environment, not only what the filter takes out. Each
  // start on its own, since either alone stops the run. POSIX only: the
  // stand-in bin is a shell script, which npx on Windows starts through a
  // `.cmd` shim instead.
  it.skipIf(process.platform === "win32").each([
    // As `npm exec --package=<local package> -- create-nextly-app` starts it:
    // a package on disk, so offline npx finds it and has only to install it.
    ["npm exec --package", "npm_config_package", "installer"],
    // As `npm exec -c create-nextly-app` starts it.
    ["npm exec -c", "npm_config_call", "create-nextly-app"],
  ])(
    "lets the project's `npx --no nextly` run its own bin under a start by %s",
    async (_start, variable, value) => {
      const installer = path.join(project, "installer");
      await mkdir(installer);
      await writeFile(
        path.join(installer, "package.json"),
        '{ "name": "create-nextly-app", "version": "1.0.0" }\n'
      );
      const bin = path.join(project, "node_modules", ".bin");
      await mkdir(bin, { recursive: true });
      await writeFile(
        path.join(project, "package.json"),
        '{ "name": "site", "version": "1.0.0" }\n'
      );
      const ran = path.join(project, "ran.txt");
      await writeFile(
        path.join(bin, "nextly"),
        `#!/bin/sh\necho "$*" > ${JSON.stringify(ran)}\n`
      );
      await chmod(path.join(bin, "nextly"), 0o755);
      const env = await projectEnvironment(project, {
        ...process.env,
        npm_config_offline: "true",
        [variable]: variable === "npm_config_package" ? installer : value,
      });
      const command = nextlyCommand("npm", ["generate:types"]);

      await runInProject(command.file, command.args, project, env);

      expect(await readFile(ran, "utf8")).toBe("generate:types\n");
    },
    30_000
  );
});
