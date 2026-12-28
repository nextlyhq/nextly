/**
 * Whether a run's environment files came from another folder than the
 * project: the same folder reached through a link is the same folder, and a
 * folder that is really another one still counts as another.
 *
 * What would separate a correct answer from a broken one: a comparison of
 * the paths as written, which takes a folder and a link to it for two.
 */
import { mkdir, mkdtemp, realpath, rm, symlink } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { environmentReadElsewhere } from "./environment-elsewhere";

const read = vi.hoisted(() => ({ folder: undefined as string | undefined }));

vi.mock("../../environment", async () => ({
  ...(await vi.importActual<typeof import("../../environment")>(
    "../../environment"
  )),
  environmentFolder: () => read.folder,
}));

let root: string;

beforeEach(async () => {
  // By its real path, so the link below is the only way the two differ.
  root = await realpath(await mkdtemp(join(tmpdir(), "nextly-env-elsewhere-")));
  await mkdir(join(root, "project"));
  await mkdir(join(root, "other"));
  read.folder = undefined;
});

afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});

describe.skipIf(process.platform === "win32")(
  "the environment's folder against the project's",
  () => {
    it("is the same folder where one reaches it through a link", async () => {
      await symlink(join(root, "project"), join(root, "linked"), "dir");
      read.folder = join(root, "project");
      expect(environmentReadElsewhere(join(root, "linked"))).toBeUndefined();
      read.folder = join(root, "linked");
      expect(environmentReadElsewhere(join(root, "project"))).toBeUndefined();
    });

    it("is another folder where it really is one", () => {
      read.folder = join(root, "other");
      expect(environmentReadElsewhere(join(root, "project"))).toBe(
        join(root, "other")
      );
    });

    it("compares the paths as written where one is not there", () => {
      read.folder = join(root, "gone");
      expect(environmentReadElsewhere(join(root, "project"))).toBe(
        join(root, "gone")
      );
      read.folder = join(root, "project", ".");
      expect(environmentReadElsewhere(join(root, "project"))).toBeUndefined();
    });

    it("answers nothing where no environment was loaded", () => {
      expect(environmentReadElsewhere(join(root, "project"))).toBeUndefined();
    });
  }
);
