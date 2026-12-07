/**
 * The record of who the command line acts as, per project and database, kept in the person's own
 * settings folder: keyed by the project folder's real path and the database's credential-free
 * target, versioned, private to the person, and refused whole when it cannot be read, rather than
 * read as "nobody chosen", which would act as someone else.
 */
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { CliError } from "../../errors";
import { settingsFolder } from "../../local-settings";
import {
  LOCAL_OWNERS_FILE,
  localOwnersFile,
  ownerKey,
  readOwnerChoice,
  writeOwnerChoice,
} from "../choice-store";

const posix = process.platform !== "win32";
const SQLITE = { target: "/srv/app/data/nextly.db", dialect: "SQLite" };
const POSTGRES = { target: "localhost:5432/shop", dialect: "PostgreSQL" };

let home: string;
let file: string;
beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), "nextly-local-owners-"));
  file = join(home, "settings", LOCAL_OWNERS_FILE);
});
afterEach(() => {
  rmSync(home, { recursive: true, force: true });
});

/** What a read ends with: the choice, or the refusal's code. */
async function readEnd(key: string): Promise<unknown> {
  try {
    return await readOwnerChoice(file, key);
  } catch (error) {
    return error instanceof CliError ? error.code : error;
  }
}

describe("where the record lives", () => {
  it("is a file of its own in the person's settings folder", () => {
    expect(localOwnersFile()).toBe(join(settingsFolder(), "local-owners.json"));
  });
});

describe("the key", () => {
  it("is the project folder's real path with the database's target, so a link to the folder is the same project", async () => {
    const project = join(home, "project");
    mkdirSync(project);
    const link = join(home, "link");
    symlinkSync(project, link);
    expect(await ownerKey(link, SQLITE)).toBe(await ownerKey(project, SQLITE));
    expect(await ownerKey(project, SQLITE)).toContain(
      "/srv/app/data/nextly.db"
    );
  });

  it("tells two databases of one project apart, and one database of two projects", async () => {
    const one = join(home, "one");
    const two = join(home, "two");
    mkdirSync(one);
    mkdirSync(two);
    const keys = new Set([
      await ownerKey(one, SQLITE),
      await ownerKey(one, POSTGRES),
      await ownerKey(two, SQLITE),
    ]);
    expect(keys.size).toBe(3);
  });
});

describe("writing and reading a choice", () => {
  it("reads nothing chosen where there is no file", async () => {
    expect(await readEnd("a")).toBeUndefined();
  });

  it("reads back what was written, and keeps every other project's choice", async () => {
    await writeOwnerChoice(file, "a", { userId: "u1", email: "a@example.com" });
    await writeOwnerChoice(file, "b", { userId: "u2", email: "b@example.com" });
    await writeOwnerChoice(file, "a", { userId: "u3", email: "c@example.com" });
    expect(await readEnd("a")).toEqual({
      userId: "u3",
      email: "c@example.com",
    });
    expect(await readEnd("b")).toEqual({
      userId: "u2",
      email: "b@example.com",
    });
    expect(await readEnd("c")).toBeUndefined();
    const stored = JSON.parse(readFileSync(file, "utf8")) as {
      version: number;
    };
    expect(stored.version).toBe(1);
  });

  it("keeps the file readable by the person alone", async () => {
    if (!posix) return;
    await writeOwnerChoice(file, "a", { userId: "u1", email: "a@example.com" });
    expect(statSync(file).mode & 0o777).toBe(0o600);
  });
});

describe("a record that cannot be read", () => {
  /** Writes `text` where the record lives. */
  function damage(text: string): void {
    mkdirSync(join(home, "settings"), { recursive: true });
    writeFileSync(file, text, { mode: 0o600 });
  }

  it("refuses a file that is not JSON", async () => {
    damage("{ not json");
    expect(await readEnd("a")).toBe("LOCAL_OWNER_SETTINGS_UNREADABLE");
  });

  it("refuses a file in a shape it did not write", async () => {
    damage(JSON.stringify({ version: 1, owners: { a: { userId: 7 } } }));
    expect(await readEnd("a")).toBe("LOCAL_OWNER_SETTINGS_UNREADABLE");
  });

  it("refuses a file a newer version wrote, and does not write over it", async () => {
    const newer = JSON.stringify({ version: 2, owners: {} });
    damage(newer);
    expect(await readEnd("a")).toBe("LOCAL_OWNER_SETTINGS_UNREADABLE");
    await expect(
      writeOwnerChoice(file, "a", { userId: "u1", email: "a@example.com" })
    ).rejects.toMatchObject({ code: "LOCAL_OWNER_SETTINGS_UNREADABLE" });
    expect(readFileSync(file, "utf8")).toBe(newer);
  });
});
