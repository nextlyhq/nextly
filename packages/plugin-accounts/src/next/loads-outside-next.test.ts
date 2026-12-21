/**
 * `@nextlyhq/plugin-accounts/next` loaded where Next.js's bundler is not: by
 * Node's own ESM loader, as `next.config` (which calls `linkPageHeaders`), a
 * script or a site's own tests load it.
 *
 * `next` declares no `exports`, so Node finds a subpath of it only by its
 * file name: a module-level `import ... from "next/headers"` that Next's
 * bundler resolves fails under Node with `ERR_MODULE_NOT_FOUND`, and the
 * whole entry with it, `linkPageHeaders` included.
 *
 * The package is built with its real `tsdown.config.ts` into a scratch
 * `node_modules` beside a copy of its `package.json`, and the entry is
 * imported by name in a separate `node` with no loader hooks. Package tests
 * run after their dependencies' builds but not their own, which is why the
 * test builds instead of reading `dist`. The scratch folder sits inside this
 * package, so the built files reach the installed Next.js and the plugin's
 * own dependencies as a site's would.
 */
import { execFileSync } from "node:child_process";
import {
  copyFileSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { build } from "tsdown";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { linkPageHeaders } from "./link-page";

const packageRoot = resolve(dirname(fileURLToPath(import.meta.url)), "../..");

let scratch = "";

beforeAll(async () => {
  // In the package's `.turbo`, which git and every scan of the tree ignore.
  const parent = join(packageRoot, ".turbo");
  mkdirSync(parent, { recursive: true });
  scratch = mkdtempSync(join(parent, "loads-outside-next-"));
  // A consumer package of its own: inside this package's folder, Node would
  // otherwise resolve `@nextlyhq/plugin-accounts` to the package itself (a
  // package may import itself by name) and read the real `dist` instead.
  writeFileSync(
    join(scratch, "package.json"),
    JSON.stringify({
      name: "loads-outside-next-consumer",
      private: true,
      type: "module",
    })
  );
  const installed = join(
    scratch,
    "node_modules",
    "@nextlyhq",
    "plugin-accounts"
  );
  mkdirSync(installed, { recursive: true });
  copyFileSync(
    join(packageRoot, "package.json"),
    join(installed, "package.json")
  );
  await build({
    config: join(packageRoot, "tsdown.config.ts"),
    cwd: packageRoot,
    outDir: join(installed, "dist"),
    logLevel: "silent",
  });
}, 120_000);

afterAll(() => {
  if (scratch) rmSync(scratch, { recursive: true, force: true });
});

/** Runs an ES module snippet in a separate `node`, from the scratch consumer. */
function runInConsumer(code: string): string {
  return execFileSync(process.execPath, ["--input-type=module", "-e", code], {
    cwd: scratch,
    encoding: "utf8",
    timeout: 60_000,
  });
}

describe("the Next.js entry outside Next.js's bundler", () => {
  it("loads under Node's own loader, and next.config's linkPageHeaders answers", () => {
    const out = runInConsumer(`
      const entry = await import("@nextlyhq/plugin-accounts/next");
      console.log(JSON.stringify({
        actions: typeof entry.signInAction,
        account: typeof entry.currentAccount,
        headers: entry.linkPageHeaders({ origin: "https://shop.example.com" })[0],
      }));
    `);

    expect(JSON.parse(out.trim().split("\n").at(-1) ?? "")).toEqual({
      actions: "function",
      account: "function",
      // The source's own answer, so the built entry is held to what the
      // module gives rather than to a copy of its page paths.
      headers: linkPageHeaders({ origin: "https://shop.example.com" })[0],
    });
  });
});
