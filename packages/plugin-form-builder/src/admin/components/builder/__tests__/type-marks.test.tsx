// @vitest-environment jsdom

/**
 * Every type a form offers has a mark of its own in the shared field rows.
 *
 * The marks live in the admin, which cannot read this plugin's catalog, so
 * the two lists can drift: a form type added or renamed in the catalog would
 * quietly get the admin's fallback, its first three letters in capitals. This
 * walks the catalog, so such a type fails here until its mark is decided in
 * the admin's type marks and below.
 *
 * @module admin/components/builder/__tests__/type-marks.test
 */
import { FieldTypeMark } from "@nextlyhq/plugin-sdk/admin";
import { cleanup, render, screen } from "@testing-library/react";
import { FORM_FIELD_TYPE_CATALOG } from "nextly/field-catalog";
import { afterEach, describe, expect, it } from "vitest";

afterEach(cleanup);

/** The mark decided for each form type. */
const FORM_TYPE_MARKS: Readonly<Record<string, string>> = {
  text: "Aa",
  textarea: "¶",
  number: "123",
  email: "@",
  url: "URL",
  phone: "TEL",
  select: "SEL",
  radio: "OPT",
  checkbox: "✓",
  date: "DATE",
  time: "TIME",
  file: "FILE",
  hidden: "HID",
  consent: "OK",
};

/**
 * The types whose decided mark is also their first three letters. Any other
 * type showing its letters has fallen through to the fallback.
 */
const MARKED_BY_THEIR_LETTERS = new Set(["select", "url", "hidden"]);

function fallbackMark(type: string): string {
  return type
    .replace(/[^a-z]/gi, "")
    .slice(0, 3)
    .toUpperCase();
}

function markOf(type: string): string {
  render(<FieldTypeMark type={type} />);
  const text = screen.getByTestId("field-type-mark").textContent ?? "";
  cleanup();
  return text;
}

describe("the form types' marks in the shared field rows", () => {
  it("has a mark decided for every type in the form catalog, and no other", () => {
    const catalogTypes = FORM_FIELD_TYPE_CATALOG.map(entry => entry.type);
    expect([...catalogTypes].sort()).toEqual(
      Object.keys(FORM_TYPE_MARKS).sort()
    );
  });

  it.each(FORM_FIELD_TYPE_CATALOG.map(entry => entry.type))(
    "draws %s with its own mark",
    type => {
      const mark = markOf(type);
      expect(mark).toBe(FORM_TYPE_MARKS[type]);
      if (!MARKED_BY_THEIR_LETTERS.has(type)) {
        expect(mark).not.toBe(fallbackMark(type));
      }
    }
  );
});
