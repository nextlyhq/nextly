/**
 * The Blog template was removed. Asking for it (`-t blog`, `--template blog`)
 * stops the run before anything is written, says so, points to the guide for
 * writing a front end in code and to `--start website`, and exits with 2, the
 * code for a refused run. A direct `createNextly` call asking for it is
 * refused the same way.
 */
import { mkdir, readdir, writeFile } from "node:fs/promises";
import path from "node:path";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { createNextly } from "../create-nextly";
import type { CreateNextlyOptions } from "../types";

import { ui } from "./clack-recorder";
import { documentOf, run } from "./flags-harness";
import { makeWorkdir, removeWorkdir } from "./scaffold-harness";

vi.mock("@clack/prompts", async () =>
  (await import("./clack-recorder")).clack()
);
vi.mock("@nextlyhq/telemetry", async () => {
  const stub = await (await import("./clack-recorder")).telemetry();
  return { ...stub, openToolsUsage: vi.fn(stub.openToolsUsage) };
});

const telemetry = await import("@nextlyhq/telemetry");

const GUIDE = "https://nextlyhq.com/docs/guides/build-your-front-end-in-code";

let dir: string;
let work: string;

/** Every folder and file under `root`, relative to it. */
async function listing(root: string): Promise<string[]> {
  return (await readdir(root, { recursive: true })).map(String).sort();
}

beforeEach(async () => {
  dir = await makeWorkdir("nextly-no-blog-");
  work = path.join(dir, "work");
  await mkdir(work);
  ui.reset();
  vi.mocked(telemetry.openToolsUsage).mockClear();
});
afterEach(async () => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  await removeWorkdir(dir);
});

/** What a refusal of the Blog says, wherever it is said. */
function expectBlogRefusal(said: string): void {
  expect(said).toContain("The Blog template was removed");
  expect(said).toContain("Build your front end in code");
  expect(said).toContain(GUIDE);
  expect(said).toContain("--start website");
  expect(said).toContain("Nothing was written");
}

describe("-t blog and --template blog", () => {
  for (const flag of ["-t", "--template"]) {
    it(`${flag} blog stops with exit 2, says why and where to go, and writes nothing`, async () => {
      const before = await listing(work);
      const result = await run(["my-blog", flag, "blog", "--yes"], {
        cwd: work,
      });

      expect(result.code).toBe(2);
      expectBlogRefusal(result.stderr);
      expect(await listing(work)).toEqual(before);
      // Refused before usage data starts: nothing is sent for it.
      expect(telemetry.openToolsUsage).not.toHaveBeenCalled();
      expect(ui.asked).toEqual([]);
    });
  }

  it("is refused on a terminal too, before any question", async () => {
    const result = await run(["my-blog", "-t", "blog"], {
      cwd: work,
      tty: true,
    });

    expect(result.code).toBe(2);
    expectBlogRefusal(result.stderr);
    expect(ui.asked).toEqual([]);
    expect(await readdir(work)).toEqual([]);
  });

  it("is refused whatever else is given, --start among it", async () => {
    const result = await run(
      ["my-blog", "-t", "blog", "--start", "blank", "--db", "sqlite"],
      { cwd: work }
    );

    expect(result.code).toBe(2);
    expectBlogRefusal(result.stderr);
    expect(await readdir(work)).toEqual([]);
  });

  it("is the JSON document's error under --json, with exit code 2", async () => {
    const result = await run(["my-blog", "-t", "blog", "--json"], {
      cwd: work,
    });

    expect(result.code).toBe(2);
    const document = documentOf(result);
    expect(document.ok).toBe(false);
    expect(document.exitCode).toBe(2);
    expect(document.result).toBeNull();
    expect(document.errors).toHaveLength(1);
    expect(document.errors[0]?.code).toBe("removed-choice");
    expectBlogRefusal(document.errors[0]?.message ?? "");
    expect(await readdir(work)).toEqual([]);
  });

  it("is refused inside an existing Next.js app, which is left as it was", async () => {
    await writeFile(
      path.join(work, "package.json"),
      JSON.stringify({ name: "my-app", dependencies: { next: "16.2.0" } })
    );
    await mkdir(path.join(work, "src", "app"), { recursive: true });
    await writeFile(
      path.join(work, "src", "app", "page.tsx"),
      "export default function Page() { return null; }\n"
    );
    const before = await listing(work);

    for (const args of [
      [".", "-t", "blog", "--yes"],
      ["-t", "blog", "--yes"],
    ]) {
      const result = await run(args, { cwd: work });
      expect(result.code).toBe(2);
      expectBlogRefusal(result.stderr);
    }
    expect(await listing(work)).toEqual(before);
  });
});

describe("createNextly", () => {
  it("refuses the Blog for a direct call too, writing nothing", async () => {
    vi.spyOn(process, "exit").mockImplementation(code => {
      throw new Error(`process.exit(${String(code)})`);
    });
    // A caller on JavaScript, or one built against an older release's types.
    const options = {
      cwd: work,
      projectType: "blog",
      projectNameFromArg: "my-blog",
      defaults: true,
      interactive: false,
    } as unknown as CreateNextlyOptions;

    await expect(createNextly(options)).rejects.toThrow("process.exit(2)");
    expectBlogRefusal(ui.out.join("\n"));
    expect(await readdir(work)).toEqual([]);
  });
});
