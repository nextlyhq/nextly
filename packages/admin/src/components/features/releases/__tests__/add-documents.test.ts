/**
 * The Add documents picker's two judgements: which listed document may be
 * picked for the chosen action, and which linked documents an add offers
 * next.
 *
 * @module components/features/releases/__tests__/add-documents.test
 */
import { describe, expect, it } from "vitest";

import type { AddedReleaseMember } from "@admin/types/releases";

import {
  chipHolds,
  chipOver,
  documentKey,
  documentState,
  linkedOffer,
  membersToAdd,
  pickRefusal,
  scopeChips,
  type PickerDocument,
} from "../add-documents";

const post: PickerDocument = {
  scopeKind: "collection",
  scopeSlug: "posts",
  entryId: "p1",
  title: "Hello",
  scopeLabel: "Posts",
  status: "draft",
};

const only =
  (...granted: string[]) =>
  (permission: string) =>
    granted.includes(permission);

describe("which document may be picked", () => {
  it("lets a reader who may publish but not unpublish pick it to go live only", () => {
    const context = {
      can: only("publish-posts"),
      inRelease: new Set<string>(),
    };
    expect(pickRefusal(post, "publish", context)).toBeNull();
    expect(pickRefusal(post, "unpublish", context)).toBe(
      "You do not have permission to unpublish Posts."
    );
  });

  it("lets a reader who may unpublish but not publish pick it to come down only", () => {
    const context = {
      can: only("unpublish-posts"),
      inRelease: new Set<string>(),
    };
    expect(pickRefusal(post, "unpublish", context)).toBeNull();
    expect(pickRefusal(post, "publish", context)).toBe(
      "You do not have permission to publish Posts."
    );
  });

  it("holds a document already in the release, whatever the reader may do", () => {
    expect(
      pickRefusal(post, "publish", {
        can: only("publish-posts", "unpublish-posts"),
        inRelease: new Set([documentKey(post)]),
      })
    ).toBe("Already in this release.");
  });

  it("sends each picked document with the chosen action", () => {
    expect(membersToAdd([post], "unpublish")).toEqual([
      {
        scopeKind: "collection",
        scopeSlug: "posts",
        entryId: "p1",
        action: "unpublish",
      },
    ]);
  });
});

/** A member as an add answers it, with the given links. */
function added(
  entryId: string,
  action: "publish" | "unpublish",
  links: Array<{ scopeSlug: string; entryId: string }>,
  counts: Partial<{
    hiddenCount: number;
    inHiddenFields: number;
    deleted: number;
  }> = {}
): AddedReleaseMember {
  return {
    id: `m-${entryId}`,
    releaseId: "r1",
    scopeKind: "collection",
    scopeSlug: "posts",
    entryId,
    locale: null,
    action,
    createdBy: "u1",
    createdAt: "2026-11-02T00:00:00.000Z",
    unpublishedLinks: {
      links: links.map(link => ({
        scopeKind: "collection",
        fields: ["author"],
        ...link,
      })),
      hiddenCount: counts.hiddenCount ?? 0,
      inHiddenFields: counts.inHiddenFields ?? 0,
      deletedLinks: counts.deleted
        ? [{ field: "category", count: counts.deleted }]
        : [],
    },
  };
}

describe("what an add offers next", () => {
  it("offers each linked document once, and none already in the release or just added", () => {
    const offer = linkedOffer(
      [
        added("p1", "publish", [
          { scopeSlug: "authors", entryId: "a1" },
          { scopeSlug: "categories", entryId: "c1" },
          { scopeSlug: "posts", entryId: "p2" },
        ]),
        added("p2", "publish", [
          { scopeSlug: "authors", entryId: "a1" },
          { scopeSlug: "authors", entryId: "a2" },
        ]),
      ],
      new Set(["categories:c1"])
    );
    expect(offer.links.map(documentKey)).toEqual(["authors:a1", "authors:a2"]);
  });

  it("offers nothing for documents coming down, links or counts", () => {
    const offer = linkedOffer(
      [
        added("p1", "unpublish", [{ scopeSlug: "authors", entryId: "a1" }], {
          hiddenCount: 2,
          deleted: 1,
        }),
      ],
      new Set()
    );
    expect(offer).toEqual({
      links: [],
      hiddenCount: 0,
      inHiddenFields: 0,
      deletedCount: 0,
    });
  });

  it("adds up what it can only count, across the documents going live", () => {
    const offer = linkedOffer(
      [
        added("p1", "publish", [], { hiddenCount: 1, deleted: 2 }),
        added("p2", "publish", [], { hiddenCount: 2, inHiddenFields: 1 }),
      ],
      new Set()
    );
    expect(offer).toMatchObject({
      hiddenCount: 3,
      inHiddenFields: 1,
      deletedCount: 2,
    });
  });
});

describe("the collection chips", () => {
  const posts = { kind: "collection" as const, slug: "posts", label: "Posts" };
  const pages = { kind: "collection" as const, slug: "pages", label: "Pages" };
  const home = { kind: "single" as const, slug: "home", label: "Homepage" };
  const footer = { kind: "single" as const, slug: "footer", label: "Footer" };

  it("offers All, then each collection listed, then one chip for the Singles", () => {
    expect(scopeChips([posts, home, pages, footer]).map(c => c.label)).toEqual([
      "All collections",
      "Posts",
      "Pages",
      "Singles",
    ]);
  });

  it("has no Singles chip where no Single is listed, and no chip for a scope not listed", () => {
    // The scopes given are the ones the reader may act on, so a collection
    // they may not publish or unpublish never reaches here and has no chip.
    expect(scopeChips([posts]).map(c => c.label)).toEqual([
      "All collections",
      "Posts",
    ]);
  });

  it("gives each chip a key of its own", () => {
    const keys = scopeChips([posts, pages, home]).map(c => c.key);
    expect(new Set(keys).size).toBe(keys.length);
  });

  it("holds every scope under All, its own collection under a collection's, and every Single under Singles", () => {
    const [all, postsChip, , singles] = scopeChips([posts, pages, home]).map(
      c => c.chip
    );
    expect([posts, pages, home].map(s => chipHolds(all!, s))).toEqual([
      true,
      true,
      true,
    ]);
    expect([posts, pages, home].map(s => chipHolds(postsChip!, s))).toEqual([
      true,
      false,
      false,
    ]);
    expect([posts, pages, home].map(s => chipHolds(singles!, s))).toEqual([
      false,
      false,
      true,
    ]);
  });
});

describe("the chip the list is narrowed by", () => {
  const posts = { kind: "collection", slug: "posts" } as const;
  const home = { kind: "single", slug: "home" } as const;

  const singles = { kind: "singles" } as const;
  const all = { kind: "all" } as const;

  it("is the chosen one while anything it holds is there", () => {
    expect(chipOver(posts, [posts, home], [posts])).toEqual(posts);
    expect(chipOver(singles, [posts, home], [home])).toEqual(singles);
  });

  it("is every scope once nothing it holds is there", () => {
    expect(chipOver(posts, [posts, home], [home])).toEqual(all);
    expect(chipOver(singles, [posts, home], [posts])).toEqual(all);
  });

  it("stays the chosen one while what it holds is not listed yet", () => {
    expect(chipOver(singles, [posts], [posts])).toEqual(singles);
    expect(chipOver(singles, [], [])).toEqual(singles);
  });
});

describe("a listed document's state, said in words", () => {
  it("says Draft for a draft, whatever its changes", () => {
    expect(documentState({ ...post, status: "draft" })?.label).toBe("Draft");
    expect(
      documentState({ ...post, status: "draft", pendingChange: true })?.label
    ).toBe("Draft");
  });

  it("says Changed for a published document with unpublished changes", () => {
    expect(
      documentState({ ...post, status: "published", pendingChange: true })
    ).toEqual({ label: "Changed", tone: "warning" });
  });

  it("says Published for a published document with none, and for a Single, which is never checked", () => {
    expect(
      documentState({ ...post, status: "published", pendingChange: false })
    ).toEqual({ label: "Published", tone: "success" });
    expect(documentState({ ...post, status: "published" })?.label).toBe(
      "Published"
    );
  });

  it("says nothing yet of a published document whose check has not answered", () => {
    expect(
      documentState({ ...post, status: "published", pendingChange: null })
    ).toBeNull();
  });

  it("says nothing for a status it does not recognise", () => {
    expect(documentState({ ...post, status: null })).toBeNull();
  });
});
