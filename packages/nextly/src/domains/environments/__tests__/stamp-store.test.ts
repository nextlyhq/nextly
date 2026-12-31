/**
 * The stamp's store: what may write the stamp, and what it refuses.
 *
 * - Exactly two writers change a stamp: adopting a copy and the development
 *   mark. The first stamp's write never changes one that is there, and the
 *   row's key is written in no other source file, so nothing else can reach
 *   the row.
 * - The development mark is refused on a `staging` or `production` stamp,
 *   naming the stamp and leaving the row byte for byte as it was; it is set
 *   on a `local` stamp and on a database with no stamp, and the
 *   first stamp keeps a mark already there.
 * - Adopting keeps the stamp it replaced as `adoptedFrom`, and changes
 *   nothing where the stamp moved since the caller read it.
 * - A row this release can't read is written by none of them.
 */
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vitest";

import { fakeMeta } from "../../usage-data/__tests__/fake-meta";
import type { SiteEnvironment } from "../environments";
import type { SiteStamp } from "../stamp/shape";
import * as store from "../stamp/store";
import {
  adoptStamp,
  readSiteRecord,
  setDevelopmentMark,
  writeFirstStamp,
} from "../stamp/store";

const KEY = "site.stamp";

function stamp(
  environment: SiteEnvironment,
  at = "2026-12-09T10:00:00.000Z"
): SiteStamp {
  return {
    environment,
    environmentSource: "config",
    siteId: "0123456789abcdef0123456789abcdef",
    stampedAt: at,
    stampedBy: "start",
    hostProject: null,
    storageFingerprint: "sha256:00",
    databaseFingerprint: "sha256:db-live",
    adoptedFrom: null,
  };
}

function stamped(environment: SiteEnvironment) {
  return fakeMeta({
    [KEY]: { v: 1, stamp: stamp(environment), developmentMark: null },
  });
}

/** `s` as the stamp of a copy of the stamped database: its own fingerprint. */
function ofACopy(s: SiteStamp): SiteStamp {
  return { ...s, databaseFingerprint: "sha256:db-copy" };
}

const MARK = { by: "sara@example.com", at: "2026-12-09T11:00:00.000Z" };

describe("the stamp's writers", () => {
  it("the store's writing functions are the first stamp and the two that change one", () => {
    const writers = Object.entries(store)
      .filter(([, value]) => typeof value === "function")
      .map(([name]) => name)
      .sort();
    expect(writers).toEqual([
      "adoptStamp",
      "readSiteRecord",
      "refusesDevelopmentMark",
      "setDevelopmentMark",
      "writeFirstStamp",
    ]);
  });

  it("the first stamp's write never changes a stamp that is there", async () => {
    const meta = stamped("production");
    const before = meta.rows.get(KEY);
    const found = await writeFirstStamp(
      meta,
      stamp("local", "2027-01-01T00:00:00.000Z")
    );
    expect(meta.rows.get(KEY)).toBe(before);
    expect(found).toMatchObject({
      kind: "present",
      record: { stamp: { environment: "production" } },
    });
    expect(meta.compareAndSet).not.toHaveBeenCalled();
    expect(meta.insertIfAbsent).not.toHaveBeenCalled();
  });

  it("the first stamp's write makes the stamp where there is none", async () => {
    const meta = fakeMeta();
    const found = await writeFirstStamp(meta, stamp("local"));
    expect(found).toMatchObject({
      kind: "present",
      record: { v: 1, stamp: stamp("local"), developmentMark: null },
    });
  });

  it("the row's key is written in the store alone", () => {
    const src = join(fileURLToPath(import.meta.url), "..", "..", "..", "..");
    const storeFile = join(src, "domains", "environments", "stamp", "store.ts");
    const naming: string[] = [];
    const walk = (dir: string): void => {
      for (const name of readdirSync(dir)) {
        const path = join(dir, name);
        if (statSync(path).isDirectory()) {
          if (name !== "__tests__" && name !== "node_modules") walk(path);
          continue;
        }
        if (!/\.tsx?$/.test(name) || /\.test(-d)?\.tsx?$/.test(name)) continue;
        if (readFileSync(path, "utf8").includes(`"${KEY}"`)) {
          naming.push(relative(src, path));
        }
      }
    };
    walk(src);
    // The control: the store itself is found, so the walk reads the tree.
    expect(naming).toEqual([relative(src, storeFile)]);
  });
});

describe("the development mark", () => {
  it.each(["staging", "production"] as const)(
    "is refused on a %s stamp, naming it, and changes nothing",
    async environment => {
      const meta = stamped(environment);
      const before = meta.rows.get(KEY);
      const result = await setDevelopmentMark(meta, MARK);
      expect(result).toEqual({ kind: "refused", stamp: stamp(environment) });
      expect(meta.rows.get(KEY)).toBe(before);
      expect(meta.compareAndSet).not.toHaveBeenCalled();
      expect(meta.insertIfAbsent).not.toHaveBeenCalled();
    }
  );

  it.each(["local"] as const)(
    "is set beside a %s stamp, which stays as it was",
    async environment => {
      const meta = stamped(environment);
      expect(await setDevelopmentMark(meta, MARK)).toEqual({ kind: "set" });
      const found = await readSiteRecord(meta);
      expect(found).toMatchObject({
        kind: "present",
        record: { stamp: stamp(environment), developmentMark: MARK },
      });
      // And taken away again.
      expect(await setDevelopmentMark(meta, null)).toEqual({ kind: "set" });
      expect(await readSiteRecord(meta)).toMatchObject({
        record: { stamp: stamp(environment), developmentMark: null },
      });
    }
  );

  it("is set on a database with no stamp, and the first stamp keeps it", async () => {
    const meta = fakeMeta();
    expect(await setDevelopmentMark(meta, MARK)).toEqual({ kind: "set" });
    expect(await readSiteRecord(meta)).toMatchObject({
      record: { stamp: null, developmentMark: MARK },
    });
    await writeFirstStamp(meta, stamp("local"));
    expect(await readSiteRecord(meta)).toMatchObject({
      record: { stamp: stamp("local"), developmentMark: MARK },
    });
  });
});

describe("adopting", () => {
  it("replaces the stamp, keeping the one it replaced as adoptedFrom", async () => {
    const meta = stamped("production");
    const next = ofACopy({
      ...stamp("staging"),
      stampedAt: "2026-12-10T00:00:00.000Z",
    });
    const result = await adoptStamp(
      meta,
      stamp("production"),
      next,
      new Date("2026-12-10T00:00:00.000Z")
    );
    const { adoptedFrom: _none, ...replaced } = stamp("production");
    expect(result).toEqual({
      kind: "adopted",
      stamp: {
        ...next,
        adoptedFrom: {
          stamp: replaced,
          adoptedAt: "2026-12-10T00:00:00.000Z",
        },
      },
    });
    expect(await readSiteRecord(meta)).toMatchObject({
      record: {
        stamp: { environment: "staging", adoptedFrom: { stamp: replaced } },
      },
    });
  });

  it("adopts the stamped database itself under the same environment, keeping the old project as adoptedFrom", async () => {
    const before = {
      ...stamp("production"),
      hostProject: { host: "vercel" as const, id: "prj_old" },
    };
    const meta = fakeMeta({
      [KEY]: { v: 1, stamp: before, developmentMark: null },
    });
    // Production moved to a new Vercel project, keeping its database.
    const moved = {
      ...stamp("production"),
      stampedAt: "2026-12-11T00:00:00.000Z",
      hostProject: { host: "vercel" as const, id: "prj_new" },
      databaseFingerprint: "sha256:db-live",
    };
    const result = await adoptStamp(meta, before, moved, new Date());
    expect(result).toMatchObject({
      kind: "adopted",
      stamp: {
        environment: "production",
        hostProject: { id: "prj_new" },
        adoptedFrom: { stamp: { hostProject: { id: "prj_old" } } },
      },
    });
    expect(await readSiteRecord(meta)).toMatchObject({
      record: { stamp: { hostProject: { id: "prj_new" } } },
    });
  });

  it("is refused on the database the stamp was written in under another environment, changing nothing; a copy of it adopts", async () => {
    const meta = stamped("production");
    const before = meta.rows.get(KEY);
    // A preview on production's database itself: the same database fingerprint.
    const onItself = {
      ...stamp("staging"),
      databaseFingerprint: "sha256:db-live",
    };
    expect(
      await adoptStamp(meta, stamp("production"), onItself, new Date())
    ).toEqual({ kind: "same-database", stamp: stamp("production") });
    expect(meta.rows.get(KEY)).toBe(before);
    expect(meta.compareAndSet).not.toHaveBeenCalled();
    // The control: a copy of the database has a fingerprint of its own.
    const onACopy = {
      ...stamp("staging"),
      databaseFingerprint: "sha256:db-copy",
    };
    expect(
      (await adoptStamp(meta, stamp("production"), onACopy, new Date())).kind
    ).toBe("adopted");
  });

  it("changes nothing where the stamp is not the one expected", async () => {
    const meta = stamped("production");
    const before = meta.rows.get(KEY);
    const result = await adoptStamp(
      meta,
      stamp("staging"),
      ofACopy(stamp("local")),
      new Date()
    );
    expect(result.kind).toBe("stamp-moved");
    expect(meta.rows.get(KEY)).toBe(before);
  });
});

describe("a row this release can't read", () => {
  it("is reported, and written by none of the writers", async () => {
    const meta = fakeMeta({ [KEY]: { v: 2, stamp: "elsewhere" } });
    const before = meta.rows.get(KEY);
    expect(await readSiteRecord(meta)).toEqual({ kind: "unreadable" });
    expect((await writeFirstStamp(meta, stamp("local"))).kind).toBe(
      "unreadable"
    );
    expect(await setDevelopmentMark(meta, MARK)).toEqual({
      kind: "unreadable",
    });
    expect(
      (
        await adoptStamp(
          meta,
          stamp("local"),
          ofACopy(stamp("staging")),
          new Date()
        )
      ).kind
    ).toBe("stamp-moved");
    expect(meta.rows.get(KEY)).toBe(before);
  });
});
