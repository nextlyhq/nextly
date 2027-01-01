/**
 * Runs code against this package's SOURCE modules in a Node process of its
 * own, for tests of how the blocks engine is loaded: a process the test
 * runner has loaded nothing into, started with `require(esm)` on or off.
 *
 * The source's relative imports carry no extension, so a resolve hook adds
 * `.ts` to those made from this package's source, and Node transforms their
 * types. A load hook records every module loaded, by URL, as `loaded`, and
 * every process warning is recorded, by name and message, as `warnings`:
 * `--no-warnings` keeps them off stderr, where the type transform's own
 * warning would be, and leaves them to the `warning` event.
 *
 * @module shared/lib/__tests__/blocks-engine-in-child
 */
import { spawnSync } from "node:child_process";
import { resolve } from "node:path";

/** This package's `src` folder. */
const SOURCE = resolve(import.meta.dirname, "../../..");

/**
 * Runs `body` in a child Node. `body` reads `src(path)` for a source
 * module's URL, `loaded` and `warnings` as above, and the environment, and
 * writes its answer to `out`, which already holds whether `require(esm)` is
 * on there (`requireModule`).
 */
export function inChild(
  body: string,
  {
    requireEsm,
    env = {},
  }: { requireEsm: "on" | "off"; env?: Record<string, string> }
): Record<string, unknown> {
  const script = `
    import { registerHooks } from "node:module";
    import { pathToFileURL } from "node:url";
    const loaded = [];
    const warnings = [];
    process.on("warning", warning => {
      warnings.push(warning.name + ": " + warning.message);
    });
    const SOURCE = process.env.ENGINE_SOURCE;
    registerHooks({
      resolve(specifier, context, nextResolve) {
        if (
          context.parentURL?.startsWith(pathToFileURL(SOURCE).href) &&
          /^\\.\\.?\\//.test(specifier) &&
          !/\\.[cm]?[jt]s$/.test(specifier)
        ) {
          try {
            return nextResolve(specifier + ".ts", context);
          } catch {
            return nextResolve(specifier + "/index.ts", context);
          }
        }
        return nextResolve(specifier, context);
      },
      load(url, context, nextLoad) {
        loaded.push(url);
        return nextLoad(url, context);
      },
    });
    const src = path => pathToFileURL(SOURCE + "/" + path).href;
    const out = { requireModule: process.features.require_module };
    ${body}
    process.stdout.write(JSON.stringify(out));
  `;
  const run = spawnSync(
    process.execPath,
    [
      ...(requireEsm === "off" ? ["--no-experimental-require-module"] : []),
      "--experimental-transform-types",
      "--no-warnings",
      "--input-type=module",
      "-e",
      script,
    ],
    {
      cwd: resolve(SOURCE, ".."),
      env: { ...process.env, ...env, ENGINE_SOURCE: SOURCE, NODE_OPTIONS: "" },
      encoding: "utf8",
      timeout: 60_000,
    }
  );
  if (run.status !== 0) {
    throw new Error(`child exited ${run.status}:\n${run.stderr}`);
  }
  return JSON.parse(run.stdout) as Record<string, unknown>;
}
