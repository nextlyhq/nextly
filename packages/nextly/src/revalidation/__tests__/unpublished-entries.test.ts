import { describe, expect, it, vi } from "vitest";

import { buildEntryRevalidationIntent } from "../intent-builders";
import { isUnpublished, withRevealedEntries } from "../unpublished-entries";

describe("isUnpublished", () => {
  const entry = { lifecycle: true, status: "draft", languages: [] };

  it("is a draft in its own status and in every language it stores", () => {
    expect(isUnpublished(entry)).toBe(true);
    expect(isUnpublished({ ...entry, languages: ["draft", "draft"] })).toBe(
      true
    );
  });

  it("is no entry published in any language, whichever one is saved", () => {
    expect(isUnpublished({ ...entry, status: "published" })).toBe(false);
    expect(isUnpublished({ ...entry, languages: ["draft", "published"] })).toBe(
      false
    );
  });

  it("counts every state it can't tell as public", () => {
    for (const status of ["review", "", null, undefined, 0]) {
      expect(isUnpublished({ ...entry, status }), String(status)).toBe(false);
      expect(
        isUnpublished({ ...entry, languages: ["draft", status] }),
        String(status)
      ).toBe(false);
    }
    // The languages could not be read.
    expect(isUnpublished({ ...entry, languages: undefined })).toBe(false);
  });

  it("is no entry of a collection without drafts, whatever its own status field holds", () => {
    expect(isUnpublished({ ...entry, lifecycle: false })).toBe(false);
  });
});

describe("an unpublished entry's intent", () => {
  const intent = buildEntryRevalidationIntent(
    "posts",
    { tags: ["my-drafts"] },
    { id: "1", slug: "new", previousSlug: "old", unpublished: true }
  );

  it("leaves out the collection tag alone: its own tags and the configured ones stay", () => {
    expect(intent?.tags).toEqual([
      "nextly:posts:id:1",
      "nextly:posts:slug:new",
      "nextly:posts:slug:old",
      "my-drafts",
    ]);
  });

  it("keeps the collection tag where the collection names it among its own", () => {
    const named = buildEntryRevalidationIntent(
      "posts",
      { tags: [" nextly:posts "] },
      { id: "1", unpublished: true }
    );
    expect(named).toEqual({ tags: ["nextly:posts", "nextly:posts:id:1"] });
  });

  it("gets the collection tag back where a due release shows the entry, or where that can't be told", async () => {
    if (intent === undefined) throw new Error("no intent");
    const tagsWith = async (revealed: () => Promise<readonly string[]>) =>
      (await withRevealedEntries([intent], revealed)).map(each => each.tags);

    expect((await tagsWith(async () => []))[0]).not.toContain("nextly:posts");
    expect((await tagsWith(async () => ["2"]))[0]).not.toContain(
      "nextly:posts"
    );
    expect((await tagsWith(async () => ["1"]))[0]).toContain("nextly:posts");
    expect(
      (
        await tagsWith(async () => {
          throw new Error("no table");
        })
      )[0]
    ).toContain("nextly:posts");
  });

  it("asks once per collection, and never for a public entry", async () => {
    if (intent === undefined) throw new Error("no intent");
    const other = buildEntryRevalidationIntent("posts", undefined, { id: "9" });
    if (other === undefined) throw new Error("no intent");
    const revealed = vi.fn(async () => []);

    const sent = await withRevealedEntries([other], revealed);
    expect(revealed).not.toHaveBeenCalled();
    expect(sent).toEqual([{ tags: ["nextly:posts", "nextly:posts:id:9"] }]);

    await withRevealedEntries([intent, other, intent], revealed);
    expect(revealed).toHaveBeenCalledTimes(1);
  });
});
