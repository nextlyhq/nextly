import { describe, expect, it, vi } from "vitest";

import { NO_DECISIONS } from "../../../releases/release-scope";
import type { RevealQuery } from "../../../releases/release-visibility";
import { decidedOnce } from "../decided-once";

const AT = new Date("2026-01-01T00:00:00Z");
const posts: RevealQuery = {
  scopeKind: "collection",
  scopeSlug: "posts",
  now: AT,
};

describe("decidedOnce", () => {
  it("asks once for one scope at one instant", async () => {
    const decisions = vi.fn().mockResolvedValue(NO_DECISIONS);
    const once = decidedOnce({ decisions });

    await once.decisions(posts);
    await once.decisions({ ...posts, now: new Date(AT) });

    expect(decisions).toHaveBeenCalledTimes(1);
  });

  it("asks afresh for another scope or another instant", async () => {
    const decisions = vi.fn().mockResolvedValue(NO_DECISIONS);
    const once = decidedOnce({ decisions });

    await once.decisions(posts);
    await once.decisions({ ...posts, scopeSlug: "pages" });
    await once.decisions({ ...posts, scopeKind: "single" });
    await once.decisions({ ...posts, now: new Date(AT.getTime() + 1) });

    expect(decisions).toHaveBeenCalledTimes(4);
  });

  it("keeps no failed answer: the next ask of the same question tries again", async () => {
    const decided = { reveal: ["a"], hide: [] };
    const decisions = vi
      .fn()
      .mockRejectedValueOnce(new Error("releases could not be read"))
      .mockResolvedValue(decided);
    const once = decidedOnce({ decisions });

    await expect(once.decisions(posts)).rejects.toThrow(
      "releases could not be read"
    );
    await expect(once.decisions(posts)).resolves.toBe(decided);
    expect(decisions).toHaveBeenCalledTimes(2);
  });
});
