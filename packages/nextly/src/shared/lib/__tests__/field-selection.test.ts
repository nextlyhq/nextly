/**
 * The one meaning of a read's `select`, shared by collection and Single reads.
 */
import { describe, expect, it } from "vitest";

import { NextlyError } from "../../../errors/nextly-error";
import {
  applyFieldSelection,
  assertOmittedFieldsKnown,
  omittedFieldPaths,
  selectedFieldPaths,
  selectedTopLevelFields,
  selectionKeepsField,
} from "../field-selection";

const entry = {
  id: "e1",
  title: "Hello",
  body: "World",
  createdAt: new Date("2026-01-01T00:00:00Z"),
  updatedAt: new Date("2026-01-02T00:00:00Z"),
  first_published_at: null,
  author: { id: "a1", name: "Ann", email: "ann@example.test" },
  tags: [
    { id: "t1", label: "one", colour: "red" },
    { id: "t2", label: "two", colour: "blue" },
  ],
};

const systemKeys = {
  id: "e1",
  createdAt: entry.createdAt,
  updatedAt: entry.updatedAt,
  first_published_at: null,
};

describe("applyFieldSelection", () => {
  it("includes the fields named true, with the id and system timestamps", () => {
    expect(applyFieldSelection(entry, { title: true })).toEqual({
      ...systemKeys,
      title: "Hello",
    });
  });

  it("leaves out a field named false and keeps everything else", () => {
    const { body: _body, ...rest } = entry;
    expect(applyFieldSelection(entry, { body: false })).toEqual(rest);
  });

  it("leaves out every field an all-false selection names", () => {
    expect(
      applyFieldSelection(entry, { body: false, tags: false, author: false })
    ).toEqual({ ...systemKeys, title: "Hello" });
  });

  it("lets the true entries choose when both kinds are present", () => {
    // A false entry for a field not chosen changes nothing.
    expect(applyFieldSelection(entry, { title: true, body: false })).toEqual(
      applyFieldSelection(entry, { title: true })
    );
  });

  it("removes a false dot path from inside a field the true entries chose", () => {
    expect(
      applyFieldSelection(entry, { author: true, "author.email": false })
    ).toEqual({ ...systemKeys, author: { id: "a1", name: "Ann" } });
  });

  it("keeps the id and system timestamps even when they are named false", () => {
    expect(
      applyFieldSelection(entry, {
        id: false,
        createdAt: false,
        updatedAt: false,
        first_published_at: false,
        body: false,
      })
    ).toMatchObject(systemKeys);
  });

  it("leaves out a false dot path inside an object and inside each row of a list", () => {
    const selected = applyFieldSelection(entry, {
      "author.email": false,
      "tags.colour": false,
    });
    expect(selected.author).toEqual({ id: "a1", name: "Ann" });
    expect(selected.tags).toEqual([
      { id: "t1", label: "one" },
      { id: "t2", label: "two" },
    ]);
    expect(selected.title).toBe("Hello");
  });

  it("keeps a nested id when a dot path names it false, as an included path keeps it", () => {
    expect(applyFieldSelection(entry, { "author.id": false }).author).toEqual(
      entry.author
    );
  });

  it("never changes the entry it was given", () => {
    const before = structuredClone(entry);
    applyFieldSelection(entry, { body: false, "author.email": false });
    applyFieldSelection(entry, { "tags.colour": false });
    expect(entry).toEqual(before);
  });

  it("leaves the entry whole when the selection is empty", () => {
    expect(applyFieldSelection(entry, {})).toBe(entry);
  });

  it("selects a dot path inside an object and inside each row of a list", () => {
    expect(
      applyFieldSelection(entry, { "author.name": true, "tags.label": true })
    ).toMatchObject({
      author: { id: "a1", name: "Ann" },
      tags: [
        { id: "t1", label: "one" },
        { id: "t2", label: "two" },
      ],
    });
    const selected = applyFieldSelection(entry, { "author.name": true });
    expect(selected.author).not.toHaveProperty("email");
  });
});

describe("selectedFieldPaths, omittedFieldPaths and selectedTopLevelFields", () => {
  it("name the included paths, and each path's top-level field once", () => {
    const select = { title: true, body: false, "author.name": true };
    expect(selectedFieldPaths(select)).toEqual(["title", "author.name"]);
    expect(selectedFieldPaths(undefined)).toEqual([]);
    expect([
      ...selectedTopLevelFields({ ...select, "author.email": true }),
    ]).toEqual(["title", "author"]);
  });

  it("name the left-out paths", () => {
    expect(
      omittedFieldPaths({ title: true, body: false, "author.bio": false })
    ).toEqual(["body", "author.bio"]);
    expect(omittedFieldPaths(undefined)).toEqual([]);
  });
});

describe("selectionKeepsField", () => {
  it("keeps every field when nothing is selected", () => {
    expect(selectionKeepsField(undefined, "body")).toBe(true);
    expect(selectionKeepsField({}, "body")).toBe(true);
  });

  it("keeps only the chosen fields when a true entry chooses", () => {
    expect(selectionKeepsField({ title: true }, "title")).toBe(true);
    expect(selectionKeepsField({ "author.name": true }, "author")).toBe(true);
    expect(selectionKeepsField({ title: true }, "body")).toBe(false);
  });

  it("drops a field named false, and keeps one only partly left out", () => {
    expect(selectionKeepsField({ body: false }, "body")).toBe(false);
    expect(selectionKeepsField({ body: false }, "title")).toBe(true);
    expect(selectionKeepsField({ "author.bio": false }, "author")).toBe(true);
  });
});

describe("assertOmittedFieldsKnown", () => {
  const fields = [
    { name: "title", type: "text" },
    { name: "body", type: "text" },
    // A group with no name stores its fields where it sits.
    { type: "row", fields: [{ name: "summary", type: "text" }] },
  ];

  /** The refusal's errors, or null when it does not refuse. */
  function refusal(
    select: Record<string, boolean>,
    entity: "collection" | "single" = "collection"
  ) {
    try {
      assertOmittedFieldsKnown(select, fields, entity);
      return null;
    } catch (error) {
      expect(error).toBeInstanceOf(NextlyError);
      return (error as NextlyError).publicData as {
        errors: Array<{ path: string; code: string; message: string }>;
      };
    }
  }

  it("accepts false entries naming declared fields, system fields and the id", () => {
    expect(
      refusal({
        body: false,
        summary: false,
        "title.x": false,
        id: false,
        createdAt: false,
        updated_at: false,
        status: false,
      })
    ).toBeNull();
  });

  it("refuses a false entry naming no field, with the path and one message", () => {
    expect(refusal({ bdoy: false, title: false })?.errors).toEqual([
      {
        path: "select.bdoy",
        code: "SELECT_UNKNOWN_FIELD",
        message:
          '"bdoy" is not a field of this collection, so select cannot leave it out.',
      },
    ]);
    expect(refusal({ "nope.inner": false }, "single")?.errors[0]?.message).toBe(
      '"nope.inner" is not a field of this Single, so select cannot leave it out.'
    );
  });

  it("refuses a system column every response strips, in the same words", () => {
    // The owner is never in an answer, so a read must not tell it apart from
    // a field that does not exist.
    expect(refusal({ createdBy: false })?.errors[0]?.message).toBe(
      '"createdBy" is not a field of this collection, so select cannot leave it out.'
    );
  });

  it("leaves unknown true entries alone", () => {
    expect(refusal({ nosuchfield: true })).toBeNull();
    expect(refusal({})).toBeNull();
  });
});
