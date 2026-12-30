/**
 * A finished file put in another's place: on Windows tried again while another
 * program holds the file, and given up with the system's own error where it
 * stays held. Elsewhere, and for any other error, nothing is tried twice.
 */
import { mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { replaceFile } from "../utils/replace-file";

const held = (code: string) =>
  Object.assign(new Error(`${code}: operation not permitted, rename`), {
    code,
  });

describe("replaceFile", () => {
  let dir: string;
  beforeEach(async () => {
    dir = await mkdtemp(path.join(tmpdir(), "nextly-replace-file-"));
  });
  afterEach(async () => {
    vi.useRealTimers();
    await rm(dir, { recursive: true, force: true });
  });

  it("replaces the file that is there", async () => {
    await writeFile(path.join(dir, "new"), "new");
    await writeFile(path.join(dir, "kept"), "old");
    await replaceFile(path.join(dir, "new"), path.join(dir, "kept"));
    expect(await readFile(path.join(dir, "kept"), "utf8")).toBe("new");
    expect(await readdir(dir)).toEqual(["kept"]);
  });

  it.each(["EPERM", "EACCES", "EBUSY"])(
    "tries again on Windows while the file is held (%s)",
    async code => {
      const move = vi
        .fn<(from: string, to: string) => Promise<void>>()
        .mockRejectedValueOnce(held(code))
        .mockRejectedValueOnce(held(code))
        .mockResolvedValue(undefined);
      await replaceFile("a", "b", { platform: "win32", move });
      expect(move).toHaveBeenCalledTimes(3);
    }
  );

  it("gives up with the system's error where the file stays held", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    const error = held("EPERM");
    const move = vi.fn(() => {
      vi.setSystemTime(Date.now() + 1_500);
      return Promise.reject(error);
    });
    await expect(
      replaceFile("a", "b", { platform: "win32", move })
    ).rejects.toBe(error);
    expect(move).toHaveBeenCalledTimes(2);
  });

  it.each([
    ["linux", "EACCES"],
    ["win32", "ENOENT"],
  ] as const)("throws at once on %s for %s", async (platform, code) => {
    const move = vi.fn(() => Promise.reject(held(code)));
    await expect(replaceFile("a", "b", { platform, move })).rejects.toThrow(
      code
    );
    expect(move).toHaveBeenCalledTimes(1);
  });
});
