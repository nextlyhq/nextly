/**
 * The person's own Nextly settings folder, and the one way a file there that
 * only the person may read is read and written: the folder readable by the
 * person alone, the file too, written whole and renamed over, and tightened
 * if it was ever left readable by anyone else.
 */
import {
  chmodSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { nextlySettingsFolder } from "@nextlyhq/telemetry/settings-folder";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { readPrivateFile, settingsFolder, writePrivateFile } from "../index";

const posix = process.platform !== "win32";

let home: string;
beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), "nextly-local-settings-"));
});
afterEach(() => {
  rmSync(home, { recursive: true, force: true });
});

describe("the settings folder", () => {
  it("is the one the usage-data consent file already lives in", () => {
    expect(settingsFolder()).toBe(nextlySettingsFolder());
  });
});

describe("writing a private file", () => {
  it("makes the folder and the file readable by the person alone", async () => {
    const folder = join(home, "nested", "settings");
    const file = join(folder, "secret.json");

    await writePrivateFile(file, '{"a":1}');

    expect(readFileSync(file, "utf8")).toBe('{"a":1}');
    if (posix) {
      expect(statSync(file).mode & 0o777).toBe(0o600);
      expect(statSync(folder).mode & 0o777).toBe(0o700);
    }
  });

  it("tightens a folder someone else could read", async () => {
    if (!posix) return;
    const { mkdirSync } = await import("node:fs");
    const folder = join(home, "wide");
    mkdirSync(folder, { mode: 0o755 });

    await writePrivateFile(join(folder, "secret.json"), "{}");

    expect(statSync(folder).mode & 0o777).toBe(0o700);
  });

  it("writes a private file even over one a stopped write left behind", async () => {
    if (!posix) return;
    const file = join(home, "secret.json");
    // The half-written file a crash would leave, readable by anyone.
    writeFileSync(`${file}.${process.pid}.next`, "{}", { mode: 0o644 });

    await writePrivateFile(file, "{}");

    expect(statSync(file).mode & 0o777).toBe(0o600);
  });

  it("replaces the whole file", async () => {
    const file = join(home, "secret.json");
    await writePrivateFile(file, "a long first version of the file");
    await writePrivateFile(file, "short");
    expect(readFileSync(file, "utf8")).toBe("short");
  });
});

describe("reading a private file", () => {
  it("is null when there is none", async () => {
    expect(await readPrivateFile(join(home, "none.json"))).toBeNull();
  });

  it("reads what was written", async () => {
    const file = join(home, "secret.json");
    await writePrivateFile(file, "contents");
    expect(await readPrivateFile(file)).toBe("contents");
  });

  it("tightens a file someone else could read before reading it", async () => {
    if (!posix) return;
    const file = join(home, "secret.json");
    await writePrivateFile(file, "contents");
    chmodSync(file, 0o644);

    expect(await readPrivateFile(file)).toBe("contents");
    expect(statSync(file).mode & 0o777).toBe(0o600);
  });
});
