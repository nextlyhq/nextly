/**
 * The record of who the command line acts as, per project and database, kept in the person's own
 * settings folder: keyed by the project folder's real path and the database's credential-free
 * target, one file per key so two processes choosing at once never lose each other's choice,
 * versioned, private to the person, and refused when it cannot be read, rather than read as
 * "nobody chosen", which would act as someone else.
 */
import {
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  clearActivePostgresSchema,
  setActivePostgresSchema,
} from "../../../domains/schema/services/postgres-schema";

import { CliError } from "../../errors";
import { settingsFolder } from "../../local-settings";
import {
  databaseIn,
  LOCAL_OWNERS_FOLDER,
  localOwnersFolder,
  ownerKey,
  readOwnerChoice,
  writeOwnerChoice,
} from "../choice-store";

const posix = process.platform !== "win32";

/**
 * A folder's real path as the key names it: the operating system's own answer, which
 * `realpathSync.native` and `fs/promises` `realpath` give. Plain `realpathSync` resolves links
 * component by component and keeps a Windows short name (`C:\Users\RUNNER~1`) as written, so
 * it spells the temporary folder differently from the key there; elsewhere the two agree.
 */
const realFolder = (path: string): string => realpathSync.native(path);
const SQLITE = { target: "/srv/app/data/nextly.db", dialect: "SQLite" };
const POSTGRES = { target: "localhost:5432/shop", dialect: "PostgreSQL" };

let home: string;
let folder: string;
beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), "nextly-local-owners-"));
  folder = join(home, "settings", LOCAL_OWNERS_FOLDER);
});
afterEach(() => {
  rmSync(home, { recursive: true, force: true });
});

/** What a read ends with: the choice, or the refusal's code. */
async function readEnd(key: string): Promise<unknown> {
  try {
    return await readOwnerChoice(folder, key);
  } catch (error) {
    return error instanceof CliError ? error.code : error;
  }
}

describe("where the record lives", () => {
  it("is a folder of its own in the person's settings folder", () => {
    expect(localOwnersFolder()).toBe(join(settingsFolder(), "local-owners"));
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

describe("the key across schemas and links", () => {
  afterEach(() => {
    clearActivePostgresSchema();
    vi.unstubAllEnvs();
  });

  it("tells two PostgreSQL schemas of one database apart, and keeps the default schema's key as it was", async () => {
    const project = join(home, "project");
    mkdirSync(project);
    const plain = await ownerKey(project, POSTGRES);
    expect(plain).toBe(
      `${realFolder(project)} · localhost:5432/shop · PostgreSQL`
    );
    setActivePostgresSchema("cms_a");
    const a = await ownerKey(project, POSTGRES);
    setActivePostgresSchema("cms_b");
    const b = await ownerKey(project, POSTGRES);
    expect(new Set([plain, a, b]).size).toBe(3);
    // SQLite has no schema: the setting is a PostgreSQL one.
    expect(await ownerKey(project, SQLITE)).toBe(
      `${realFolder(project)} · /srv/app/data/nextly.db · SQLite`
    );
  });

  it("finds a relative SQLite file through a link to the project as through the project", async () => {
    const project = join(home, "project");
    mkdirSync(project);
    const link = join(home, "link");
    symlinkSync(project, link);
    vi.stubEnv("DATABASE_URL", "file:./data/site.db");
    vi.stubEnv("DB_DIALECT", "");
    expect(await ownerKey(link, databaseIn(link))).toBe(
      await ownerKey(project, databaseIn(project))
    );
  });
});

describe("the key of a SQLite file the run's line does not print", () => {
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it("keeps separate choices for one@local.db and two@local.db, by the files the driver opens", async () => {
    const project = join(home, "project");
    mkdirSync(project);
    vi.stubEnv("DB_DIALECT", "sqlite");
    const keyFor = async (url: string) => {
      vi.stubEnv("DATABASE_URL", url);
      return ownerKey(project, databaseIn(project));
    };
    const one = await keyFor("file:./one@local.db");
    const two = await keyFor("file:./two@local.db");

    expect(one).toContain(join(realFolder(project), "one@local.db"));
    expect(two).toContain(join(realFolder(project), "two@local.db"));
    await writeOwnerChoice(folder, one, {
      userId: "u1",
      email: "one@example.com",
    });
    await writeOwnerChoice(folder, two, {
      userId: "u2",
      email: "two@example.com",
    });
    expect(await readEnd(one)).toEqual({
      userId: "u1",
      email: "one@example.com",
    });
    expect(await readEnd(two)).toEqual({
      userId: "u2",
      email: "two@example.com",
    });
  });

  it("keeps the key of a file the line prints as it was", async () => {
    const project = join(home, "project");
    mkdirSync(project);
    vi.stubEnv("DB_DIALECT", "sqlite");
    vi.stubEnv("DATABASE_URL", "file:./data/site.db");
    expect(await ownerKey(project, databaseIn(project))).toBe(
      `${realFolder(project)} · ${join(realFolder(project), "data", "site.db")} · SQLite`
    );
  });
});

describe("writing and reading a choice", () => {
  it("reads nothing chosen where there is no file", async () => {
    expect(await readEnd("a")).toBeUndefined();
  });

  it("reads back what was written, and keeps every other project's choice", async () => {
    await writeOwnerChoice(folder, "a", {
      userId: "u1",
      email: "a@example.com",
    });
    await writeOwnerChoice(folder, "b", {
      userId: "u2",
      email: "b@example.com",
    });
    await writeOwnerChoice(folder, "a", {
      userId: "u3",
      email: "c@example.com",
    });
    expect(await readEnd("a")).toEqual({
      userId: "u3",
      email: "c@example.com",
    });
    expect(await readEnd("b")).toEqual({
      userId: "u2",
      email: "b@example.com",
    });
    expect(await readEnd("c")).toBeUndefined();
    // One file per choice, each carrying its version and the key it is for.
    const files = readdirSync(folder);
    expect(files).toHaveLength(2);
    const stored = files.map(
      name =>
        JSON.parse(readFileSync(join(folder, name), "utf8")) as {
          version: number;
          key: string;
        }
    );
    expect(stored.map(one => [one.version, one.key]).sort()).toEqual([
      [1, "a"],
      [1, "b"],
    ]);
  });

  it("keeps two choices made at the same moment, neither writing over the other", async () => {
    // Each write reads what is there before it writes; a record shared by every choice would let
    // the later one put back what it read, without the earlier's choice.
    const keys = Array.from({ length: 8 }, (_, i) => `project-${i}`);
    await Promise.all(
      keys.map(key =>
        writeOwnerChoice(folder, key, { userId: key, email: `${key}@x.com` })
      )
    );
    for (const key of keys) {
      expect(await readEnd(key)).toEqual({
        userId: key,
        email: `${key}@x.com`,
      });
    }
  });

  it("keeps each file readable by the person alone, in a folder only they can open", async () => {
    if (!posix) return;
    await writeOwnerChoice(folder, "a", {
      userId: "u1",
      email: "a@example.com",
    });
    const [name] = readdirSync(folder);
    expect(statSync(join(folder, name ?? "")).mode & 0o777).toBe(0o600);
    expect(statSync(folder).mode & 0o777).toBe(0o700);
  });
});

describe("a record that cannot be read", () => {
  /** Writes `text` where key `a`'s choice is kept, by first keeping one there. */
  async function damage(text: string): Promise<string> {
    await writeOwnerChoice(folder, "a", {
      userId: "u1",
      email: "a@example.com",
    });
    const [name] = readdirSync(folder);
    const file = join(folder, name ?? "");
    writeFileSync(file, text, { mode: 0o600 });
    return file;
  }

  it("refuses a path it cannot read at all, a folder where the file belongs, as it refuses a damaged file", async () => {
    await writeOwnerChoice(folder, "a", {
      userId: "u1",
      email: "a@example.com",
    });
    const [name] = readdirSync(folder);
    const file = join(folder, name ?? "");
    rmSync(file);
    mkdirSync(file);
    expect(await readEnd("a")).toBe("LOCAL_OWNER_SETTINGS_UNREADABLE");
  });

  it("refuses a file that is not JSON", async () => {
    await damage("{ not json");
    expect(await readEnd("a")).toBe("LOCAL_OWNER_SETTINGS_UNREADABLE");
  });

  it("refuses a file in a shape it did not write", async () => {
    await damage(JSON.stringify({ version: 1, key: "a", userId: 7 }));
    expect(await readEnd("a")).toBe("LOCAL_OWNER_SETTINGS_UNREADABLE");
  });

  it("refuses a file kept for another key", async () => {
    await damage(
      JSON.stringify({ version: 1, key: "b", userId: "u2", email: "b@x.com" })
    );
    expect(await readEnd("a")).toBe("LOCAL_OWNER_SETTINGS_UNREADABLE");
  });

  it("refuses a file a newer version wrote, and does not write over it", async () => {
    const newer = JSON.stringify({ version: 2, key: "a" });
    const file = await damage(newer);
    expect(await readEnd("a")).toBe("LOCAL_OWNER_SETTINGS_UNREADABLE");
    await expect(
      writeOwnerChoice(folder, "a", { userId: "u1", email: "a@example.com" })
    ).rejects.toMatchObject({ code: "LOCAL_OWNER_SETTINGS_UNREADABLE" });
    expect(readFileSync(file, "utf8")).toBe(newer);
  });
});
