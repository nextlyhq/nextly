/**
 * Every site notice version the usage catalog records has words in the admin.
 *
 * The admin draws the notice from words it ships for each version, and cannot
 * import the catalog itself (nothing from the telemetry package reaches an
 * admin chunk). The catalog's own test holds that the site notice version in
 * force always has an entry in `notice-catalog.json`, so reading that file
 * from disk here closes the chain: a release raising the version without
 * writing its words fails here, rather than shipping a notice that silently
 * never shows.
 */
import { readFileSync } from "node:fs";
import path from "node:path";

import { describe, expect, it } from "vitest";

import { USAGE_NOTICE_WORDS } from "../notice-words";

const CATALOG = path.resolve(
  __dirname,
  "../../../../../../telemetry/src/__tests__/notice-catalog.json"
);

const siteVersions = Object.keys(
  (
    JSON.parse(readFileSync(CATALOG, "utf8")) as {
      site: Record<string, unknown>;
    }
  ).site
).map(Number);

describe("the usage data notice's words", () => {
  it("reads the catalog's site notice versions", () => {
    // The control: a path or shape gone wrong reads as no versions at all,
    // which the check below would pass on.
    expect(siteVersions.length).toBeGreaterThan(0);
    expect(siteVersions.every(v => Number.isInteger(v) && v > 0)).toBe(true);
  });

  it.each(siteVersions)("has words for site notice version %i", version => {
    const words = USAGE_NOTICE_WORDS[version];
    expect(
      words,
      `no words for site notice version ${version}: add them to notice-words.ts`
    ).toBeDefined();
    expect(words?.title.trim()).not.toBe("");
    expect(words?.body.trim()).not.toBe("");
  });

  it("says version 1 as the approved design words it", () => {
    expect(USAGE_NOTICE_WORDS[1]).toEqual({
      title: "This site now shares anonymous usage data",
      body: "From this release, the site sends Nextly a small daily summary (its version, database type, plugins and rough counts of collections and published documents) and three one-time milestones. Never your content, users or emails.",
    });
  });
});
