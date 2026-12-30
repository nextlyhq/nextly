/**
 * A save with moves keeps their values only through its migration file: one the push would apply
 * instead, or one in an app that writes no file, is refused, with a sentence naming why.
 */
import { describe, expect, it, vi } from "vitest";

import { refuseMovesOffTheFile, type PushReason } from "../moves-road";

const moves = [{ from: ["title"], to: ["meta", "title"] }];
const reason = (answer: PushReason) => vi.fn(async () => answer);

function refusal(message: string) {
  return expect.objectContaining({
    publicData: {
      errors: [{ path: "meta.title", code: "FIELD_MOVE_REFUSED", message }],
    },
  });
}

describe("refuseMovesOffTheFile", () => {
  it("asks nothing of a save that moves nothing", async () => {
    const pushReason = reason("carries-values");
    await refuseMovesOffTheFile({
      moves: [],
      writes: false,
      kind: "collection",
      translationChanges: false,
      pushReason,
    });
    expect(pushReason).not.toHaveBeenCalled();
  });

  it("asks nothing of a move that keeps its path, into or out of a group with no name", async () => {
    const pushReason = reason("carries-values");
    await refuseMovesOffTheFile({
      moves: [{ from: ["title"], to: ["title"] }],
      writes: false,
      kind: "collection",
      translationChanges: false,
      pushReason,
    });
    expect(pushReason).not.toHaveBeenCalled();
  });

  it("lets a save whose moves take the file through", async () => {
    await expect(
      refuseMovesOffTheFile({
        moves,
        writes: true,
        kind: "collection",
        translationChanges: false,
        pushReason: reason(null),
      })
    ).resolves.toBeUndefined();
  });

  // The save would take its file, and is refused all the same: its moves are planned where each
  // language's text is kept now, which the same save changes.
  it("refuses moves in a save that turns translation on or off, whatever road it takes", async () => {
    const pushReason = reason(null);
    await expect(
      refuseMovesOffTheFile({
        moves,
        writes: true,
        kind: "collection",
        translationChanges: true,
        pushReason,
      })
    ).rejects.toThrow(
      refusal(
        "Translation is turned on or off for this collection in the same save. Save that change first, then move the field."
      )
    );
    expect(pushReason).not.toHaveBeenCalled();
  });

  it("refuses moves in a save whose other change only the push carries", async () => {
    await expect(
      refuseMovesOffTheFile({
        moves,
        writes: true,
        kind: "collection",
        translationChanges: false,
        pushReason: reason("carries-values"),
      })
    ).rejects.toThrow(
      refusal(
        "Moving a field keeps its values only through the migration file, and this save also makes a change that needs a direct apply. Save the move on its own."
      )
    );
  });

  it("refuses moves in an app that writes no migration file", async () => {
    await expect(
      refuseMovesOffTheFile({
        moves,
        writes: false,
        kind: "collection",
        translationChanges: false,
        pushReason: reason(null),
      })
    ).rejects.toThrow(
      refusal(
        "Moving a field keeps its values only through a migration file, and this app writes none for the Schema Builder."
      )
    );
  });

  // A move that can never be made as it is (a field kept unique, into a group) is told so, where the
  // road would only say it waits: asked first, and of the moves that travel alone.
  describe("with a refusal asked first", () => {
    it("gives the move's own words, at its path", async () => {
      await expect(
        refuseMovesOffTheFile({
          moves,
          writes: true,
          kind: "collection",
          translationChanges: false,
          pushReason: reason("carries-values"),
          refusedFirst: async () => ({
            path: "meta.title",
            message: "title cannot be moved into the group meta: it is unique.",
          }),
        })
      ).rejects.toThrow(
        refusal("title cannot be moved into the group meta: it is unique.")
      );
    });

    it("keeps the road's words where it answers none", async () => {
      await expect(
        refuseMovesOffTheFile({
          moves,
          writes: true,
          kind: "collection",
          translationChanges: false,
          pushReason: reason("carries-values"),
          refusedFirst: async () => undefined,
        })
      ).rejects.toThrow(
        refusal(
          "Moving a field keeps its values only through the migration file, and this save also makes a change that needs a direct apply. Save the move on its own."
        )
      );
    });

    it("is not asked where the save takes the file, or moves nothing that travels", async () => {
      const refusedFirst = vi.fn(async () => ({ path: "x", message: "x" }));
      await refuseMovesOffTheFile({
        moves,
        writes: true,
        kind: "collection",
        translationChanges: false,
        pushReason: reason(null),
        refusedFirst,
      });
      await refuseMovesOffTheFile({
        moves: [{ from: ["title"], to: ["title"] }],
        writes: false,
        kind: "collection",
        translationChanges: false,
        pushReason: reason("carries-values"),
        refusedFirst,
      });
      expect(refusedFirst).not.toHaveBeenCalled();
    });

    it("is asked of the moves that travel alone", async () => {
      const refusedFirst = vi.fn(async () => undefined);
      await refuseMovesOffTheFile({
        moves: [...moves, { from: ["slug"], to: ["slug"] }],
        writes: true,
        kind: "collection",
        translationChanges: false,
        pushReason: reason("carries-values"),
        refusedFirst,
      }).catch(() => undefined);
      expect(refusedFirst).toHaveBeenCalledWith(moves);
    });
  });
});
