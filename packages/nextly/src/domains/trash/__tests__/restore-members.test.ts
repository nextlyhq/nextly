/**
 * The order a restore puts back the entries a cascade took: each after the entries its required
 * relations name, otherwise in the order they were found.
 *
 * What would separate a sound order from a broken one: the found order kept where a required
 * relation names an entry found later (its insert would fail the relation's foreign key), an
 * optional relation reordering what needs no reordering, and a cycle dropping or repeating an entry.
 *
 * @module domains/trash/__tests__/restore-members.test
 */
import { describe, expect, it } from "vitest";

import { keepRow } from "../kept-values";
import { inPutBackOrder, type RestoreMember } from "../restore-members";
import type { RelationColumns } from "../restore-relations";

const REVIEWS = "reviews";
const CHAPTERS = "chapters";

/** Each collection's relation columns: a review's chapter, required or not; a chapter's next. */
const COLUMNS: RelationColumns = new Map([
  [
    `dc_${REVIEWS}`,
    new Map([["aboutChapter", { field: "aboutChapter", slug: CHAPTERS }]]),
  ],
  [`dc_${CHAPTERS}`, new Map([["next", { field: "next", slug: CHAPTERS }]])],
]);

/** A kept entry of `slug` with its own row holding `row`, whose `required` fields must hold a value. */
function member(
  slug: string,
  id: string,
  row: Record<string, string>,
  required: string[] = []
): RestoreMember {
  const tableName = `dc_${slug}`;
  return {
    kept: {
      collection: slug,
      tableName,
      entryId: id,
      stored: {
        tables: [{ table: tableName, rows: [keepRow({ id, ...row })] }],
        links: [],
        languageRevisions: [],
        incoming: [],
      },
    },
    slug,
    collection: { tableName, fields: [], lifecycle: false },
    sensitive: new Set(),
    columns: COLUMNS,
    required: new Set(required),
  };
}

const ids = (members: readonly RestoreMember[]) =>
  members.map(each => each.kept.entryId);

describe("inPutBackOrder", () => {
  it("puts an entry after one found later that its required relation names", () => {
    const review = member(REVIEWS, "r1", { aboutChapter: "c1" }, [
      "aboutChapter",
    ]);
    const chapter = member(CHAPTERS, "c1", {});

    expect(ids(inPutBackOrder([review, chapter]))).toEqual(["c1", "r1"]);
  });

  it("keeps the order found where a relation that may be empty names a later entry", () => {
    const review = member(REVIEWS, "r1", { aboutChapter: "c1" });
    const chapter = member(CHAPTERS, "c1", {});

    expect(ids(inPutBackOrder([review, chapter]))).toEqual(["r1", "c1"]);
  });

  it("keeps the order found for entries with no relation between them", () => {
    const members = [
      member(CHAPTERS, "c1", {}),
      member(CHAPTERS, "c2", {}),
      member(CHAPTERS, "c3", {}),
    ];

    expect(ids(inPutBackOrder(members))).toEqual(["c1", "c2", "c3"]);
  });

  it("puts each entry back once, in the order found, where required relations form a cycle", () => {
    const first = member(CHAPTERS, "c1", { next: "c2" }, ["next"]);
    const second = member(CHAPTERS, "c2", { next: "c1" }, ["next"]);

    expect(ids(inPutBackOrder([first, second]))).toEqual(["c1", "c2"]);
  });

  it("ignores a required relation to an entry outside the group", () => {
    const review = member(REVIEWS, "r1", { aboutChapter: "elsewhere" }, [
      "aboutChapter",
    ]);
    const chapter = member(CHAPTERS, "c1", {});

    expect(ids(inPutBackOrder([review, chapter]))).toEqual(["r1", "c1"]);
  });
});
