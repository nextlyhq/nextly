/**
 * `nextly add --dry-run`, run as a shell runs it, never starts the package
 * manager and leaves the project folder exactly as it was, ending with exit
 * 0, though it plans to edit the config and the build; and it shows the same
 * plan as `--plan`. The package manager here is a stand-in on PATH that
 * records its own run in the project, and the registry is the fixture
 * registry served on this machine; the same command without the flag does
 * start the package manager, at the exact version the plan showed.
 */
import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";

import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";

import { folderSnapshot } from "../../__tests__/helpers/folder-snapshot";
import {
  NEXTLY_RUN_TIMEOUT,
  runNextly,
} from "../../__tests__/helpers/run-nextly";

import {
  onlyFixtureRegistry,
  serveFixtureRegistry,
  type ServedRegistry,
} from "./fixtures/plugins/registry";

let registry: ServedRegistry;
beforeAll(async () => {
  registry = await serveFixtureRegistry();
});
afterAll(async () => {
  await registry.close();
});

const made: string[] = [];
afterEach(() => {
  for (const dir of made.splice(0))
    rmSync(dir, { recursive: true, force: true });
});

describe("nextly add --dry-run", () => {
  it(
    "never starts the package manager and changes nothing in the project folder",
    async () => {
      const root = mkdtempSync(join(tmpdir(), "nextly-add-unchanged-"));
      made.push(root);
      const cwd = join(root, "project");
      const bin = join(root, "bin");
      mkdirSync(cwd);
      mkdirSync(bin);
      // The lockfile makes pnpm the package manager; the stand-in writes
      // the arguments it was given into the project, as an install would.
      // It is one Node script, reached as `pnpm` by a POSIX shell and as
      // `pnpm.cmd` by cmd.exe, which finds only the PATHEXT extensions, so
      // the same stand-in runs on every platform.
      writeFileSync(join(cwd, "pnpm-lock.yaml"), "");
      // A project with a config and a build, and the plugin already in its
      // node_modules, so the dry run plans every edit the real run makes.
      // A plain object, so the project needs no `nextly` of its own to load it.
      writeFileSync(
        join(cwd, "nextly.config.ts"),
        "export default { collections: [] };\n"
      );
      writeFileSync(
        join(cwd, "package.json"),
        JSON.stringify({ scripts: { build: "nextly migrate && next build" } })
      );
      const plugin = join(cwd, "node_modules", "@acme", "p");
      mkdirSync(plugin, { recursive: true });
      writeFileSync(
        join(plugin, "package.json"),
        JSON.stringify({
          name: "@acme/p",
          type: "module",
          exports: "./index.js",
        })
      );
      writeFileSync(
        join(plugin, "index.js"),
        'export const acmePlugin = { name: "@acme/p", version: "1.0.0", nextly: "*" };\n'
      );
      writeFileSync(
        join(bin, "pnpm-stand-in.cjs"),
        'require("node:fs").appendFileSync(require("node:path").join(process.cwd(), "pnpm-ran.txt"), process.argv.slice(2).join(" ") + "\\n");\n'
      );
      const node = JSON.stringify(process.execPath);
      writeFileSync(
        join(bin, "pnpm"),
        `#!/bin/sh\nexec ${node} "$(dirname "$0")/pnpm-stand-in.cjs" "$@"\n`
      );
      chmodSync(join(bin, "pnpm"), 0o755);
      writeFileSync(
        join(bin, "pnpm.cmd"),
        `@${node} "%~dp0pnpm-stand-in.cjs" %*\r\n`
      );
      const env = {
        PATH: `${bin}${delimiter}${process.env.PATH ?? ""}`,
        // The fixture registry and none of this machine's npm settings.
        ...onlyFixtureRegistry(root, registry.address),
        DB_DIALECT: "sqlite",
      };
      const before = folderSnapshot(cwd);

      const dry = await runNextly(["add", "@acme/p", "--dry-run"], cwd, env);
      expect(dry.status, dry.stderr).toBe(0);
      expect(dry.stdout).toContain("+ package      @acme/p@1.0.0 (exact)");
      expect(dry.stdout).toContain(
        "+ build        nextly plugins install @acme/p"
      );
      expect(dry.stdout).toContain(
        "--plan shows this plan and changes nothing."
      );
      expect(folderSnapshot(cwd)).toEqual(before);

      // `--plan` shows the very same plan, and changes nothing either.
      const plan = await runNextly(["add", "@acme/p", "--plan"], cwd, env);
      expect(plan.status, plan.stderr).toBe(0);
      expect(plan.stdout).toBe(dry.stdout);
      expect(folderSnapshot(cwd)).toEqual(before);

      // A package the stand-in does not put in node_modules, so the real run
      // starts the package manager and then stops, puts every file back and
      // installs again from the restored lockfile.
      const real = await runNextly(["add", "@acme/q", "--yes"], cwd, env);
      expect(readFileSync(join(cwd, "pnpm-ran.txt"), "utf8")).toBe(
        "add --save-exact @acme/q@1.0.0\ninstall --no-frozen-lockfile\n"
      );
      expect(real.status).toBe(1);
      expect(real.stderr + real.stdout).toContain(
        "(PLUGIN_PACKAGE_NOT_INSTALLED)"
      );
    },
    NEXTLY_RUN_TIMEOUT * 3
  );
});
