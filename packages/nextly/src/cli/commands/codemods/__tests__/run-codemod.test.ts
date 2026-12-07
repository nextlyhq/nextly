/**
 * `nextly codemods run` over a project's folders: which files it reads, that
 * it writes nothing, and what it reports.
 *
 * What separates it from a plausible broken run:
 * - a run that writes (every file is compared byte for byte after it);
 * - a walk that reads a package's build output, or one that skips an app's own
 *   folder that happens to be named `build`;
 * - a report naming files by absolute path, leaving out a call, its line or
 *   what to do, or counting wrong.
 */
import {
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  rm,
  stat,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import type { Command } from "commander";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  DIRECT_EDIT,
  REPORT_BOUNDS,
  SERVICE_EDIT,
} from "../checked-server-calls";
import { runCodemodAction } from "../run-codemod";

const SHARED_READ =
  'import { nextly } from "nextly";\nexport const a = () => nextly.find({ collection: "a" });\n';
const SERVICE_CALL =
  "export const b = (ctx, opts) => ctx.services.collections.listEntries('a', {}, opts);\n";
const HOOK =
  'export const hook = async ({ req }) => {\n  await req.nextly.create({ collection: "logs", data: {} });\n};\n';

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

/** Every file under the project folder, by its path, with its text and when it was last written. */
async function snapshot(): Promise<
  Record<string, { text: string; mtime: number }>
> {
  const files: Record<string, { text: string; mtime: number }> = {};
  const read = async (dir: string): Promise<void> => {
    for (const entry of await readdir(dir, { withFileTypes: true })) {
      const path = join(dir, entry.name);
      if (entry.isDirectory()) await read(path);
      else {
        files[path.slice(root.length + 1)] = {
          text: await readFile(path, "utf8"),
          mtime: (await stat(path)).mtimeMs,
        };
      }
    }
  };
  await read(root);
  return files;
}

/** Run the report, returning what it printed. */
async function run(
  options: { json?: boolean },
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

/** The JSON a run prints. */
interface JsonReport {
  codemod: string;
  filesRead: number;
  found: number;
  files: {
    path: string;
    calls: { line: number; call: string; edit: string }[];
  }[];
  unreadable: { path: string }[];
  bounds: string;
}

describe("nextly codemods run", () => {
  it("reads an app's own build folder, and skips a package's build output and node_modules", async () => {
    await project({
      "package.json": "{}",
      "app/build/page.ts": SHARED_READ,
      "build/out.js": SHARED_READ,
      "coverage/x.js": SHARED_READ,
      "node_modules/pkg/index.js": SHARED_READ,
      "dist/index.js": SHARED_READ,
    });
    const report = JSON.parse(await run({ json: true })) as JsonReport;
    expect(report.files.map(file => file.path)).toEqual(["app/build/page.ts"]);
    expect(report.filesRead).toBe(1);
  });

  it("reports each call with its file, line, call and what to do, and a count", async () => {
    await project({
      "src/a.ts": SHARED_READ,
      "src/b.ts": SERVICE_CALL,
      "src/hook.ts": HOOK,
      "src/none.ts": "export const c = [1, 2].find(n => n > 1);\n",
    });
    const printed = await run({});
    expect(printed).toContain(
      "Found 3 calls in 3 files that may rely on trusted access"
    );
    expect(printed).toContain("No file was changed");
    // It ends by saying which forms it finds, and what happens to the rest.
    expect(printed.trimEnd().endsWith(REPORT_BOUNDS)).toBe(true);
    expect(printed).toContain(`src/a.ts:2:24  nextly.find: ${DIRECT_EDIT}`);
    expect(printed).toContain(
      `src/b.ts:1:33  ctx.services.collections.listEntries: ${SERVICE_EDIT}`
    );
    // A request's instance is reported, never changed.
    expect(printed).toContain(
      `src/hook.ts:2:9  req.nextly.create: ${DIRECT_EDIT}`
    );
    const report = JSON.parse(await run({ json: true })) as JsonReport;
    expect(report.found).toBe(3);
    expect(
      report.files.map(file => [
        file.path,
        file.calls.map(c => [c.line, c.call]),
      ])
    ).toEqual([
      ["src/a.ts", [[2, "nextly.find"]]],
      ["src/b.ts", [[1, "ctx.services.collections.listEntries"]]],
      ["src/hook.ts", [[2, "req.nextly.create"]]],
    ]);
  });

  it("edits no file, a reported one included", async () => {
    await project({
      "src/a.ts": SHARED_READ,
      "src/b.ts": SERVICE_CALL,
      "src/hook.ts": HOOK,
      "src/broken.ts": "export const = ;\n",
    });
    const before = await snapshot();
    await run({});
    await run({ json: true }, ["src"]);
    expect(await snapshot()).toEqual(before);
  });

  it("says so when it finds nothing, and names a file it could not read", async () => {
    await project({
      "src/none.ts": "export const c = 1;\n",
      "src/broken.ts": "export const = ;\n",
    });
    const printed = await run({});
    expect(printed).toContain(
      "Found no call that may rely on trusted access in 2 files."
    );
    expect(printed).toContain("Could not read 1 file; check them by hand:");
    expect(printed).toContain("src/broken.ts");
    // A clean report is bounded too: it is no promise that nothing relied on
    // the old default.
    expect(printed.trimEnd().endsWith(REPORT_BOUNDS)).toBe(true);
    const report = JSON.parse(await run({ json: true })) as JsonReport;
    expect(report.found).toBe(0);
    expect(report.bounds).toBe(REPORT_BOUNDS);
    expect(report.unreadable.map(file => file.path)).toEqual(["src/broken.ts"]);
  });

  it("reads only the paths named", async () => {
    await project({ "src/a.ts": SHARED_READ, "other/b.ts": SHARED_READ });
    const report = JSON.parse(await run({ json: true }, ["src"])) as JsonReport;
    expect(report.files.map(file => file.path)).toEqual(["src/a.ts"]);
    expect(report.filesRead).toBe(1);
  });
});
