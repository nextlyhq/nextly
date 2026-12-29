/**
 * A configuration file whose `db.mysql.transactionIsolation` is neither level is refused by the
 * loader on every load, not only the first: the value is checked before the loaded config is
 * cached, so a second `loadConfig()` with the same options cannot return it from the cache
 * unchecked. Loaded through the real loader, with nothing mocked.
 *
 * What separates this from a plausible broken loader: one that checks the value after caching the
 * config refuses the first load and answers the second from the cache, so both loads are made, in
 * one process and with no `clearConfigCache()` between them.
 *
 * The export is made with the bare `sanitizeConfig`, which carries the value as written (a
 * JavaScript config can name any string), and run in a process of its own, as
 * `config-loader-keeps-retention.test.ts` says why: the bundler loads the compiled file with a
 * dynamic `import()` that Vitest's module runner does not serve.
 */
import { execFileSync } from "node:child_process";
import {
  mkdirSync,
  mkdtempSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

import { afterAll, describe, expect, it } from "vitest";

/** This package's root, whose `node_modules` the compiled config resolves from. */
const PACKAGE = join(
  dirname(fileURLToPath(import.meta.url)),
  "..",
  "..",
  "..",
  ".."
);
const LOADER = join(PACKAGE, "src", "cli", "utils", "config-loader.ts");
const SANITIZE = join(PACKAGE, "src", "shared", "types", "config.ts");

/** The TypeScript loader, by its file, handed to this process's own Node with `--import`. */
const TSX = pathToFileURL(
  join(
    dirname(createRequire(import.meta.url).resolve("tsx/package.json")),
    "dist/loader.mjs"
  )
).href;

/** Under this package, so the compiled file's imports resolve, and inside `node_modules`. */
const ROOT = (() => {
  const parent = join(PACKAGE, "node_modules", ".cache");
  mkdirSync(parent, { recursive: true });
  return realpathSync(mkdtempSync(join(parent, "config-mysql-level-")));
})();

afterAll(() => rmSync(ROOT, { recursive: true, force: true }));

/** Each load's outcome: the error's code where it was refused, else the level it carried. */
type Outcome = { refused: string } | { level: unknown };

/** Writes the project, loads it twice through the loader in one process, and reads both back. */
function loadTwice(): Outcome[] {
  const project = join(ROOT, "site");
  mkdirSync(project);
  writeFileSync(
    join(project, "nextly.config.ts"),
    `import { sanitizeConfig } from ${JSON.stringify(SANITIZE)};\n` +
      `export default sanitizeConfig({ db: { mysql: { transactionIsolation: "serializable" } } });\n`
  );
  const script = join(ROOT, "load.mts");
  writeFileSync(
    script,
    `import { clearConfigCache, loadConfig } from ${JSON.stringify(pathToFileURL(LOADER).href)};\n` +
      "clearConfigCache();\n" +
      "const out = [];\n" +
      "for (let load = 0; load < 2; load += 1) {\n" +
      "  try {\n" +
      `    const { config } = await loadConfig({ cwd: ${JSON.stringify(project)} });\n` +
      "    out.push({ level: config.db?.mysql?.transactionIsolation ?? null });\n" +
      "  } catch (error) {\n" +
      "    out.push({ refused: String(error?.code ?? error?.message) });\n" +
      "  }\n" +
      "}\n" +
      'process.stdout.write("RESULT " + JSON.stringify(out) + "\\n");\n'
  );
  const output = execFileSync(process.execPath, ["--import", TSX, script], {
    cwd: PACKAGE,
    encoding: "utf8",
    timeout: 120_000,
  });
  const line = output.split("\n").find(each => each.startsWith("RESULT "));
  if (!line) throw new Error(`the loader printed no result:\n${output}`);
  return JSON.parse(line.slice("RESULT ".length)) as Outcome[];
}

describe("a configuration file naming an unknown MySQL transaction level", () => {
  it("is refused on the second load as on the first, never answered from the cache", () => {
    expect(loadTwice()).toEqual([
      { refused: "CONFIGURATION_ERROR" },
      { refused: "CONFIGURATION_ERROR" },
    ]);
  }, 180_000);
});
