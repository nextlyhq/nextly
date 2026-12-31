/**
 * The copy `nextly plugins add` takes before it changes a file, and putting
 * it back: a changed file gets its bytes again, an added one is removed, a
 * removed one comes back, a file added inside a kept folder is removed, and a
 * folder the run made is removed once it is empty again.
 */
import { existsSync } from "node:fs";
import {
  mkdir,
  mkdtemp,
  readFile,
  rm,
  symlink,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { takeFileSnapshot } from "./file-snapshot";

describe("takeFileSnapshot", () => {
  let root: string;

  beforeEach(async () => {
    root = await mkdtemp(join(tmpdir(), "nextly-file-snapshot-"));
    await writeFile(join(root, "package.json"), '{"name":"site"}\n');
    await writeFile(join(root, "pnpm-lock.yaml"), "lockfileVersion: '9.0'\n");
    await mkdir(join(root, "src/types/generated"), { recursive: true });
    await writeFile(join(root, "src/types/generated/nextly-types.ts"), "a\n");
  });

  afterEach(async () => {
    await rm(root, { recursive: true, force: true });
  });

  const read = (path: string) => readFile(join(root, path), "utf8");

  it("puts back a changed file, removes an added one and brings back a removed one", async () => {
    const snapshot = await takeFileSnapshot(root, {
      files: ["package.json", "pnpm-lock.yaml", ".env.local"],
    });
    await writeFile(join(root, "package.json"), '{"name":"changed"}\n');
    await writeFile(join(root, ".env.local"), "ADDED=1\n");
    await rm(join(root, "pnpm-lock.yaml"));

    expect(await snapshot.changed()).toEqual([
      ".env.local",
      "package.json",
      "pnpm-lock.yaml",
    ]);
    expect((await snapshot.restore()).sort()).toEqual([
      ".env.local",
      "package.json",
      "pnpm-lock.yaml",
    ]);

    expect(await read("package.json")).toBe('{"name":"site"}\n');
    expect(await read("pnpm-lock.yaml")).toBe("lockfileVersion: '9.0'\n");
    expect(existsSync(join(root, ".env.local"))).toBe(false);
    expect(await snapshot.changed()).toEqual([]);
  });

  it("removes a file added inside a kept folder, and puts back one changed there", async () => {
    const snapshot = await takeFileSnapshot(root, {
      files: [],
      folders: ["src/types/generated"],
    });
    await writeFile(join(root, "src/types/generated/nextly-types.ts"), "b\n");
    await writeFile(join(root, "src/types/generated/block-manifest.ts"), "x\n");

    expect(await snapshot.restore()).toEqual([
      "src/types/generated/block-manifest.ts",
      "src/types/generated/nextly-types.ts",
    ]);
    expect(await read("src/types/generated/nextly-types.ts")).toBe("a\n");
    expect(
      existsSync(join(root, "src/types/generated/block-manifest.ts"))
    ).toBe(false);
  });

  it("removes the folders the run made once they are empty again", async () => {
    const snapshot = await takeFileSnapshot(root, {
      files: ["app/notes/page.tsx"],
      folders: ["src/generated"],
    });
    await mkdir(join(root, "app/notes"), { recursive: true });
    await writeFile(join(root, "app/notes/page.tsx"), "page\n");
    await mkdir(join(root, "src/generated"), { recursive: true });
    await writeFile(join(root, "src/generated/types.ts"), "t\n");

    await snapshot.restore();

    expect(existsSync(join(root, "app"))).toBe(false);
    expect(existsSync(join(root, "src/generated"))).toBe(false);
    // A folder that was there before stays.
    expect(existsSync(join(root, "src/types/generated"))).toBe(true);
  });

  it("does not follow a link inside a kept folder", async () => {
    await mkdir(join(root, "elsewhere"), { recursive: true });
    await symlink(
      join(root, "elsewhere"),
      join(root, "src/types/generated/linked"),
      "dir"
    );
    const snapshot = await takeFileSnapshot(root, {
      files: [],
      folders: ["src/types/generated"],
    });
    expect(snapshot.paths).toEqual(["src/types/generated/nextly-types.ts"]);
    expect(await snapshot.restore()).toEqual([]);
  });

  it("changes nothing when nothing changed", async () => {
    const snapshot = await takeFileSnapshot(root, {
      files: ["package.json", "nextly.config.ts"],
      folders: ["src/types/generated"],
    });
    expect(await snapshot.restore()).toEqual([]);
    expect(await read("package.json")).toBe('{"name":"site"}\n');
  });
});
