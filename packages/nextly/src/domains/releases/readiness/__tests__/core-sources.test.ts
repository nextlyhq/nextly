/**
 * Core's release checks, one rule at a time.
 *
 * Each case runs one source over members built to trip exactly its rule, with
 * a control the rule must leave alone, so a source that reported everything —
 * or nothing — cannot pass.
 */
import { afterEach, describe, expect, it, vi } from "vitest";

import { editorial } from "../../../workflows/__tests__/helpers/step-workflows";
import { publishWorkflows } from "../../../workflows/registry";
import { documentRefKey } from "../../releases-repository";
import type { ReleaseCheckSource } from "../check-sources";
import {
  CORE_AUTHOR_SOURCE,
  CORE_COMPANION_STATUS_SOURCE,
  CORE_EXISTS_SOURCE,
  CORE_HELD_DRAFTS_SOURCE,
  CORE_LIFECYCLE_SOURCE,
  CORE_OTHER_RELEASE_SOURCE,
  CORE_PERMISSION_SOURCE,
  CORE_RELEASE_CHECK_SOURCES,
  CORE_REMOVED_FROM_CODE_SOURCE,
  CORE_REQUIRED_FIELDS_SOURCE,
  registerCoreReleaseCheckSources,
  registeredReleaseCheckSources,
} from "../core-sources";
import { clearReleaseCheckSourcesForTests } from "../check-sources";

import { member, perEntry, reads, release } from "./helpers/readiness-fixtures";

async function run<Code extends string>(
  source: ReleaseCheckSource<Code>,
  members: ReturnType<typeof member>[],
  over: Parameters<typeof reads>[0] = {},
  releaseOver: Parameters<typeof release>[0] = {}
) {
  return source.check(members, {
    release: release(releaseOver),
    now: new Date(),
    reads: reads(over),
  });
}

describe("core.author", () => {
  it("reports each reason the run would stop on, in the drain's order", async () => {
    const found = await run(
      CORE_AUTHOR_SOURCE,
      [
        member("fine"),
        member("authorless", { createdBy: null }),
        member("gone", { createdBy: "deleted-user" }),
        // Locale-scoped AND authorless: the drain stops on the locale first.
        member("locale", { locale: "de", createdBy: null }),
      ],
      { liveAuthors: async ids => new Set(ids.filter(id => id === "author")) }
    );
    expect(found).toEqual([
      { memberId: "authorless", code: "NO_AUTHOR" },
      { memberId: "gone", code: "AUTHOR_GONE" },
      { memberId: "locale", code: "LOCALE_SCOPED" },
    ]);
  });

  it("asks once for every author in the batch", async () => {
    const liveAuthors = vi.fn(async (ids: readonly string[]) => new Set(ids));
    await run(
      CORE_AUTHOR_SOURCE,
      [member("a"), member("b"), member("c", { createdBy: "other" })],
      { liveAuthors }
    );
    expect(liveAuthors).toHaveBeenCalledTimes(1);
    expect([...(liveAuthors.mock.calls[0]?.[0] ?? [])].sort()).toEqual([
      "author",
      "other",
    ]);
  });
});

describe("core.permission", () => {
  it("reports the members whose author may not perform their action", async () => {
    const found = await run(
      CORE_PERMISSION_SOURCE,
      [
        member("goes-live", { action: "publish" }),
        member("comes-down", { action: "unpublish" }),
      ],
      // May publish, may not unpublish.
      {
        mayPerform: async (_user, _scope, action, entryIds) =>
          new Set(action === "publish" ? entryIds : []),
      }
    );
    expect(found).toEqual([
      { memberId: "comes-down", code: "AUTHOR_MAY_NOT_ACT" },
    ]);
  });

  it("asks once per author, scope and action, as the run's author", async () => {
    const mayPerform = vi.fn(
      async (
        _user: unknown,
        _scope: unknown,
        _action: unknown,
        entryIds: readonly string[]
      ) => new Set(entryIds)
    );
    const actingAs = vi.fn(async (id: string) => ({ id, roles: ["editor"] }));
    await run(
      CORE_PERMISSION_SOURCE,
      [
        member("a"),
        member("b"),
        member("c", { createdBy: "other" }),
        member("d", { scopeSlug: "pages" }),
        member("e", { action: "unpublish" }),
      ],
      { mayPerform, actingAs }
    );
    // Four distinct (author, scope, action) groups out of five members, and
    // two distinct authors resolved.
    expect(mayPerform).toHaveBeenCalledTimes(4);
    expect(actingAs).toHaveBeenCalledTimes(2);
    expect(mayPerform).toHaveBeenCalledWith(
      { id: "author", roles: ["editor"] },
      expect.objectContaining({ scopeKind: "collection", scopeSlug: "posts" }),
      "publish",
      // The group's documents together, each answered on its own.
      ["entry-a", "entry-b"]
    );
  });

  it("leaves members the run cannot act for to core.author", async () => {
    const mayPerform = vi.fn(async () => new Set<string>());
    const found = await run(
      CORE_PERMISSION_SOURCE,
      [
        member("authorless", { createdBy: null }),
        member("locale", { locale: "de" }),
        member("gone", { createdBy: "deleted-user" }),
      ],
      {
        mayPerform,
        actingAs: async id => (id === "deleted-user" ? null : { id }),
      }
    );
    expect(found).toEqual([]);
    expect(mayPerform).not.toHaveBeenCalled();
  });
});

describe("core.exists", () => {
  it("reports a member whose document is gone", async () => {
    const gone = member("gone");
    const found = await run(CORE_EXISTS_SOURCE, [member("there"), gone], {
      existing: async refs =>
        new Set(
          refs.filter(ref => ref.entryId !== gone.entryId).map(documentRefKey)
        ),
    });
    expect(found).toEqual([{ memberId: "gone", code: "DOCUMENT_GONE" }]);
  });
});

describe("core.lifecycle", () => {
  it("reports documents, going live or coming down, in a scope that lost its lifecycle", async () => {
    const declaresLifecycle = vi.fn(
      async (scope: { scopeSlug: string }) => scope.scopeSlug !== "pages"
    );
    const gone = member("gone", { scopeSlug: "pages" });
    const found = await run(
      CORE_LIFECYCLE_SOURCE,
      [
        member("post"),
        member("live-page", { scopeSlug: "pages" }),
        member("down-page", { scopeSlug: "pages", action: "unpublish" }),
        gone,
      ],
      {
        declaresLifecycle,
        existing: async refs =>
          new Set(
            refs.filter(ref => ref.entryId !== gone.entryId).map(documentRefKey)
          ),
      }
    );
    expect(found).toEqual([
      { memberId: "live-page", code: "NO_LIFECYCLE" },
      { memberId: "down-page", code: "NO_LIFECYCLE" },
    ]);
    // Once per scope.
    expect(declaresLifecycle).toHaveBeenCalledTimes(2);
  });
});

describe("core.companion-status", () => {
  it("reports every document, going live or coming down, in a scope whose translations lack a status", async () => {
    const companionLacksLifecycle = vi.fn(
      async (scope: { scopeSlug: string }) => scope.scopeSlug === "pages"
    );
    const found = await run(
      CORE_COMPANION_STATUS_SOURCE,
      [
        member("post"),
        member("live-page", { scopeSlug: "pages" }),
        member("down-page", { scopeSlug: "pages", action: "unpublish" }),
      ],
      { companionLacksLifecycle }
    );
    expect(found).toEqual([
      { memberId: "live-page", code: "COMPANION_WITHOUT_LIFECYCLE" },
      { memberId: "down-page", code: "COMPANION_WITHOUT_LIFECYCLE" },
    ]);
    expect(companionLacksLifecycle).toHaveBeenCalledTimes(2);
  });
});

describe("core.held-drafts", () => {
  afterEach(() => {
    publishWorkflows(new Map());
  });

  const members = [
    member("goes-live"),
    member("comes-down", { action: "unpublish" }),
    member("fine"),
    // One language only: core.author's to report, and not a write that
    // moves every language.
    member("locale", { locale: "de" }),
  ];

  it("reports a document held in another language as it goes live, not as it comes down", async () => {
    const heldDraftLocales = vi.fn(
      perEntry(id => (id === "entry-fine" ? [] : ["de", "fr"]))
    );
    const found = await run(CORE_HELD_DRAFTS_SOURCE, members, {
      heldDraftLocales,
    });
    expect(found).toEqual([
      {
        memberId: "goes-live",
        code: "DRAFT_HELD_IN_LOCALE",
        detail: { locales: ["de", "fr"] },
      },
    ]);
    // One read for the scope, for the two members whose write asks it.
    expect(heldDraftLocales).toHaveBeenCalledTimes(1);
    expect(heldDraftLocales.mock.calls[0]?.[1]).toEqual([
      "entry-goes-live",
      "entry-fine",
    ]);
  });

  it("reports it coming down too where a workflow is attached", async () => {
    publishWorkflows(
      new Map([
        [
          editorial.slug,
          {
            workflow: editorial,
            definitionHash: "hash",
            configPath: null,
            collections: ["posts"],
            singles: [],
          },
        ],
      ])
    );
    const heldDraftLocales = vi.fn(
      perEntry(id => (id === "entry-fine" ? [] : ["de", "fr"]))
    );
    const found = await run(CORE_HELD_DRAFTS_SOURCE, members, {
      heldDraftLocales,
    });
    expect(found).toEqual([
      {
        memberId: "goes-live",
        code: "DRAFT_HELD_IN_LOCALE",
        detail: { locales: ["de", "fr"] },
      },
      {
        memberId: "comes-down",
        code: "DRAFT_HELD_IN_LOCALE",
        detail: { locales: ["de", "fr"] },
      },
    ]);
    // One read for the scope, for the three members that move every language.
    expect(heldDraftLocales).toHaveBeenCalledTimes(1);
    expect(heldDraftLocales.mock.calls[0]?.[1]).toEqual([
      "entry-goes-live",
      "entry-comes-down",
      "entry-fine",
    ]);
  });
});

describe("core.required-fields", () => {
  it("reports a missing required value apart from any other failure", async () => {
    const found = await run(CORE_REQUIRED_FIELDS_SOURCE, [member("a")], {
      publishProblems: perEntry(() => [
        { path: "title", code: "REQUIRED", message: "Title is required." },
        { path: "slug", code: "PATTERN", message: "Slug is malformed." },
      ]),
    });
    expect(found).toEqual([
      {
        memberId: "a",
        code: "REQUIRED_FIELD_MISSING",
        detail: { fields: ["title"] },
      },
      { memberId: "a", code: "FIELD_INVALID", detail: { fields: ["slug"] } },
    ]);
  });

  it("reports a field the author may no longer write apart from a failing one", async () => {
    const found = await run(CORE_REQUIRED_FIELDS_SOURCE, [member("a")], {
      publishProblems: perEntry(() => [
        { path: "guarded", code: "FORBIDDEN", message: "Not yours." },
        { path: "slug", code: "PATTERN", message: "Slug is malformed." },
      ]),
    });
    expect(found).toEqual([
      {
        memberId: "a",
        code: "FIELD_NOT_PERMITTED",
        detail: { fields: ["guarded"] },
      },
      { memberId: "a", code: "FIELD_INVALID", detail: { fields: ["slug"] } },
    ]);
  });

  it("judges a document coming down as its takedown would be, apart from one going live", async () => {
    const publishProblems = vi.fn(
      perEntry(() => [
        { path: "title", code: "REQUIRED", message: "Title is required." },
      ])
    );
    const found = await run(
      CORE_REQUIRED_FIELDS_SOURCE,
      [member("comes-down", { action: "unpublish" }), member("goes-live")],
      { publishProblems }
    );
    expect(found.map(f => f.memberId).sort()).toEqual([
      "comes-down",
      "goes-live",
    ]);
    expect(publishProblems).toHaveBeenCalledTimes(2);
    expect(publishProblems).toHaveBeenCalledWith(
      expect.objectContaining({ scopeSlug: "posts" }),
      ["entry-comes-down"],
      { id: "author", roles: [] },
      "unpublish"
    );
    expect(publishProblems).toHaveBeenCalledWith(
      expect.objectContaining({ scopeSlug: "posts" }),
      ["entry-goes-live"],
      { id: "author", roles: [] },
      "publish"
    );
  });

  it("reports nothing for a document that passes", async () => {
    expect(await run(CORE_REQUIRED_FIELDS_SOURCE, [member("a")])).toEqual([]);
  });
});

describe("reads batched by scope", () => {
  /** Twelve members, alternating between two collections. */
  const twelve = Array.from({ length: 12 }, (_, i) =>
    member(`m${i}`, { scopeSlug: i % 2 === 0 ? "posts" : "pages" })
  );

  it("asks for held drafts once per scope, naming that scope's members", async () => {
    const heldDraftLocales = vi.fn(perEntry(() => []));
    await run(CORE_HELD_DRAFTS_SOURCE, twelve, { heldDraftLocales });
    expect(heldDraftLocales).toHaveBeenCalledTimes(2);
    expect(
      heldDraftLocales.mock.calls.map(([scope, ids]) => [
        (scope as { scopeSlug: string }).scopeSlug,
        ids.length,
      ])
    ).toEqual([
      ["posts", 6],
      ["pages", 6],
    ]);
  });

  it("asks for publish problems once per scope and author", async () => {
    const publishProblems = vi.fn(perEntry(() => []));
    const twoAuthors = twelve.map((m, i) =>
      i < 4 ? { ...m, createdBy: "other" } : m
    );
    await run(CORE_REQUIRED_FIELDS_SOURCE, twoAuthors, { publishProblems });
    // (author, posts), (other, posts), (author, pages), (other, pages).
    expect(publishProblems).toHaveBeenCalledTimes(4);
    expect(
      publishProblems.mock.calls
        .map(([, ids]) => ids.length)
        .reduce((a, b) => a + b, 0)
    ).toBe(12);
  });
});

describe("core.other-release", () => {
  const LATER = new Date("2026-06-02T09:00:00Z");
  const SOONER = new Date("2026-06-01T09:00:00Z");

  function heldElsewhere(scheduledAt: Date, alsoHere = false) {
    return {
      scheduledMemberships: async (refs: readonly { entryId: string }[]) =>
        new Map(
          refs.map(ref => [
            documentRefKey({
              scopeKind: "collection",
              scopeSlug: "posts",
              entryId: ref.entryId,
              locale: null,
            }),
            [
              {
                memberId: "elsewhere",
                releaseId: "r2",
                action: "unpublish" as const,
                scheduledAt,
                createdAt: new Date("2026-01-01T00:00:00Z"),
              },
              ...(alsoHere
                ? [
                    {
                      memberId: "a",
                      releaseId: "r1",
                      action: "publish" as const,
                      scheduledAt: SOONER,
                      createdAt: new Date("2026-01-01T00:00:00Z"),
                    },
                  ]
                : []),
            ],
          ])
        ),
    };
  }

  it("names the other release, and this one as the winner when it runs later", async () => {
    const found = await run(
      CORE_OTHER_RELEASE_SOURCE,
      [member("a")],
      heldElsewhere(SOONER, true),
      { scheduledAt: LATER, state: "scheduled" }
    );
    // This release's own membership is not "another release".
    expect(found).toEqual([
      {
        memberId: "a",
        code: "IN_OTHER_RELEASE",
        detail: { releaseId: "r2", winningReleaseId: "r1" },
      },
    ]);
  });

  it("names the other release as the winner when it runs later", async () => {
    const found = await run(
      CORE_OTHER_RELEASE_SOURCE,
      [member("a")],
      heldElsewhere(LATER),
      { scheduledAt: SOONER, state: "scheduled" }
    );
    expect(found[0]?.detail).toEqual({
      releaseId: "r2",
      winningReleaseId: "r2",
    });
  });

  it("names no winner while this release has no instant", async () => {
    const found = await run(
      CORE_OTHER_RELEASE_SOURCE,
      [member("a")],
      heldElsewhere(LATER)
    );
    expect(found[0]?.detail).toEqual({
      releaseId: "r2",
      winningReleaseId: null,
    });
  });

  it("is a soft finding, and the only one of core's", () => {
    expect(
      CORE_RELEASE_CHECK_SOURCES.filter(s => s.severity === "soft").map(
        s => s.key
      )
    ).toEqual(["core.other-release"]);
  });
});

describe("core.removed-from-code", () => {
  it("reports every document of a collection or Single removed from code, naming it, and no other", async () => {
    // Removed: the `old-posts` collection and the `banner` Single. A
    // collection and a Single of the same slugs' kind that are declared are
    // the controls. Locale-scoped and authorless members are reported too:
    // nobody can write to a removed entity.
    const removed = new Set(["collection:old-posts", "single:banner"]);
    const removedFromCode = vi.fn(
      async (scope: { scopeKind: string; scopeSlug: string }) =>
        removed.has(`${scope.scopeKind}:${scope.scopeSlug}`)
    );
    const found = await run(
      CORE_REMOVED_FROM_CODE_SOURCE,
      [
        member("kept"),
        member("old", { scopeSlug: "old-posts" }),
        member("old-down", { scopeSlug: "old-posts", action: "unpublish" }),
        member("old-de", { scopeSlug: "old-posts", locale: "de" }),
        member("old-authorless", { scopeSlug: "old-posts", createdBy: null }),
        member("banner", { scopeKind: "single", scopeSlug: "banner" }),
        member("kept-single", { scopeKind: "single", scopeSlug: "header" }),
        // The same slug in the other registry is a different entity.
        member("posts-single", { scopeKind: "single", scopeSlug: "old-posts" }),
      ],
      { removedFromCode }
    );
    const of = (kind: string, slug: string) => ({ kind, slug });
    expect(found).toEqual([
      {
        memberId: "old",
        code: "ENTITY_REMOVED_FROM_CODE",
        detail: of("collection", "old-posts"),
      },
      {
        memberId: "old-down",
        code: "ENTITY_REMOVED_FROM_CODE",
        detail: of("collection", "old-posts"),
      },
      {
        memberId: "old-de",
        code: "ENTITY_REMOVED_FROM_CODE",
        detail: of("collection", "old-posts"),
      },
      {
        memberId: "old-authorless",
        code: "ENTITY_REMOVED_FROM_CODE",
        detail: of("collection", "old-posts"),
      },
      {
        memberId: "banner",
        code: "ENTITY_REMOVED_FROM_CODE",
        detail: of("single", "banner"),
      },
    ]);
    // Once per scope: five scopes, five questions.
    expect(removedFromCode).toHaveBeenCalledTimes(5);
  });

  it("is the only problem asked about a removed entity's documents, whose tables may be gone", async () => {
    // Every read of a document's own tables fails for `old-posts`, as it does
    // once its tables are dropped, and for `retired-posts`, which a migration
    // retired; `posts` is declared, and its document is gone. `core.exists`
    // reports that one, and the retired entity's without reading for it.
    const gone = (scope: { scopeSlug: string }) => {
      if (scope.scopeSlug !== "posts") throw new Error("no such table");
    };
    const over = {
      removedFromCode: async (scope: { scopeSlug: string }) =>
        scope.scopeSlug === "old-posts",
      entityGone: async (scope: { scopeSlug: string }) =>
        scope.scopeSlug === "retired-posts",
      existing: async (refs: readonly { scopeSlug: string }[]) => {
        refs.forEach(gone);
        return new Set<string>();
      },
      mayPerform: async (
        _user: unknown,
        scope: { scopeSlug: string },
        _action: unknown,
        entryIds: readonly string[]
      ) => {
        gone(scope);
        return new Set(entryIds);
      },
      declaresLifecycle: async (scope: { scopeSlug: string }) => {
        gone(scope);
        return true;
      },
      companionLacksLifecycle: async (scope: { scopeSlug: string }) => {
        gone(scope);
        return false;
      },
      heldDraftLocales: async (
        scope: { scopeSlug: string },
        entryIds: readonly string[]
      ) => {
        gone(scope);
        return new Map(entryIds.map(id => [id, [] as string[]]));
      },
      publishProblems: async (
        scope: { scopeSlug: string },
        entryIds: readonly string[]
      ) => {
        gone(scope);
        return new Map(entryIds.map(id => [id, []]));
      },
    } as Parameters<typeof reads>[0];
    const members = [
      member("old", { scopeSlug: "old-posts" }),
      member("retired", { scopeSlug: "retired-posts" }),
      member("post", { scopeSlug: "posts" }),
    ];
    for (const source of [
      CORE_PERMISSION_SOURCE,
      CORE_LIFECYCLE_SOURCE,
      CORE_COMPANION_STATUS_SOURCE,
      CORE_HELD_DRAFTS_SOURCE,
      CORE_REQUIRED_FIELDS_SOURCE,
    ]) {
      expect(await run(source, members, over), source.key).toEqual([]);
    }
    expect(await run(CORE_EXISTS_SOURCE, members, over)).toEqual([
      { memberId: "retired", code: "DOCUMENT_GONE" },
      { memberId: "post", code: "DOCUMENT_GONE" },
    ]);
  });

  it("is a hard source of core's, checked after the document's existence", () => {
    const keys = CORE_RELEASE_CHECK_SOURCES.map(s => s.key);
    expect(CORE_REMOVED_FROM_CODE_SOURCE.severity).toBe("hard");
    expect(keys.indexOf("core.removed-from-code")).toBe(
      keys.indexOf("core.exists") + 1
    );
  });
});

describe("the registered sources", () => {
  it("refuse to answer without core's, rather than read as ready", () => {
    clearReleaseCheckSourcesForTests();
    expect(() => registeredReleaseCheckSources()).toThrow(
      expect.objectContaining({ code: "INTERNAL_ERROR" })
    );
    registerCoreReleaseCheckSources();
    expect(registeredReleaseCheckSources().map(s => s.key)).toEqual(
      CORE_RELEASE_CHECK_SOURCES.map(s => s.key)
    );
  });
});
