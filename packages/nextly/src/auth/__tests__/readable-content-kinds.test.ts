/**
 * The readable-content answer names each slug once, so a slug a collection
 * and a Single both hold is read as both: a departed entity of either kind
 * keeps it out, and any other slug is read as the kind its registry names.
 */
import { describe, expect, it, vi } from "vitest";

const { entityReadVerdicts } = vi.hoisted(() => ({
  entityReadVerdicts: vi.fn(),
}));

vi.mock("../entity-read-access", async importOriginal => ({
  ...(await importOriginal<object>()),
  entityReadVerdicts,
}));

vi.mock(
  "../../services/lib/registered-content-slugs",
  async importOriginal => ({
    ...(await importOriginal<object>()),
    registeredContentSnapshot: () =>
      Promise.resolve({
        kinds: new Map<string, "collection" | "single">([
          ["posts", "collection"],
          ["about", "collection"],
          ["home", "single"],
        ]),
        degraded: false,
        shared: new Set(["about"]),
      }),
  })
);

import { readableContent } from "../readable-content";

describe("readableContent", () => {
  it("reads a shared slug as both, and any other as its registry's kind", async () => {
    entityReadVerdicts.mockResolvedValue(
      new Map([
        ["posts", { kind: "readable" }],
        ["about", { kind: "refused" }],
        ["home", { kind: "readable" }],
      ])
    );
    const answer = await readableContent({ user: { id: "user-1" } });

    expect(answer.entities).toEqual([
      { slug: "posts", kind: "collection" },
      { slug: "home", kind: "single" },
    ]);
    const kinds = entityReadVerdicts.mock.calls[0]?.[2] as (
      slug: string
    ) => unknown;
    expect(kinds("about")).toBe("both");
    expect(kinds("posts")).toBe("collection");
    expect(kinds("home")).toBe("single");
  });
});
