import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import { afterEach, describe, expect, it } from "vitest";

import { findingsFor, PUBLISHED_DIR, run } from "./check-archive-schemas.mjs";

/**
 * The archive format's published schemas are checked against the schemas the code uses. The
 * real repository passing is the control that shows the check is not simply always red; each
 * failing case starts from the real schemas, changes one thing in a copy of the published
 * folder, and asserts the finding names that thing.
 */

const REPO_ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");

let scratch;

afterEach(() => {
  if (scratch) rmSync(scratch, { recursive: true, force: true });
  scratch = undefined;
});

/** A copy of the repository's published folder in a scratch root, and a loader of the real schemas. */
async function copyOfPublished() {
  const real = await run({ repoRoot: REPO_ROOT, write: false });
  expect(real.code).toBe(0);
  scratch = mkdtempSync(join(tmpdir(), "archive-schemas-"));
  const dir = join(scratch, PUBLISHED_DIR);
  mkdirSync(dir, { recursive: true });
  const { loadSchemas } = await import("./check-archive-schemas.mjs");
  const expected = await loadSchemas(REPO_ROOT);
  for (const [name, text] of Object.entries(expected)) {
    writeFileSync(join(dir, name), text);
  }
  return { dir, load: () => Promise.resolve(expected) };
}

describe("the real published schemas", () => {
  it("match the code", async () => {
    const result = await run({ repoRoot: REPO_ROOT, write: false });
    expect(result.lines.join("\n")).toMatch(/match the code/);
    expect(result.code).toBe(0);
  });
});

describe("a published schema that differs", () => {
  it("is named", async () => {
    const { dir, load } = await copyOfPublished();
    const file = join(dir, "manifest.schema.json");
    writeFileSync(
      file,
      readFileSync(file, "utf-8").replace('"format"', '"formats"')
    );
    const result = await run({ repoRoot: scratch, write: false, load });
    expect(result.code).toBe(1);
    expect(result.lines.join("\n")).toContain(
      `${PUBLISHED_DIR}/manifest.schema.json differs from the schema the code uses`
    );
  });

  it("is written from the code with --write", async () => {
    const { dir, load } = await copyOfPublished();
    const file = join(dir, "entry.schema.json");
    const before = readFileSync(file, "utf-8");
    writeFileSync(file, "{}\n");
    const written = await run({ repoRoot: scratch, write: true, load });
    expect(written.code).toBe(0);
    expect(readFileSync(file, "utf-8")).toBe(before);
    expect((await run({ repoRoot: scratch, write: false, load })).code).toBe(0);
  });
});

describe("a published folder out of step with the code", () => {
  it("names a schema the code defines and the folder lacks", () => {
    expect(findingsFor({ "manifest.schema.json": "{}" }, {})).toEqual([
      expect.stringContaining(
        `${PUBLISHED_DIR}/manifest.schema.json is missing`
      ),
    ]);
  });

  it("names a published schema the code does not define", () => {
    expect(findingsFor({}, { "users.schema.json": "{}" })).toEqual([
      expect.stringContaining(
        `${PUBLISHED_DIR}/users.schema.json is published, but the code defines no such schema`
      ),
    ]);
  });
});

describe("schemas that cannot be read", () => {
  it("are no verdict on the published files", async () => {
    const result = await run({
      repoRoot: REPO_ROOT,
      write: false,
      load: () => Promise.reject(new Error("no such module")),
    });
    expect(result.code).toBe(2);
    expect(result.lines.join("\n")).toContain("not a verdict");
  });
});
