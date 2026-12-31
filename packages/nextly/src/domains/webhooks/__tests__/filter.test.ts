import { describe, it, expect } from "vitest";

import { matchesFilter } from "../filter";
import type { FilterSpec, WebhookEvent } from "../types";

function envelope(overrides: Partial<WebhookEvent> = {}): WebhookEvent {
  return {
    id: "evt_1",
    type: "entry.updated",
    specversion: "1",
    timestamp: "2026-07-18T00:00:00.000Z",
    resource: { kind: "entry", collection: "posts", id: "p1" },
    data: { id: "p1" },
    previous: null,
    changedFields: ["status"],
    ...overrides,
  };
}

describe("matchesFilter", () => {
  it("matches everything when the filter is null or undefined", () => {
    expect(matchesFilter(null, envelope())).toBe(true);
    expect(matchesFilter(undefined, envelope())).toBe(true);
  });

  it("fails closed on an unknown filter version", () => {
    const v2 = {
      version: 2,
      type: "expression",
      expr: "true",
    } as FilterSpec;
    expect(matchesFilter(v2, envelope())).toBe(false);
  });

  describe("eventTypes (OR)", () => {
    it("matches when the envelope type is listed", () => {
      const f: FilterSpec = {
        version: 1,
        eventTypes: ["entry.created", "entry.updated"],
      };
      expect(matchesFilter(f, envelope({ type: "entry.updated" }))).toBe(true);
    });

    it("rejects when the envelope type is not listed", () => {
      const f: FilterSpec = { version: 1, eventTypes: ["entry.created"] };
      expect(matchesFilter(f, envelope({ type: "entry.updated" }))).toBe(false);
    });

    it("treats an absent or empty eventTypes as any type", () => {
      expect(matchesFilter({ version: 1 }, envelope())).toBe(true);
      expect(matchesFilter({ version: 1, eventTypes: [] }, envelope())).toBe(
        true
      );
    });
  });

  describe("collections", () => {
    it("matches all collections when null, absent, or empty", () => {
      expect(matchesFilter({ version: 1, collections: null }, envelope())).toBe(
        true
      );
      expect(matchesFilter({ version: 1 }, envelope())).toBe(true);
      // An empty array means "no collection constraint", not "match nothing".
      expect(matchesFilter({ version: 1, collections: [] }, envelope())).toBe(
        true
      );
    });

    it("matches only a listed collection", () => {
      const f: FilterSpec = { version: 1, collections: ["posts", "pages"] };
      expect(
        matchesFilter(
          f,
          envelope({ resource: { kind: "entry", collection: "posts" } })
        )
      ).toBe(true);
      expect(
        matchesFilter(
          f,
          envelope({ resource: { kind: "entry", collection: "authors" } })
        )
      ).toBe(false);
    });

    describe("a data run's event", () => {
      /** A `data.imported` event for a run that wrote in these collections and Singles. */
      const runEvent = (
        collections: readonly string[],
        singles: readonly string[] = []
      ): WebhookEvent =>
        envelope({
          type: "data.imported",
          resource: { kind: "run", id: "run-1" },
          data: {
            runId: "run-1",
            kind: "import",
            outcome: "finished",
            collections: Object.fromEntries(
              collections.map(slug => [slug, { created: 1, updated: 0 }])
            ),
            singles: Object.fromEntries(
              singles.map(slug => [slug, { created: 0, updated: 1 }])
            ),
          },
        });

      it("matches when the run wrote in a listed collection", () => {
        const f: FilterSpec = { version: 1, collections: ["posts"] };
        expect(matchesFilter(f, runEvent(["pages", "posts"]))).toBe(true);
      });

      it("rejects when the run wrote in none of the listed collections, nor by a Single's slug", () => {
        const f: FilterSpec = { version: 1, collections: ["authors", "home"] };
        expect(matchesFilter(f, runEvent(["pages", "posts"], ["home"]))).toBe(
          false
        );
      });

      it("rejects, without throwing, a stored event whose counts are not an object", () => {
        const f: FilterSpec = { version: 1, collections: ["posts"] };
        for (const data of [
          null,
          { collections: null },
          { collections: "posts" },
        ]) {
          expect(
            matchesFilter(
              f,
              envelope({
                type: "data.imported",
                resource: { kind: "run", id: "run-1" },
                data: data as unknown as Record<string, unknown>,
              })
            )
          ).toBe(false);
        }
      });
    });

    describe("a release's event", () => {
      /** A release event holding these documents. */
      const releaseEvent = (
        documents: { kind: string; slug: string }[]
      ): WebhookEvent =>
        envelope({
          type: "release.scheduled",
          resource: { kind: "release", id: "rel-1" },
          data: {
            id: "rel-1",
            documents: documents.map((document, n) => ({
              ...document,
              id: `doc-${n}`,
              locale: null,
              action: "publish",
            })),
          },
        });

      it("matches when one of its documents is in a listed collection", () => {
        const f: FilterSpec = { version: 1, collections: ["posts"] };
        expect(
          matchesFilter(
            f,
            releaseEvent([
              { kind: "collection", slug: "pages" },
              { kind: "collection", slug: "posts" },
            ])
          )
        ).toBe(true);
      });

      it("rejects when none of its documents is in a listed collection", () => {
        const f: FilterSpec = { version: 1, collections: ["authors"] };
        expect(
          matchesFilter(
            f,
            releaseEvent([
              { kind: "collection", slug: "pages" },
              { kind: "collection", slug: "posts" },
            ])
          )
        ).toBe(false);
      });

      it("never matches a collection by a Single's slug, as a Single's own event does not", () => {
        const f: FilterSpec = { version: 1, collections: ["homepage"] };
        expect(
          matchesFilter(f, releaseEvent([{ kind: "single", slug: "homepage" }]))
        ).toBe(false);
      });

      it("rejects, without throwing, a stored event whose data is not an object", () => {
        const f: FilterSpec = { version: 1, collections: ["posts"] };
        for (const data of [null, "posts", 3, ["posts"]]) {
          expect(
            matchesFilter(
              f,
              envelope({
                type: "release.scheduled",
                resource: { kind: "release", id: "rel-1" },
                // A stored payload read back in a shape it was never written in.
                data: data as unknown as Record<string, unknown>,
              })
            )
          ).toBe(false);
        }
      });

      it("rejects documents that are not a list", () => {
        const f: FilterSpec = { version: 1, collections: ["posts"] };
        expect(
          matchesFilter(
            f,
            envelope({
              type: "release.scheduled",
              resource: { kind: "release", id: "rel-1" },
              data: { documents: { kind: "collection", slug: "posts" } },
            })
          )
        ).toBe(false);
      });

      it("skips entries that are not documents, and slugs that are not text", () => {
        const f: FilterSpec = { version: 1, collections: ["posts", "3"] };
        const withDocuments = (documents: unknown[]): WebhookEvent =>
          envelope({
            type: "release.scheduled",
            resource: { kind: "release", id: "rel-1" },
            data: { documents },
          });
        expect(
          matchesFilter(
            f,
            withDocuments([null, "posts", 7, { kind: "collection", slug: 3 }])
          )
        ).toBe(false);
        // Positive control: the same list with one real entry of `posts`.
        expect(
          matchesFilter(
            f,
            withDocuments([
              null,
              "posts",
              7,
              { kind: "collection", slug: 3 },
              { kind: "collection", slug: "posts" },
            ])
          )
        ).toBe(true);
      });

      it("rejects a release holding no documents", () => {
        const f: FilterSpec = { version: 1, collections: ["posts"] };
        expect(matchesFilter(f, releaseEvent([]))).toBe(false);
      });
    });

    it("rejects a collection filter when the envelope has no collection", () => {
      const f: FilterSpec = { version: 1, collections: ["posts"] };
      expect(matchesFilter(f, envelope({ resource: { kind: "single" } }))).toBe(
        false
      );
    });
  });

  describe("changedFields", () => {
    it("has no effect when null, absent, or empty", () => {
      expect(
        matchesFilter({ version: 1, changedFields: null }, envelope())
      ).toBe(true);
      expect(matchesFilter({ version: 1 }, envelope())).toBe(true);
      expect(matchesFilter({ version: 1, changedFields: [] }, envelope())).toBe(
        true
      );
    });

    it("matches when any listed field changed", () => {
      const f: FilterSpec = { version: 1, changedFields: ["status", "title"] };
      expect(matchesFilter(f, envelope({ changedFields: ["status"] }))).toBe(
        true
      );
    });

    it("rejects when none of the listed fields changed", () => {
      const f: FilterSpec = { version: 1, changedFields: ["status"] };
      expect(matchesFilter(f, envelope({ changedFields: ["title"] }))).toBe(
        false
      );
    });
  });

  it("requires every present constraint to hold (conjunction)", () => {
    const f: FilterSpec = {
      version: 1,
      eventTypes: ["entry.updated"],
      collections: ["posts"],
      changedFields: ["status"],
    };
    // All three hold.
    expect(
      matchesFilter(
        f,
        envelope({
          type: "entry.updated",
          resource: { kind: "entry", collection: "posts" },
          changedFields: ["status"],
        })
      )
    ).toBe(true);
    // Right type + collection, but the changed field misses.
    expect(
      matchesFilter(
        f,
        envelope({
          type: "entry.updated",
          resource: { kind: "entry", collection: "posts" },
          changedFields: ["title"],
        })
      )
    ).toBe(false);
  });
});
