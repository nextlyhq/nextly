/**
 * A project whose `nextly.config.ts` exports `defineConfig(...)`, as every
 * app's does, for the tests that load it through the real config loader: the
 * CLI run as a shell runs it (`run-nextly`), or the loader in a process of
 * its own (`bootedWebhookRetention`). Nothing about the configuration is
 * mocked.
 *
 * `defineConfig` is imported from this package's source by path, so no build
 * is needed. The project sits under this package's `node_modules`, which
 * nothing tracks, so the bundled file's own imports resolve against this
 * package's dependencies, as an app's resolve against its own.
 */
import { spawn } from "node:child_process";
import { mkdirSync, mkdtempSync, realpathSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

/** This package's root. */
const PACKAGE = fileURLToPath(new URL("../../../../", import.meta.url));

const DEFINE_CONFIG = join(
  PACKAGE,
  "src",
  "collections",
  "config",
  "define-config.ts"
);
const LOADER = join(PACKAGE, "src", "cli", "utils", "config-loader.ts");
const SERVICE_CONFIG = join(PACKAGE, "src", "init", "build-service-config.ts");

/** The TypeScript loader, by its file, as `run-nextly` hands it to Node. */
const TSX = pathToFileURL(
  join(
    dirname(createRequire(import.meta.url).resolve("tsx/package.json")),
    "dist/loader.mjs"
  )
).href;

/**
 * A new project folder whose configuration file is
 * `export default defineConfig(<body>)`. The caller removes it.
 */
export function definedConfigProject(body: string): string {
  const parent = join(PACKAGE, "node_modules", ".cache");
  mkdirSync(parent, { recursive: true });
  const dir = realpathSync(mkdtempSync(join(parent, "defined-config-")));
  writeFileSync(
    join(dir, "nextly.config.ts"),
    `import { defineConfig } from ${JSON.stringify(DEFINE_CONFIG)};\n` +
      `export default defineConfig(${body});\n`
  );
  return dir;
}

/**
 * For each project, the webhook retention a command's own start of the
 * runtime hands `registerServices`: the configuration `loadConfig` read, as
 * the app wrote it, through `buildServiceConfig`, as `nextly media` and the
 * plugin hooks start it.
 *
 * In a process of its own: the loader imports the compiled file with a
 * dynamic `import()` that Vitest's module runner does not serve.
 */
export function bootedWebhookRetention<Name extends string>(
  projects: Record<Name, string>
): Promise<Record<Name, unknown>> {
  const script =
    `import { clearConfigCache, loadConfig } from ${JSON.stringify(pathToFileURL(LOADER).href)};\n` +
    `import { buildServiceConfig } from ${JSON.stringify(pathToFileURL(SERVICE_CONFIG).href)};\n` +
    "const out = {};\n" +
    `for (const [name, cwd] of Object.entries(${JSON.stringify(projects)})) {\n` +
    "  clearConfigCache();\n" +
    "  const { appConfig } = await loadConfig({ cwd });\n" +
    "  const booted = buildServiceConfig({\n" +
    "    config: { ...appConfig, db: { ...appConfig.db, runMigrationsOnBoot: false } },\n" +
    "  });\n" +
    "  out[name] = booted.webhookRetention ?? null;\n" +
    "}\n" +
    'process.stdout.write("RESULT " + JSON.stringify(out) + "\\n");\n';
  return new Promise((settle, fail) => {
    const child = spawn(
      process.execPath,
      ["--import", TSX, "--input-type=module", "--eval", script],
      { cwd: PACKAGE, timeout: 120_000 }
    );
    let stdout = "";
    let stderr = "";
    child.stdout.setEncoding("utf8").on("data", chunk => (stdout += chunk));
    child.stderr.setEncoding("utf8").on("data", chunk => (stderr += chunk));
    child.on("error", fail);
    child.on("close", () => {
      const line = stdout.split("\n").find(each => each.startsWith("RESULT "));
      if (line === undefined) {
        fail(new Error(`the loader printed no result:\n${stdout}${stderr}`));
        return;
      }
      settle(JSON.parse(line.slice("RESULT ".length)));
    });
  });
}
