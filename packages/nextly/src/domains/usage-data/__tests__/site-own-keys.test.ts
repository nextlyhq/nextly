/**
 * Every usage-data key is one of the site's own `nextly_meta` keys, which an
 * export, an import or a site-to-site copy of content leaves behind, so the
 * receiving site keeps its own site ID and switch.
 *
 * The controls are keys that are content-like state a copy may carry: a list
 * answering yes to everything would fail them.
 */
import { describe, expect, it } from "vitest";

import { SITE_FIRST_STARTED_AT_KEY } from "../../health/scheduled-work-times";
import { isSiteOwnMetaKey } from "../../meta";
import { USAGE_META_KEYS } from "../keys";

describe("the site's own nextly_meta keys", () => {
  it.each(Object.entries(USAGE_META_KEYS))(
    "include the usage-data key %s (%s)",
    (_name, key) => {
      expect(isSiteOwnMetaKey(key)).toBe(true);
    }
  );

  it("include a usage-data key added later, by its prefix", () => {
    expect(isSiteOwnMetaKey("usage.lastSummary")).toBe(true);
  });

  it.each([
    "seed.completedAt",
    SITE_FIRST_STARTED_AT_KEY,
    "jobs.lastPassStartedAt",
    // A key that only looks like one: the prefix is `usage.`, dot included.
    "usageNotes",
    "",
  ])("leave out %j", key => {
    expect(isSiteOwnMetaKey(key)).toBe(false);
  });
});
