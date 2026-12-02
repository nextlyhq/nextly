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
 * written), then run by a plain `node` with no loader hooks. The unit run has
 * no `dist` of this package, so this bundle stands in for it. Each file runs
 * in two places:
 *
 * - inside this package, against the installed Next.js. Outside a request
 *   Next's own functions refuse to run, and reaching that refusal rather than a
 *   module that could not be found shows the real `next/headers` resolved;
 * - beside a stand-in `next` laid out as the real one is (no `exports`, each
 *   entry a file at the package root), whose draft mode is on. Only code that
 *   reaches `next/headers` the way Node resolves it gets that answer: a draft
 *   check that failed to load it and fell back to "no" cannot pass.
 */
import { spawnSync } from "node:child_process";
import {
  copyFileSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
  writeFileSync,
} from "node:fs";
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

/**
 * A stand-in `next`, by file: a package with no `exports`, as `next` has, whose
 * request helpers answer as Next does inside a draft-mode request. CommonJS,
 * as Next's own entries are.
 */
const STAND_IN_NEXT: Record<string, string> = {
  "package.json": JSON.stringify({ name: "next", version: "0.0.0-stand-in" }),
  "headers.js": [
    "exports.draftMode = async () => ({ isEnabled: true, from: 'stand-in' });",
    "exports.cookies = async () => ({ from: 'stand-in', get: () => undefined });",
  ].join("\n"),
  "navigation.js": "exports.unstable_rethrow = () => undefined;",
  "dist/client/components/navigation.react-server.js":
    "exports.unstable_rethrow = () => undefined;",
};

/** What calling one export under plain Node gave. */
type Outcome =
  | { ok: true; value: unknown }
  | { ok: false; code: string | undefined; message: string };

/** Imports `file` in a fresh `node` and calls its export `name`. */
const PROBE = `
const [file, name] = process.argv.slice(1);
const mod = await import(file);
try {
  const value = await mod[name]();
  console.log(JSON.stringify({ ok: true, value }));
} catch (error) {
  console.log(JSON.stringify({
    ok: false,
    code: error?.code,
    message: String(error?.message ?? error).split("\\n")[0],
  }));
}
`;

let outDir = "";
/** Where the built files sit beside the stand-in `next`. */
let standInDir = "";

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

  // Each built file names only packages, so a copy runs anywhere below this
  // package; the nearest `node_modules/next` is the one it reaches.
  standInDir = join(outDir, "stand-in");
  for (const [file, text] of Object.entries(STAND_IN_NEXT)) {
    const path = join(standInDir, "node_modules", "next", file);
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, text);
  }
  for (const entry of Object.keys(ENTRIES)) {
    copyFileSync(
      join(outDir, `${entry}.mjs`),
      join(standInDir, `${entry}.mjs`)
    );
  }
}, 60_000);

afterAll(() => {
  if (outDir) rmSync(outDir, { recursive: true, force: true });
});

function callUnderNode(
  dir: string,
  entry: keyof typeof ENTRIES,
  name: string
): Outcome {
  const file = pathToFileURL(join(dir, `${entry}.mjs`)).href;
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
  describe("against the installed Next.js, outside a request", () => {
    it("answers that the request is not in draft mode", () => {
      expect(callUnderNode(outDir, "draft-mode", "isDraftModeRequest")).toEqual(
        { ok: true, value: false }
      );
    });

    it("reaches Next's draftMode for the preview route", () => {
      expectNextRanOutsideARequest(
        callUnderNode(outDir, "preview-route-defaults", "defaultDraftMode")
      );
    });

    it("reaches Next's cookies for the draft gate", () => {
      expectNextRanOutsideARequest(
        callUnderNode(outDir, "preview-route-defaults", "defaultCookies")
      );
    });
  });

  describe("against a next laid out as the real one, in draft mode", () => {
    it("reads draft mode from next/headers", () => {
      expect(
        callUnderNode(standInDir, "draft-mode", "isDraftModeRequest")
      ).toEqual({ ok: true, value: true });
    });

    it("hands the preview route next/headers' draftMode", () => {
      expect(
        callUnderNode(standInDir, "preview-route-defaults", "defaultDraftMode")
      ).toEqual({ ok: true, value: { isEnabled: true, from: "stand-in" } });
    });

    it("hands the draft gate next/headers' cookies", () => {
      expect(
        callUnderNode(standInDir, "preview-route-defaults", "defaultCookies")
      ).toEqual({ ok: true, value: { from: "stand-in" } });
    });
  });
});
