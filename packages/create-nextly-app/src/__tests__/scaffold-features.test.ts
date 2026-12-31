/**
 * A whole run with features ticked by flag, through the command line and the
 * fake package managers: each feature reaches the new project through its
 * own `nextly plugins add`, after the install. The same run used to exit 0
 * with a project that had none of them.
 */
import { mkdir, realpath } from "node:fs/promises";
import path from "node:path";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { ui } from "./clack-recorder";
import {
  type FakeRun,
  HERMETIC,
  USER_AGENTS,
  captureConsole,
  installFakeManagers,
  makeWorkdir,
  removeWorkdir,
  runCli,
} from "./scaffold-harness";

vi.mock("@clack/prompts", async () =>
  (await import("./clack-recorder")).clack()
);
vi.mock("@nextlyhq/telemetry", async () =>
  (await import("./clack-recorder")).telemetry()
);

let dir: string;
let work: string;
let fakes: FakeRun;

beforeEach(async () => {
  ui.reset();
  captureConsole();
  dir = await makeWorkdir("nextly-features-run-");
  work = path.join(dir, "work");
  await mkdir(work);
  fakes = await installFakeManagers(dir);
});

afterEach(async () => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  await removeWorkdir(dir);
});

describe("create-nextly-app --yes --features page-builder,seo,forms", () => {
  it.each([
    ["npm", "npx --no"],
    ["pnpm", "pnpm exec"],
  ] as const)(
    "with %s, adds each feature after the install, in the project",
    async (manager, runner) => {
      vi.stubEnv("npm_config_user_agent", USER_AGENTS[manager]);
      const code = await runCli(
        [
          "feat-site",
          "--yes",
          "--start",
          "blank",
          "--db",
          "sqlite",
          "--features",
          "page-builder,seo,forms",
          "--package-manager",
          manager,
          ...HERMETIC,
        ],
        { cwd: work }
      );

      expect(code).toBe(0);
      // The process reports its folder with links resolved (/private/var on macOS).
      const project = await realpath(path.join(work, "feat-site"));
      const calls = await fakes.calls();
      const install = calls.findIndex(call => call.args[0] === "install");
      const adds = calls
        .map((call, at) => ({ ...call, at }))
        .filter(call => call.args.includes("plugins"));
      expect(adds.map(call => [call.manager, ...call.args].join(" "))).toEqual(
        [
          "@nextlyhq/plugin-page-builder",
          "@nextlyhq/plugin-seo",
          "@nextlyhq/plugin-form-builder",
          // --yes: the feature ticked at install is the approval of its plan.
        ].map(pkg => `${runner} nextly plugins add ${pkg} --yes`)
      );
      // After the install, which the project's own CLI needs, and in the
      // project rather than the folder the command ran in.
      expect(install).toBeGreaterThanOrEqual(0);
      for (const add of adds) {
        expect(add.at).toBeGreaterThan(install);
        expect(await realpath(add.cwd)).toBe(project);
      }
    }
  );
});
