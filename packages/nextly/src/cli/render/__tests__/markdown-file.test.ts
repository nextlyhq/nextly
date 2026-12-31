/**
 * What is read of a file a flag names, where the file system itself is the trap: a pipe that nobody
 * writes to, a folder put in another's place between the path's judgement and the opening, and a
 * folder of packages in another case.
 *
 * What separates a correct reader from a plausible broken one: one that waits on the pipe never
 * ends, and one that trusts the path it judged reads the file outside the project. Every other
 * refusal is held through the flags, in `operations/core/content/__tests__/views.test.ts`.
 */
import { execFileSync } from "node:child_process";
import {
  mkdirSync,
  mkdtempSync,
  realpathSync,
  renameSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { readMarkdownFile } from "../markdown-file";

/** What somebody does between the judgement of a path and its opening. */
const state = vi.hoisted(() => ({
  beforeOpening: undefined as (() => void) | undefined,
}));

vi.mock("node:fs", async importOriginal => {
  const real = await importOriginal<typeof import("node:fs")>();
  return {
    ...real,
    openSync: (...args: Parameters<typeof real.openSync>) => {
      state.beforeOpening?.();
      return real.openSync(...args);
    },
  };
});

// Pipes and links are made as only a Unix makes them.
describe.skipIf(process.platform === "win32")(
  "a file that a flag names",
  () => {
    let place: string;
    let project: string;

    beforeEach(() => {
      place = realpathSync(
        mkdtempSync(join(tmpdir(), "nextly-markdown-file-"))
      );
      project = join(place, "project");
      mkdirSync(join(project, "texts"), { recursive: true });
      writeFileSync(join(project, "texts", "soup.md"), "Hot.");
      mkdirSync(join(place, "elsewhere"));
      writeFileSync(join(place, "elsewhere", "soup.md"), "the secret");
    });
    afterEach(() => {
      state.beforeOpening = undefined;
      rmSync(place, { recursive: true, force: true });
    });

    const soup = () => join(project, "texts", "soup.md");

    it("is read where it stands", () => {
      expect(readMarkdownFile(soup(), project)).toEqual({ text: "Hot." });
    });

    it("is refused where it is a pipe, without waiting for one who writes", () => {
      const pipe = join(project, "pipe.md");
      execFileSync("mkfifo", [pipe]);
      expect(readMarkdownFile(pipe, project)).toEqual({
        problem: "is no file",
      });
    });

    it("is refused where its folder is another's once it is opened", () => {
      state.beforeOpening = () => {
        renameSync(join(project, "texts"), join(project, "before"));
        symlinkSync(join(place, "elsewhere"), join(project, "texts"));
      };
      expect(readMarkdownFile(soup(), project)).toEqual({
        problem: "was put in another's place as it was opened",
      });
    });

    it("is refused where the file itself is a link once it is opened", () => {
      state.beforeOpening = () => {
        rmSync(soup());
        symlinkSync(join(place, "elsewhere", "soup.md"), soup());
      };
      expect(readMarkdownFile(soup(), project)).toEqual({
        problem: "can't be read",
      });
    });

    it("is refused in a folder of packages, whatever its case", () => {
      const folder = join(project, "Node_Modules");
      mkdirSync(folder);
      writeFileSync(join(folder, "a.md"), "x");
      expect(readMarkdownFile(join(folder, "a.md"), project)).toMatchObject({
        problem: expect.stringContaining("isn't read") as unknown,
      });
    });
  }
);
