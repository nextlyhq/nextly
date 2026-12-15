/**
 * The carry-over notice route: a site manager is told why the header &
 * footer conversion has not finished; anyone else is told what a manager is
 * told on a healthy site, and their asking reads nothing; and the route reads
 * the plugin's own options table and nothing else, so a database behind the
 * release, which refuses the site's other reads, still gets the notice.
 *
 * @module default-layout/carry-over-notice-route.test
 */
import { afterEach, describe, expect, it, vi } from "vitest";

import { pageBuilder } from "../plugin";
import { siteOptions } from "../schema/tables";

import type { CarryOverNoticeRead } from "./carry-over-notice-contract";
import {
  carryOverNoticeRoute,
  readCarryOverNotice,
  type CarryOverNoticeContext,
} from "./carry-over-notice-route";

// The Direct API refuses every read, as on a database whose Singles are
// behind the release: the route must not need it.
vi.mock("@nextlyhq/plugin-sdk", async importOriginal => ({
  ...(await importOriginal<typeof import("@nextlyhq/plugin-sdk")>()),
  getCachedNextly: async () => {
    throw new Error("the Direct API was asked");
  },
}));

/** A caller holding `grants`. */
function holding(
  ...grants: string[]
): NonNullable<CarryOverNoticeContext["caller"]> {
  return {
    can: async (action, resource) => grants.includes(`${action}-${resource}`),
  };
}

/**
 * The plugin database, answering each read of an option in turn with the
 * next of `values`, and recording every table it was asked to read.
 */
function database(...values: (string | null)[]) {
  const read: unknown[] = [];
  const db = {
    table: (table: unknown) => {
      read.push(table);
      return { name: {}, value: {} };
    },
    select: (table: unknown) => {
      read.push(table);
      return {
        where: () => ({
          first: async () => {
            const value = values.shift() ?? null;
            return value === null ? null : { value };
          },
        }),
      };
    },
  };
  return {
    read,
    db: db as unknown as CarryOverNoticeContext["db"],
  };
}

/** The route's answer, as mounted, to `caller` over `db`. */
async function answer(
  caller: CarryOverNoticeContext["caller"],
  db: CarryOverNoticeContext["db"]
): Promise<CarryOverNoticeRead> {
  const response = await carryOverNoticeRoute().handler(
    new Request("http://localhost/default-layout/carry-over-notice"),
    { caller, db }
  );
  return (await response.json()) as CarryOverNoticeRead;
}

afterEach(() => {
  vi.clearAllMocks();
});

describe("the carry-over notice route", () => {
  it("tells a site manager why the conversion stopped, reading only the plugin's options table", async () => {
    // The reason, then the carry-over's record: not done.
    const site = database("database-behind", "retiring");
    expect(await answer(holding("manage-page-builder-site"), site.db)).toEqual({
      problem: "database-behind",
    });
    expect(site.read.length).toBeGreaterThan(0);
    expect(site.read.every(table => table === siteOptions)).toBe(true);
  });

  it("tells a site manager nothing once the conversion has finished, whatever reason is left", async () => {
    const site = database("failed", "carried:2026-12-15T08:00:00.000Z");
    expect(await answer(holding("manage-page-builder-site"), site.db)).toEqual({
      problem: null,
    });
  });

  it("tells anyone else exactly what a manager is told on a healthy site, and reads nothing for them", async () => {
    const healthy = await answer(
      holding("manage-page-builder-site"),
      database(null, "carried:2026-12-15T08:00:00.000Z").db
    );
    for (const caller of [
      holding("update-pages", "read-components", "update-site_layouts"),
      null,
    ]) {
      const site = database("database-behind", "retiring");
      expect(await answer(caller, site.db)).toStrictEqual(healthy);
      expect(site.read).toEqual([]);
    }
  });

  it("says nothing, rather than failing, when the reason cannot be read", async () => {
    expect(
      await readCarryOverNotice(holding("manage-page-builder-site"), () =>
        Promise.reject(new Error("options table locked"))
      )
    ).toEqual({ problem: null });
  });

  it("is mounted by the plugin, judged in its handler", () => {
    const mounted = (pageBuilder().contributes?.routes ?? []).filter(
      route => route.path === "/default-layout/carry-over-notice"
    );
    expect(mounted).toHaveLength(1);
    expect(mounted[0]).toMatchObject({ method: "GET", checksAccess: true });
  });
});
