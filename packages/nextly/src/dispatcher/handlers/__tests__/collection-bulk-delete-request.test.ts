/**
 * What the collections' bulk delete hands its service: the request as it was read, and which
 * collections and Singles the person asking may know of, by the decision their own lists are
 * scoped by. Anything the request says that the delete does not know is refused, not passed over.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

const readableOwners = vi.hoisted(() => vi.fn());
vi.mock("../../helpers/readable-field-owners", async importOriginal => ({
  ...(await importOriginal<
    typeof import("../../helpers/readable-field-owners")
  >()),
  readableOwners,
}));

import { NextlyError } from "../../../errors/nextly-error";
import type { ServiceContainer } from "../../../services";
import { dispatchCollections } from "../collection-dispatcher";

const POSTS = {
  slug: "posts",
  id: "a",
  createdAt: "2026-01-01T00:00:00.000Z",
};

const deleteCollectionsThatCanGo = vi.fn();
const ask = (body: unknown) =>
  dispatchCollections(
    {
      collections: { deleteCollectionsThatCanGo },
    } as unknown as ServiceContainer,
    "bulkDeleteCollections",
    {},
    body
  );

beforeEach(() => {
  vi.clearAllMocks();
  readableOwners.mockResolvedValue({ collection: ["posts"], single: [] });
  deleteCollectionsThatCanGo.mockResolvedValue({
    success: true,
    statusCode: 200,
    message: "Deleted 1 collection.",
    data: { deleted: [{ id: "a", slug: "posts" }], notDeleted: [] },
  });
});

describe("the collections' bulk delete request", () => {
  it("goes on with the confirmed counts and what its reader may know of", async () => {
    const confirmedEntries = [{ collection: "posts", count: 2 }];

    await ask({ collections: [POSTS], confirmedEntries });

    expect(deleteCollectionsThatCanGo).toHaveBeenCalledWith({
      collections: [POSTS],
      confirmedEntries,
      readable: { collection: ["posts"], single: [] },
    });
  });

  it.each([
    ["beside the collections", { collections: [POSTS], dryRun: true }],
    ["of a collection", { collections: [{ ...POSTS, count: 0 }] }],
    [
      "of a count",
      {
        collections: [POSTS],
        confirmedEntries: [{ collection: "posts", count: 0, exact: true }],
      },
    ],
  ])("is refused where it says something unknown %s", async (_where, body) => {
    const refused = await ask(body).then(
      () => undefined,
      (error: unknown) => error
    );

    expect(NextlyError.is(refused) && refused.code).toBe("VALIDATION_ERROR");
    expect(deleteCollectionsThatCanGo).not.toHaveBeenCalled();
  });
});
