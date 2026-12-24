/**
 * The unit files that run the TypeScript compiler, which this package's suite
 * runs one at a time in a project of their own.
 *
 * Each of them builds a program that reaches most of this package, about four
 * thousand files, and type-checks it: about 5 GB at its peak, with the checkers
 * `scripts/local-limits.mjs` sizes for one compiler at a time. Run in parallel
 * workers, three of them at once outgrow a 16 GB machine, swap, and run past
 * their timeouts, or the machine runs out of memory altogether. One at a time,
 * each finishes in well under a minute.
 *
 * A test runs the compiler through `scripts/tsc-cli.mjs`, so a file that
 * imports it is one of them. Read from each file's source when the config
 * loads, so a new compiler test joins the project by itself. One that reaches
 * the compiler some other way, through a helper of its own, is refused by
 * `tsc-cli` itself outside the project (`COMPILER_TESTS_ENV`).
 *
 * Kept apart from `vitest.config.ts`, as `unit-files.ts` is, so a test can
 * import it without loading Vite and the config's plugins.
 */
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";

import { UNIT_FILE } from "./unit-files";

/** An import of the repository's compiler runner, `scripts/tsc-cli.mjs`. */
export const RUNS_THE_COMPILER = /["'](?:\.\.\/)+scripts\/tsc-cli\.mjs["']/;

/**
 * The variable `tsc-cli` reads to tell where a test runs: `one-at-a-time` in
 * the compiler project, `refused` in this package's other unit projects, where
 * starting the compiler throws. Unset everywhere else, so other packages' tests
 * and the repository's scripts run the compiler as they always have.
 */
export const COMPILER_TESTS_ENV = "NEXTLY_COMPILER_TESTS";

/**
 * This package's unit files that run the compiler, relative to `packageDir`
 * with `/` separators, sorted.
 */
export function filesThatRunTheCompiler(packageDir: string): string[] {
  return readdirSync(path.join(packageDir, "src"), { recursive: true })
    .map(file => path.join("src", String(file)).split(path.sep).join("/"))
    .filter(
      file =>
        UNIT_FILE.test(file) &&
        !file.endsWith(".integration.test.ts") &&
        RUNS_THE_COMPILER.test(
          readFileSync(path.join(packageDir, file), "utf8")
        )
    )
    .sort();
}
