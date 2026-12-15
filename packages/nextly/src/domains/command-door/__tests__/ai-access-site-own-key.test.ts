/**
 * The AI access level is one of the site's own `nextly_meta` keys, which an
 * export, an import or a site-to-site copy of content leaves behind, so a
 * copy from a staging site at Full never opens the site it lands on. The
 * control is a key that only looks like one.
 */
import { describe, expect, it } from "vitest";

import { isSiteOwnMetaKey } from "../../meta";
import { AI_ACCESS_META_KEY } from "../ai-access-level";

describe("the AI access level among the site's own keys", () => {
  it("is one of them", () => {
    expect(isSiteOwnMetaKey(AI_ACCESS_META_KEY)).toBe(true);
  });

  it("covers a key added under its prefix later", () => {
    expect(isSiteOwnMetaKey("ai-access.changedBy")).toBe(true);
  });

  it.each(["ai-accessible", "aiaccess.level", "ai.level"])(
    "leaves out %j, which only looks like one",
    key => {
      expect(isSiteOwnMetaKey(key)).toBe(false);
    }
  );
});
