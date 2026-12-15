/**
 * The site's settings route, as mounted: it asks the plugin's own options
 * table why the header & footer conversion has not finished, and tells only a
 * caller who may manage the site.
 *
 * `readSiteSettings`' own decisions are tested in `site-settings.test.ts`,
 * with the reader handed in; this holds the route to handing it the real one.
 *
 * @module site-settings-read.test
 */
import { afterEach, describe, expect, it, vi } from "vitest";

import { CARRY_OVER_PROBLEM_OPTION } from "./default-layout/carry-over-problem";
import type { SiteSettingsRead } from "./library-contract";
import { siteSettingsRoute } from "./site-settings-read";

/** The plugin's options table, by option name. */
let options: Record<string, string> = {};
/** Which options the route read. */
const read: string[] = [];

vi.mock("./site-option-read", () => ({
  readSiteOption: async (_db: unknown, name: string) => {
    read.push(name);
    return options[name] ?? null;
  },
}));

// The site's Singles as a site with nothing set: the route reads them past
// the conversion question, which is all this tests.
vi.mock("@nextlyhq/plugin-sdk", async importOriginal => ({
  ...(await importOriginal<typeof import("@nextlyhq/plugin-sdk")>()),
  getCachedNextly: async () => ({
    findSingle: async () => ({}),
    find: async () => ({ items: [] }),
  }),
}));

afterEach(() => {
  options = {};
  read.length = 0;
});

/** The route's answer to a caller holding `grants`. */
async function answerFor(...grants: string[]): Promise<SiteSettingsRead> {
  const response = await siteSettingsRoute().handler(
    new Request("http://localhost/site/settings"),
    {
      self: { collections: {}, singles: {} },
      user: { id: "user-1" },
      caller: {
        can: async (action, resource) =>
          grants.includes(`${action}-${resource}`),
      },
      db: {} as Parameters<
        ReturnType<typeof siteSettingsRoute>["handler"]
      >[1]["db"],
    }
  );
  return (await response.json()) as SiteSettingsRead;
}

describe("the site's settings route", () => {
  it("answers why the conversion has not finished, from the options table, to a caller who may manage the site", async () => {
    options = {
      [CARRY_OVER_PROBLEM_OPTION]: "database-behind",
      "header-footer-sets": "retiring",
    };
    const answer = await answerFor("manage-page-builder-site");
    expect(answer.carryOverProblem).toBe("database-behind");
  });

  it("says nothing once the conversion has finished, whatever reason is left", async () => {
    options = {
      [CARRY_OVER_PROBLEM_OPTION]: "failed",
      "header-footer-sets": "carried:2026-12-15T08:00:00.000Z",
    };
    const answer = await answerFor("manage-page-builder-site");
    expect(answer).not.toHaveProperty("carryOverProblem");
  });

  it("neither reads nor answers it for a caller without the site permission", async () => {
    options = { [CARRY_OVER_PROBLEM_OPTION]: "database-behind" };
    const answer = await answerFor("update-pages");
    expect(answer).not.toHaveProperty("carryOverProblem");
    expect(read).toEqual([]);
  });
});
