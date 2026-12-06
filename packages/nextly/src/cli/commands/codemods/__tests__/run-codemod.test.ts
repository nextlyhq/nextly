/**
 * `nextly codemods run` over a project's folders: which files it reads, that a
 * dry run writes nothing, and what it reports.
 *
 * What separates it from a plausible broken run:
 * - a dry run that writes (the file is compared byte for byte after it);
 * - a walk that reads a package's build output, or one that skips an app's own
 *   folder that happens to be named `build`;
 * - a report naming files by absolute path, or leaving out a call left for hand.
 */
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import type { Command } from "commander";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { runCodemodAction } from "../run-codemod";

const TRUSTED_READ =
  'import { nextly } from "nextly";\nexport const a = () => nextly.find({ collection: "a" });\n';
const LEFT_FOR_HAND =
  "export const b = (ctx, opts) => ctx.services.collections.listEntries('a', {}, opts);\n";

let root = "";

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "codemod-run-"));
});

afterEach(async () => {
  vi.restoreAllMocks();
  await rm(root, { recursive: true, force: true });
});

/** Write `files` under the project folder, by their paths in it. */
async function project(files: Record<string, string>): Promise<void> {
  for (const [path, text] of Object.entries(files)) {
    await mkdir(join(root, path, ".."), { recursive: true });
    await writeFile(join(root, path), text, "utf8");
  }
}

/** Run the codemod, returning what it printed. */
async function run(
  options: {
    dryRun?: boolean;
    json?: boolean;
  },
  paths: string[] = []
): Promise<string> {
  const printed: string[] = [];
  vi.spyOn(console, "log").mockImplementation((...parts: unknown[]) => {
    printed.push(parts.map(String).join(" "));
  });
  vi.spyOn(process.stdout, "write").mockImplementation(chunk => {
    printed.push(String(chunk));
    return true;
  });
  const cmd = { optsWithGlobals: () => ({ cwd: root }) } as unknown as Command;
  await runCodemodAction("checked-server-calls", paths, options, cmd);
  return printed.join("\n");
}

describe("nextly codemods run", () => {
  it("reads an app's own build folder, and skips a package's build output and node_modules", async () => {
    await project({
      "package.json": "{}",
      "app/build/page.ts": TRUSTED_READ,
      "build/out.js": TRUSTED_READ,
      "coverage/x.js": TRUSTED_READ,
      "node_modules/pkg/index.js": TRUSTED_READ,
      "dist/index.js": TRUSTED_READ,
    });
    const report = JSON.parse(await run({ dryRun: true, json: true })) as {
      filesRead: number;
      files: { path: string }[];
    };
    expect(report.files.map(file => file.path)).toEqual(["app/build/page.ts"]);
    expect(report.filesRead).toBe(1);
  });

  it("writes nothing on a dry run, and says what it would change and what it leaves", async () => {
    await project({ "src/a.ts": TRUSTED_READ, "src/b.ts": LEFT_FOR_HAND });
    const printed = await run({ dryRun: true });
    expect(await readFile(join(root, "src/a.ts"), "utf8")).toBe(TRUSTED_READ);
    expect(printed).toContain("Would edit src/a.ts:2:");
    expect(printed).toContain("Left for you to change by hand: src/b.ts:1:");
    expect(printed).toContain("Dry run: nothing was changed.");
  });

  it.each([
    [
      "by its own name",
      "export const boot = () => requireNextly({ overrideAccess: false });\n",
    ],
    [
      "under an alias imported from Nextly",
      'import { requireNextly as getCms } from "nextly/runtime";\nexport const boot = () => getCms({ overrideAccess: false });\n',
    ],
    [
      "with a comment before its arguments",
      "export const boot = () => requireNextly /* keep callers checked */ ({ overrideAccess: false });\n",
    ],
    [
      "with a type argument",
      "export const boot = () => requireNextly<Config>({ overrideAccess: false });\n",
    ],
    [
      "in a file written without semicolons, before an import",
      'export const boot = () => requireNextly({ overrideAccess: false })\nimport { x } from "y"\n',
    ],
    [
      "on a line after a string holding //",
      'const url = "https://example.com"; export const boot = () => requireNextly({ overrideAccess: false });\n',
    ],
    [
      "through a whole-module import read by a computed member",
      'import * as runtime from "nextly/runtime";\nexport const boot = () => runtime["requireNextly"]({ overrideAccess: false });\n',
    ],
    [
      "through a whole-module import handed on",
      'import * as runtime from "nextly/runtime";\nexport const boot = () => start(runtime);\n',
    ],
    [
      "through a second name for the getter",
      "const get = requireNextly;\nexport const boot = () => get({ overrideAccess: false });\n",
    ],
  ])(
    "lists the shared instance's calls in every file when one file configures it %s",
    async (_how, configuring) => {
      // `requireNextly(config)` sets the default every shared-instance call in
      // the project follows, wherever it is made.
      await project({
        "instrumentation.ts": configuring,
        "app/page.ts": TRUSTED_READ,
      });
      const report = JSON.parse(await run({ dryRun: true, json: true })) as {
        files: {
          path: string;
          rewritten: unknown[];
          unrewritable: { reason: string }[];
        }[];
      };
      const page = report.files.find(file => file.path === "app/page.ts");
      expect(page?.rewritten).toEqual([]);
      expect(page?.unrewritable.map(site => site.reason)).toEqual([
        expect.stringContaining("instrumentation.ts"),
      ]);
    }
  );

  it("reads a file that only imports the getter, or calls it with nothing, as configuring nothing", async () => {
    await project({
      "lib/cms.ts":
        'import { requireNextly } from "nextly/runtime";\nimport * as runtime from "nextly/runtime";\n// requireNextly(config) is never called here.\nconst note = "requireNextly(config)";\nexport const cms = () => requireNextly( /* no defaults */ );\nexport const again = () => runtime.requireNextly();\nexport const other = () => runtime.getNextly();\n',
      "app/page.ts": TRUSTED_READ,
    });
    const report = JSON.parse(await run({ dryRun: true, json: true })) as {
      files: { path: string; rewritten: unknown[] }[];
    };
    const page = report.files.find(file => file.path === "app/page.ts");
    expect(page?.rewritten).toHaveLength(1);
  });

  it("finds the file that configures the shared instance anywhere in the project, when only some paths are rewritten", async () => {
    // A boot file outside the paths named still sets the default the shared
    // instance's calls follow: trust given to them would make calls that ran
    // checked trusted. Folders a build writes are still not read: sorted,
    // `node_modules` comes before `server`, so a scan reading it would name it.
    await project({
      "server/boot.ts":
        "export const boot = () => requireNextly({ overrideAccess: false });\n",
      "node_modules/lib/index.js":
        "export const x = () => requireNextly({ overrideAccess: false });\n",
      "app/page.ts": TRUSTED_READ,
    });
    const report = JSON.parse(
      await run({ dryRun: true, json: true }, ["app"])
    ) as {
      files: {
        path: string;
        rewritten: unknown[];
        unrewritable: { reason: string }[];
      }[];
    };
    expect(report.files.map(file => file.path)).toEqual(["app/page.ts"]);
    const [page] = report.files;
    expect(page?.rewritten).toEqual([]);
    expect(page?.unrewritable.map(site => site.reason)).toEqual([
      expect.stringContaining("server/boot.ts"),
    ]);
  });

  it("rewrites on a real run, and lists the call it could not", async () => {
    await project({ "src/a.ts": TRUSTED_READ, "src/b.ts": LEFT_FOR_HAND });
    const report = JSON.parse(await run({ json: true })) as {
      dryRun: boolean;
      files: { path: string; unrewritable: unknown[] }[];
    };
    expect(await readFile(join(root, "src/a.ts"), "utf8")).toContain(
      "overrideAccess: true"
    );
    expect(await readFile(join(root, "src/b.ts"), "utf8")).toBe(LEFT_FOR_HAND);
    expect(report.dryRun).toBe(false);
    expect(
      report.files.find(file => file.path === "src/b.ts")?.unrewritable
    ).toHaveLength(1);
  });
});
