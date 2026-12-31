/**
 * The id a restore keeps: the entry's own, on every collection, whatever its
 * options, where a person's create keeps a supplied id only on a collection
 * that opted in.
 */
import { describe, expect, it } from "vitest";

import { NextlyError } from "../../../../errors/nextly-error";
import { keptEntryId, resolveEntryId } from "../collection-id";

const V4 = "0b7f3a52-6c1e-4d3a-9f0e-2a4b6c8d0e1f";
const V7 = "01936f1e-8c2a-7b3d-9e4f-5a6b7c8d9e0f";

/** The validation issues a refusal carries, or a failure if it was no refusal. */
function issuesOf(run: () => unknown): unknown {
  try {
    run();
  } catch (error) {
    if (!NextlyError.is(error)) throw error;
    return (error.publicData as { errors?: unknown } | undefined)?.errors;
  }
  throw new Error("expected a refusal");
}

describe("the id a restore keeps", () => {
  it("keeps a random id", () => {
    expect(keptEntryId(V4)).toBe(V4);
  });

  it("keeps a time-ordered id", () => {
    expect(keptEntryId(V7)).toBe(V7);
  });

  it("CONTROL: a person's create on a collection that did not opt in gets a fresh id instead", () => {
    expect(resolveEntryId({}, V4)).not.toBe(V4);
  });

  it("CONTROL: a person's create on a time-ordered collection refuses a random id the restore keeps", () => {
    expect(() =>
      resolveEntryId({ idType: "uuidv7", allowIdOnCreate: true }, V4)
    ).toThrow();
  });

  it.each([
    ["text that is no UUID", "post-1"],
    ["a number", 42],
    ["nothing", null],
    ["no value", undefined],
    ["a UUID with text around it", ` ${V4}`],
  ])("refuses %s, naming the id", (_label, supplied) => {
    expect(issuesOf(() => keptEntryId(supplied))).toEqual([
      { path: "id", code: "INVALID", message: "id must be a UUID." },
    ]);
  });
});
