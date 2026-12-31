/**
 * A word that names no collection or Single is refused with the nearest names the caller may use
 * instead, so a typo is corrected in one step, and never with a name the caller may not read: the
 * suggestions would otherwise tell anyone who mistypes what exists.
 *
 * The read filter is mocked at the shared resolver (`readableSlugAllowlist`), the one seam the
 * suggestions call; each case says what it allows. What would separate a correct suggestion from a
 * plausibly broken one: choices taken from every known name without the filter, so an unreadable
 * name is offered because it is the nearest; the filter asked for the wrong kind or without the
 * caller; and no caller, or a registry that cannot be read, read as "every name".
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

import { readAccessCaller } from "../../../auth/entity-read-access";
import type { ReadCaller } from "../../../services/dashboard/readable-resources";
import { readableSlugAllowlist } from "../../../services/lib/readable-slug-allowlist";
import { unknownNameData } from "../unknown-name";

vi.mock("../../../services/lib/readable-slug-allowlist", () => ({
  readableSlugAllowlist: vi.fn(),
}));

const allowlist = vi.mocked(readableSlugAllowlist);

const CALLER = readAccessCaller({
  user: { id: "person-1", roles: ["editor"] },
} as ReadCaller);

beforeEach(() => {
  allowlist.mockReset();
});

describe("unknownNameData", () => {
  it("offers the nearest readable name", async () => {
    allowlist.mockResolvedValue(["posts", "pages"]);
    expect(
      await unknownNameData({
        word: "post",
        kind: "collection",
        known: ["posts", "pages"],
        caller: CALLER,
      })
    ).toEqual({
      unknown: { kind: "collection", name: "post", choices: ["posts"] },
    });
  });

  // The leak: `secret_posts` is the nearest name to the word, and the caller may not read it.
  it("never offers a name the caller may not read, even when it is the nearest", async () => {
    allowlist.mockResolvedValue(["posts"]);
    const data = await unknownNameData({
      word: "secret_post",
      kind: "collection",
      known: ["posts", "secret_posts"],
      caller: CALLER,
    });
    expect(data.unknown.choices).not.toContain("secret_posts");
    expect(JSON.stringify(data)).not.toContain("secret_posts");
  });

  it("asks the read filter about the caller and the kind of name", async () => {
    allowlist.mockResolvedValue(["home"]);
    await unknownNameData({
      word: "hom",
      kind: "single",
      known: ["home"],
      caller: CALLER,
    });
    expect(allowlist).toHaveBeenCalledWith(CALLER, "single");
  });

  it("offers nothing when there is no caller to judge", async () => {
    // The resolver answers undefined without a caller: no answer, not every name.
    allowlist.mockResolvedValue(undefined);
    expect(
      await unknownNameData({
        word: "post",
        kind: "collection",
        known: ["posts"],
        caller: undefined,
      })
    ).toEqual({ unknown: { kind: "collection", name: "post", choices: [] } });
  });

  it("offers nothing when the read filter allows nothing, as when the registry cannot be read", async () => {
    allowlist.mockResolvedValue([]);
    expect(
      (
        await unknownNameData({
          word: "post",
          kind: "collection",
          known: ["posts"],
          caller: CALLER,
        })
      ).unknown.choices
    ).toEqual([]);
  });

  it("offers nothing when the read filter throws, never every known name", async () => {
    allowlist.mockRejectedValue(new Error("registry unreachable"));
    expect(
      await unknownNameData({
        word: "post",
        kind: "collection",
        known: ["posts", "secret_posts"],
        caller: CALLER,
      })
    ).toEqual({ unknown: { kind: "collection", name: "post", choices: [] } });
  });

  it("offers only names close to the word, nearest first", async () => {
    allowlist.mockResolvedValue(["posts", "post_tags", "authors", "pages"]);
    expect(
      (
        await unknownNameData({
          word: "postss",
          kind: "collection",
          known: ["posts", "post_tags", "authors", "pages"],
          caller: CALLER,
        })
      ).unknown.choices
    ).toEqual(["posts"]);
  });

  it("never offers a readable name the project does not know", async () => {
    allowlist.mockResolvedValue(["posts", "postss_old"]);
    expect(
      (
        await unknownNameData({
          word: "postss",
          kind: "collection",
          known: ["posts"],
          caller: CALLER,
        })
      ).unknown.choices
    ).toEqual(["posts"]);
  });
});
