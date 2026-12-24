/**
 * The tests that run the TypeScript compiler run apart, one at a time
 * (`compiler-files.ts` says why), and this holds that in place: the files
 * the config moves into their own project, that project running them one at
 * a time as Vitest resolves it, and the refusal every other unit project sets
 * for `tsc-cli`.
 */
import { spawnSync } from "node:child_process";
import path from "node:path";

import { describe, expect, it } from "vitest";

import { COMPILER_TESTS_ENV, filesThatRunTheCompiler } from "./compiler-files";

const packageDir = path.resolve(__dirname, "..", "..");

/** A unit project as Vitest resolves this package's config. */
interface ResolvedProject {
  name: string;
  maxWorkers: number;
  fileParallelism: boolean;
  groupOrder: number;
  include: string[];
  env: string | undefined;
}

/**
 * This package's unit projects as Vitest resolves its config, given
 * `--maxWorkers=3` as `scripts/bounded.mjs` passes it to every run: a
 * command-line `--maxWorkers` replaces a project's own `maxWorkers`, so the
 * config as written does not show what runs. Resolved in a process of its own,
 * so a second Vitest never shares this worker.
 */
function resolvedProjects(): ResolvedProject[] {
  const script = `
import { createVitest } from "vitest/node";
const vitest = await createVitest("test", {
  run: true, watch: false, config: "vitest.config.ts", maxWorkers: 3,
});
try {
  console.log(JSON.stringify(vitest.projects.map(project => ({
    name: project.name,
    maxWorkers: project.config.maxWorkers,
    fileParallelism: project.config.fileParallelism,
    groupOrder: project.config.sequence.groupOrder,
    include: project.config.include,
    env: project.config.env?.${COMPILER_TESTS_ENV},
  }))));
} finally {
  await vitest.close();
}`;
  // Without this run's own Vitest variables, so the child resolves the config
  // as a fresh run would. A copy of the environment, keeping its declared type,
  // with those variables deleted from it.
  const env: NodeJS.ProcessEnv = { ...process.env };
  for (const name of Object.keys(env)) {
    if (name.startsWith("VITEST")) delete env[name];
  }
  const result = spawnSync(
    process.execPath,
    ["--input-type=module", "-e", script],
    { cwd: packageDir, encoding: "utf8", env }
  );
  if (result.status !== 0) {
    throw new Error(`The config could not be resolved:\n${result.stderr}`);
  }
  return JSON.parse(
    result.stdout.trim().split("\n").at(-1) ?? "[]"
  ) as ResolvedProject[];
}

describe("the unit files that run the compiler", () => {
  it("are found from their source, every one of them", () => {
    // The list is written out so a file that stops being found, because the
    // way it imports the compiler runner changed, fails here rather than going
    // back to running beside the others. A new compiler test is found by
    // itself, and is added here when it lands.
    expect(filesThatRunTheCompiler(packageDir)).toEqual([
      "src/__tests__/export-contract.test.ts",
      "src/cli/commands/__tests__/generate-types.builder-entities.test.ts",
      "src/cli/commands/__tests__/generate-types.default-file.test.ts",
      "src/domains/schema/services/__tests__/draft-read-types.compile.test.ts",
      "src/domains/widgets/declaration/__tests__/compile-errors.test.ts",
      "src/domains/workflows/__tests__/compile-errors.test.ts",
      "src/plugins/codegen/component-import-map.test.ts",
      "src/plugins/codegen/component-map-agreement.test.ts",
    ]);
  });

  it("run one at a time, after the rest, whatever --maxWorkers the command line gives", () => {
    // `maxWorkers: 1` on the project would read the same in the config and
    // still run three at once under bounded's `--maxWorkers=3`: only the
    // resolved project tells the two apart.
    const projects = resolvedProjects();
    const compiler = projects.find(
      project => project.name === "nextly (compiler)"
    );
    expect(compiler).toMatchObject({
      maxWorkers: 1,
      fileParallelism: false,
      env: "one-at-a-time",
      include: filesThatRunTheCompiler(packageDir),
    });
    const others = projects.filter(project => project !== compiler);
    expect(others.map(project => project.name).sort()).toEqual([
      "nextly",
      "nextly (isolated)",
    ]);
    for (const other of others) {
      expect(other.env).toBe("refused");
      expect(other.groupOrder).toBeLessThan(compiler?.groupOrder ?? -1);
    }
  });

  it("are refused in the project this file runs in, which runs files side by side", () => {
    // This file reaches no compiler, so it runs in the shared project. Were
    // the refusal missing there, a test that started the compiler through a
    // helper of its own would run beside the others again, unnoticed.
    expect(process.env[COMPILER_TESTS_ENV]).toBe("refused");
  });
});
