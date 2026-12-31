/**
 * Every review-state write records the workflow its caller wrote it under, as the caller names it,
 * and a write over an existing state never replaces a recorded slug with null: a state whose slug
 * is lost reads as the current workflow's, and would keep an approval given under another.
 *
 * Read from what each write sends the database, through a stand-in that keeps it.
 */
import { describe, expect, it } from "vitest";

import {
  createReviewState,
  restampReviewStates,
  updateReviewState,
  type ReviewPart,
  type ReviewStatesDb,
} from "../review-state-repository";

const PART: ReviewPart = {
  scopeKind: "collection",
  scopeSlug: "posts",
  entryId: "e1",
  part: null,
};

/** A database that keeps what each write sends and answers that one row was written. */
function recording() {
  const sent: Record<string, unknown>[] = [];
  const db = {
    insert: (_table: string, row: Record<string, unknown>) => {
      sent.push(row);
      return Promise.resolve(undefined);
    },
    updateCount: (_table: string, set: Record<string, unknown>) => {
      sent.push(set);
      return Promise.resolve(1);
    },
  } as unknown as ReviewStatesDb;
  return { db, sent };
}

describe("the workflow a review-state write records", () => {
  it("is the one the caller names, on a first state and on each write over one", async () => {
    const { db, sent } = recording();
    await createReviewState(
      db,
      PART,
      { stage: "drafting", enteredAt: new Date(), definitionHash: "h1" },
      "review"
    );
    await updateReviewState(db, PART, 1, { stage: "inReview" }, "review");
    await restampReviewStates(db, PART, "h1", "h2", "review");

    expect(sent.map(each => each.workflow)).toEqual([
      "review",
      "review",
      "review",
    ]);
  });

  it("is never replaced with null by a write over an existing state", async () => {
    const { db, sent } = recording();
    await updateReviewState(db, PART, 1, { stage: "inReview" }, null);
    await restampReviewStates(db, PART, "h1", "h2", null);

    for (const set of sent) expect(set).not.toHaveProperty("workflow");
  });
});
