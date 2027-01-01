/**
 * Every core operation that works on content or media (`worksOnContentOrMedia`, read from its
 * declaration) is named below by its ID, with whether its handler deletes rows. One that deletes
 * rows must declare `effects.destroys`: that declaration is what makes a person type the site's
 * saved name before it runs on a live site (`cli/site-questions`), so an operation that loses it
 * would be asked a plain y/N, or answered by `--yes`.
 *
 * The tables are written from what each handler does, not copied from its declaration: they are
 * the second, independent statement. The catalog check fails as soon as one is added without a
 * row here. The controls show each kind of problem reported on a list where the answer is known.
 */
import { describe, expect, it } from "vitest";

import { worksOnContentOrMedia } from "../../cli/site-questions";
import { CORE_OPERATIONS } from "../core";
import type { OperationDefinition } from "../definition";
import { assembleOperationList } from "../list";

import { readOperation, writeOperation } from "./fixtures";

/** Core's content and media operations whose handler deletes rows, by ID. */
const DELETES_ROWS: readonly string[] = [
  // Deletes the media item's row, and its files in storage.
  "media.delete",
];

/** Core's content and media operations whose handler deletes no row, by ID. */
const DELETES_NO_ROWS: readonly string[] = [
  // Read the media library.
  "media.list",
  "media.get",
  // Adds a media item's row, and sets its caption and tags.
  "media.upload",
  // Read a collection's entries, and one entry or a Single.
  "content.list",
  "content.get",
  // Create an entry, and change one or a Single: a list's rows that are named go from its column.
  // The change declares destroys all the same: asked to, it writes over a draft's text for good.
  "content.create",
  "content.update",
];

/** What of an operation the check reads. */
type Checked = Pick<
  OperationDefinition,
  "id" | "effects" | "content" | "permission"
>;

/** Each content or media operation in `operations` that neither table names. */
function unlisted(
  operations: readonly Checked[],
  named: readonly string[]
): string[] {
  return operations
    .filter(op => worksOnContentOrMedia(op) && !named.includes(op.id))
    .map(op => `"${op.id}" works on content or media and has no row`);
}

/** Each row of `named` whose operation is not in the list, or works on neither. */
function strayRows(
  byId: ReadonlyMap<string, Checked>,
  named: readonly string[]
): string[] {
  return named.flatMap(id => {
    const op = byId.get(id);
    if (op === undefined) {
      return [`the table names "${id}", which is not in the list`];
    }
    return worksOnContentOrMedia(op)
      ? []
      : [`"${id}" has a row but works on no content or media`];
  });
}

/** Each way `operations` differs from the two tables, as a sentence. */
function destroysProblems(
  operations: readonly Checked[],
  deletes: readonly string[],
  keeps: readonly string[]
): string[] {
  const byId = new Map(operations.map(op => [op.id, op]));
  const lost = deletes
    .filter(id => byId.get(id)?.effects.destroys === false)
    .map(id => `"${id}" deletes rows and does not declare destroys`);
  return [
    ...unlisted(operations, [...deletes, ...keeps]),
    ...strayRows(byId, [...deletes, ...keeps]),
    ...lost,
  ];
}

/** Removes data that exists, and nothing else. */
const DESTROYS = {
  destroys: true,
  idempotent: true,
  outside: false,
  spendsAi: false,
} as const;

describe("content and media operations that delete rows", () => {
  it("each declares destroys, and every one in core's list has a row", async () => {
    const list = await assembleOperationList({ core: CORE_OPERATIONS });
    expect(
      destroysProblems(list.operations, DELETES_ROWS, DELETES_NO_ROWS)
    ).toEqual([]);
  });

  // The controls: the check above is only evidence if it reports each kind of problem.
  const mediaDelete = writeOperation({
    id: "media.delete",
    command: ["media", "delete"],
    effects: DESTROYS,
    permission: { kind: "permission", name: "delete-media" },
  });

  it("passes a media delete that declares destroys", () => {
    expect(destroysProblems([mediaDelete], ["media.delete"], [])).toEqual([]);
  });

  it("reports one that deletes rows and lost its declaration", () => {
    const lost = { ...mediaDelete, effects: { ...DESTROYS, destroys: false } };
    expect(destroysProblems([lost], ["media.delete"], [])).toEqual([
      '"media.delete" deletes rows and does not declare destroys',
    ]);
  });

  it("reports a content operation with no row, and a row with no such operation", () => {
    const entries = readOperation({ id: "entries.list", content: "read" });
    expect(destroysProblems([entries], ["media.purge"], [])).toEqual([
      '"entries.list" works on content or media and has no row',
      'the table names "media.purge", which is not in the list',
    ]);
  });

  it("reports a row for an operation on neither content nor media", () => {
    expect(destroysProblems([readOperation()], [], ["posts.list"])).toEqual([
      '"posts.list" has a row but works on no content or media',
    ]);
  });
});
