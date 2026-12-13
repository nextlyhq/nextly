/**
 * How System health reads what the site's home page tells search engines:
 * an `X-Robots-Tag` that asks every crawler not to index (`noindex`, `none`,
 * among other rules, a rule with a value such as `max-snippet: 50` included),
 * and not one whose `noindex` follows a crawler's name, which scopes it to
 * that crawler; and a page that could not be asked is read as unread, never
 * as indexable or hidden.
 *
 * @module components/features/dashboard/use-search-check.test
 */
import { describe, expect, it, vi } from "vitest";

import { asksNoindex, checkSearch } from "./use-search-check";

describe("asksNoindex", () => {
  it.each([
    ["noindex", true],
    ["NoIndex", true],
    ["noindex, nofollow", true],
    ["max-snippet:50, noindex", true],
    ["none", true],
    ["all", false],
    ["nofollow", false],
    ["googlebot: noindex", false],
    ["googlebot: nofollow, noindex", false],
    ["otherbot: noindex, nofollow", false],
    ["noindex, googlebot: nofollow", true],
    ["max-image-preview: large, none", true],
    ["max-snippet: 50, googlebot: noindex", false],
    ["", false],
  ])("reads %j as %s", (value, asks) => {
    expect(asksNoindex(value)).toBe(asks);
  });

  it("reads no header as not asking", () => {
    expect(asksNoindex(null)).toBe(false);
  });
});

describe("checkSearch", () => {
  it("reads the home page's header, whatever its status", async () => {
    const answering = (status: number, headers: Record<string, string>) =>
      vi.fn(() => Promise.resolve(new Response(null, { status, headers })));
    expect(
      await checkSearch(answering(200, { "x-robots-tag": "noindex" }))
    ).toBe("noindex");
    expect(
      await checkSearch(answering(404, { "x-robots-tag": "noindex" }))
    ).toBe("noindex");
    expect(await checkSearch(answering(200, {}))).toBe("indexable");
  });

  it("reads a page that could not be asked as unread", async () => {
    expect(
      await checkSearch(vi.fn(() => Promise.reject(new TypeError("offline"))))
    ).toBe("unread");
  });
});
