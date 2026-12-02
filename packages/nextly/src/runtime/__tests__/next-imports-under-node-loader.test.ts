/**
 * The preview route's defaults and the draft-mode check, loaded as Node loads
 * nextly in a project that lists it in `serverExternalPackages`.
 *
 * A project made by the installer lists `nextly` there, so Next.js does not
 * bundle it: Node's own ESM loader reads the built files and resolves every
 * `next/*` they name. That loader finds a file only by its exact name, and
 * `next` declares no `exports`, so an `import("next/headers")` that Next's
 * bundler resolves fails under Node with `ERR_MODULE_NOT_FOUND`, and a draft's
 * preview link answered 500.
 *
 * Each module is built with esbuild as the package's own build lays it out (one
 * ESM file, every package left external, so each `next/*` name stays as
 * written) into a folder inside this package, so `next` is found where an
 * installed nextly finds it, and run by a plain `node` with no loader hooks.
 * The unit run has no `dist` of this package, so this bundle stands in for it. Outside a request Next's own functions refuse to run; reaching that
 * refusal, rather than a module that could not be found, is the proof that the
 * import resolved.
 */
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

import { build } from "esbuild";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

const packageDir = join(dirname(fileURLToPath(import.meta.url)), "../../..");

/** The modules under test, by the name each is built to. */
const ENTRIES = {
  "draft-mode": join(packageDir, "src/runtime/routing/draft-mode.ts"),
  "preview-route-defaults": join(
    packageDir,
    "src/runtime/preview/preview-route-defaults.ts"
  ),
};

/** What calling one export under plain Node gave. */
type Outcome = (
  | { ok: true; value: unknown }
  | { ok: false; code: string | undefined; message: string }
) & {
  /** Whether `next/headers` resolves from the built file, as a require does. */
  nextResolves: boolean;
};

/**
 * Imports `file` in a fresh `node` and calls its export `name`. The process
 * runs from this package, so it resolves packages as an installed nextly does.
 */
const PROBE = `
import { createRequire } from "node:module";
const [file, name] = process.argv.slice(1);
let nextResolves = true;
try {
  createRequire(file).resolve("next/headers");
} catch {
  nextResolves = false;
}
const mod = await import(file);
try {
  const value = await mod[name]();
  console.log(JSON.stringify({ ok: true, value, nextResolves }));
} catch (error) {
  console.log(JSON.stringify({
    ok: false,
    code: error?.code,
    message: String(error?.message ?? error).split("\\n")[0],
    nextResolves,
  }));
}
`;

let outDir = "";

beforeAll(async () => {
  const cacheDir = join(packageDir, "node_modules", ".cache");
  mkdirSync(cacheDir, { recursive: true });
  outDir = mkdtempSync(join(cacheDir, "next-imports-under-node-"));
  await build({
    entryPoints: ENTRIES,
    outdir: outDir,
    outExtension: { ".js": ".mjs" },
    bundle: true,
    format: "esm",
    platform: "node",
    packages: "external",
    tsconfig: join(packageDir, "tsconfig.json"),
    logLevel: "silent",
  });
}, 60_000);

afterAll(() => {
  if (outDir) rmSync(outDir, { recursive: true, force: true });
});

function callUnderNode(entry: keyof typeof ENTRIES, name: string): Outcome {
  const file = pathToFileURL(join(outDir, `${entry}.mjs`)).href;
  const run = spawnSync(
    process.execPath,
    ["--input-type=module", "-e", PROBE, file, name],
    { cwd: packageDir, encoding: "utf8", timeout: 30_000 }
  );
  const line = run.stdout.trim().split("\n").at(-1) ?? "";
  if (run.status !== 0 || !line.startsWith("{")) {
    throw new Error(
      `node exited ${run.status} calling ${name}:\n${run.stderr || run.stdout}`
    );
  }
  return JSON.parse(line) as Outcome;
}

/** Next's own refusal outside a request: the module resolved and ran. */
function expectNextRanOutsideARequest(outcome: Outcome): void {
  expect(outcome).toMatchObject({ ok: false });
  if (outcome.ok) return;
  expect(outcome.code).not.toBe("ERR_MODULE_NOT_FOUND");
  expect(outcome.message).toMatch(/outside a request scope/);
}

describe("next/* imports under Node's ESM loader (serverExternalPackages)", () => {
  it("answers whether the request is in draft mode, not a missing module", () => {
    // Next.js must be installed where the file runs: where it is not,
    // isDraftModeRequest answers false as well, and this would prove nothing.
    expect(callUnderNode("draft-mode", "isDraftModeRequest")).toEqual({
      ok: true,
      value: false,
      nextResolves: true,
    });
  });

  it("reaches Next's draftMode for the preview route", () => {
    expectNextRanOutsideARequest(
      callUnderNode("preview-route-defaults", "defaultDraftMode")
    );
  });

  it("reaches Next's cookies for the draft gate", () => {
    expectNextRanOutsideARequest(
      callUnderNode("preview-route-defaults", "defaultCookies")
    );
  });
});
