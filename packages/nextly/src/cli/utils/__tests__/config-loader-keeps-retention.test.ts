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
 * loader is run from source under the `tsx` loader, as it is outside the test
 * runner.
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

/** Source files, imported by path so the test needs no build of this package. */
const DEFINE_CONFIG = join(
  PACKAGE,
  "src",
  "collections",
  "config",
  "define-config.ts"
);
const LOADER = join(PACKAGE, "src", "cli", "utils", "config-loader.ts");

/**
 * The TypeScript loader, by its file, handed to this process's own Node with
 * `--import`, as `cli/__tests__/helpers/run-nextly` runs the CLI: the
 * `node_modules/.bin` shim is a shell script on one platform and a `.cmd` on
 * another, and neither runs without a shell.
 */
const TSX = pathToFileURL(
  join(
    dirname(createRequire(import.meta.url).resolve("tsx/package.json")),
    "dist/loader.mjs"
  )
).href;
const SANITIZE = join(PACKAGE, "src", "shared", "types", "config.ts");

const DAY = 24 * 60 * 60 * 1000;

/**
 * Each case's `nextly.config.ts`: the export, made by `defineConfig` or by
 * the bare `sanitizeConfig`, which validates nothing.
 */
const CONFIGS = {
  forever: { by: "defineConfig", body: "{ audit: { retention: false } }" },
  longWindow: {
    by: "defineConfig",
    body: `{ audit: { retention: { activityMaxAgeMs: ${400 * DAY} } } }`,
  },
  webhooksOff: {
    by: "defineConfig",
    body: `{ webhooks: { retention: false, audit: true } }`,
  },
  webhookWindows: {
    by: "defineConfig",
    body: `{ webhooks: { retention: { eventsMaxAgeMs: ${365 * DAY}, deliveriesMaxAgeMs: ${60 * DAY} } } }`,
  },
  sanitizedNotValidated: {
    by: "sanitizeConfig",
    body: `{ localization: { locales: ["en"], defaultLocale: "fr" } }`,
  },
} as const;

/** Where each way of making an export is imported from. */
const SOURCES = { defineConfig: DEFINE_CONFIG, sanitizeConfig: SANITIZE };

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
  for (const [name, { by, body }] of Object.entries(CONFIGS)) {
    const dir = join(ROOT, name);
    mkdirSync(dir);
    writeFileSync(
      join(dir, "nextly.config.ts"),
      `import { ${by} } from ${JSON.stringify(SOURCES[by])};\n` +
        `export default ${by}(${body});\n`
    );
  }
  const script = join(ROOT, "load.mts");
  writeFileSync(
    script,
    `import { clearConfigCache, loadConfig } from ${JSON.stringify(pathToFileURL(LOADER).href)};\n` +
      "const out = {};\n" +
      `for (const name of ${JSON.stringify(Object.keys(CONFIGS))}) {\n` +
      "  clearConfigCache();\n" +
      "  try {\n" +
      `    const { config } = await loadConfig({ cwd: ${JSON.stringify(ROOT)} + "/" + name });\n` +
      "    out[name] = { auditRetention: config.auditRetention, webhookRetention: config.webhookRetention, webhookAuditEnabled: config.webhookAuditEnabled };\n" +
      "  } catch (error) {\n" +
      "    out[name] = { refused: String(error?.logContext?.reason ?? error?.code), why: String(error?.cause?.message ?? error?.logContext?.cause ?? error?.message) };\n" +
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

  it("keeps custom webhook windows", () => {
    expect(loaded().webhookWindows.webhookRetention).toMatchObject({
      eventsMaxAgeMs: 365 * DAY,
      deliveriesMaxAgeMs: 60 * DAY,
    });
  }, 180_000);

  it("validates an export the bare sanitizer made, and refuses an invalid one", () => {
    // Refused by validation, naming what is wrong, and not by anything else
    // about loading the file.
    expect(loaded().sanitizedNotValidated).toMatchObject({
      why: expect.stringContaining("localization.defaultLocale 'fr'"),
    });
  }, 180_000);

  it("keeps webhook retention off, and the audit seam on", () => {
    expect(loaded().webhooksOff).toMatchObject({
      webhookRetention: null,
      webhookAuditEnabled: true,
    });
  }, 180_000);
});
