/**
 * A configuration file's retention reaches whoever loads it, through the real
 * loader: each file is written to disk, compiled and imported by the bundler
 * as an app's own `nextly.config.ts` is, and nothing is mocked.
 *
 * The file exports `defineConfig(...)`, as every app's does, and the loader
 * took that export through `defineConfig` again. A second pass that resolved
 * the retention from blocks the sanitized export no longer carries put the
 * defaults back, so every CLI command and every development start ran with
 * windows the configuration never set.
 *
 * Run in a process of its own: the bundler loads the compiled file with a
 * dynamic `import()` that Vitest's module runner does not serve, so the
 * loader is run by `tsx` from source, as it is outside the test runner.
 */
import { execFileSync } from "node:child_process";
import {
  mkdirSync,
  mkdtempSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import { afterAll, describe, expect, it } from "vitest";

/** This package's root, whose `node_modules` the compiled config resolves from. */
const PACKAGE = join(
  dirname(fileURLToPath(import.meta.url)),
  "..",
  "..",
  "..",
  ".."
);

/** Source files, imported by path so the test needs no build of this package. */
const DEFINE_CONFIG = join(
  PACKAGE,
  "src",
  "collections",
  "config",
  "define-config.ts"
);
const LOADER = join(PACKAGE, "src", "cli", "utils", "config-loader.ts");

const DAY = 24 * 60 * 60 * 1000;

/** Each case's configuration, as written in its `nextly.config.ts`. */
const CONFIGS = {
  forever: "{ audit: { retention: false } }",
  longWindow: `{ audit: { retention: { activityMaxAgeMs: ${400 * DAY} } } }`,
  webhooksOff: "{ webhooks: { retention: false, audit: true } }",
} as const;

/**
 * Under this package, so the compiled file's own imports resolve against its
 * dependencies, and inside `node_modules`, which nothing tracks.
 */
const ROOT = (() => {
  const parent = join(PACKAGE, "node_modules", ".cache");
  mkdirSync(parent, { recursive: true });
  return realpathSync(mkdtempSync(join(parent, "config-retention-")));
})();

afterAll(() => rmSync(ROOT, { recursive: true, force: true }));

/** Write each case's project, load all of them through the loader, and read back. */
function loadEach(): Record<keyof typeof CONFIGS, Record<string, unknown>> {
  for (const [name, body] of Object.entries(CONFIGS)) {
    const dir = join(ROOT, name);
    mkdirSync(dir);
    writeFileSync(
      join(dir, "nextly.config.ts"),
      `import { defineConfig } from ${JSON.stringify(DEFINE_CONFIG)};\n` +
        `export default defineConfig(${body});\n`
    );
  }
  const script = join(ROOT, "load.mts");
  writeFileSync(
    script,
    `import { clearConfigCache, loadConfig } from ${JSON.stringify(LOADER)};\n` +
      "const out = {};\n" +
      `for (const name of ${JSON.stringify(Object.keys(CONFIGS))}) {\n` +
      "  clearConfigCache();\n" +
      `  const { config } = await loadConfig({ cwd: ${JSON.stringify(ROOT)} + "/" + name });\n` +
      "  out[name] = { auditRetention: config.auditRetention, webhookRetention: config.webhookRetention, webhookAuditEnabled: config.webhookAuditEnabled };\n" +
      "}\n" +
      'process.stdout.write("RESULT " + JSON.stringify(out) + "\\n");\n'
  );
  const output = execFileSync(
    join(PACKAGE, "node_modules", ".bin", "tsx"),
    [script],
    { cwd: PACKAGE, encoding: "utf8", timeout: 120_000 }
  );
  const line = output.split("\n").find(each => each.startsWith("RESULT "));
  if (!line) throw new Error(`the loader printed no result:\n${output}`);
  return JSON.parse(line.slice("RESULT ".length));
}

describe("a configuration file loaded by the CLI", () => {
  const loaded = (() => {
    let result: ReturnType<typeof loadEach> | undefined;
    return () => (result ??= loadEach());
  })();

  it("keeps both logs forever when its audit retention is false", () => {
    expect(loaded().forever.auditRetention).toMatchObject({
      activityMaxAgeMs: false,
      authMaxAgeMs: false,
    });
  }, 180_000);

  it("keeps a 400-day activity window", () => {
    expect(loaded().longWindow.auditRetention).toMatchObject({
      activityMaxAgeMs: 400 * DAY,
    });
  }, 180_000);

  it("keeps webhook retention off, and the audit seam on", () => {
    expect(loaded().webhooksOff).toMatchObject({
      webhookRetention: null,
      webhookAuditEnabled: true,
    });
  }, 180_000);
});
