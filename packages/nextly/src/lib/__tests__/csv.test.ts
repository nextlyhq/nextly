/**
 * The shared CSV helper: every cell that a spreadsheet could read as a formula
 * is guarded, every cell is quoted so separators, quotes and line breaks stay
 * inside it, and text in any script is written as it is.
 *
 * @module lib/__tests__/csv.test
 */
import { describe, expect, it } from "vitest";

import { BYTE_ORDER_MARK, csvCell, csvRow } from "../csv";

describe("csvCell", () => {
  it.each([
    ["=", "=1+2"],
    ["+", "+1"],
    ["-", "-1"],
    ["@", "@SUM(A1)"],
    ["full-width =", "\uFF1D1+2"],
    ["full-width +", "\uFF0B1"],
    ["full-width -", "\uFF0D1"],
    ["full-width @", "\uFF20SUM(A1)"],
    ["tab", "\t=1"],
    ["carriage return", "\r=1"],
    ["line feed", "\n=1"],
    ["|", "|cmd"],
    ["%", "%0A=1"],
  ])("guards a cell starting with %s", (_name, value) => {
    expect(csvCell(value)).toBe(`"'${value.replaceAll('"', '""')}"`);
  });

  it.each([
    ["spaces", "  =1+2"],
    ["a no-break space", "\u00A0=1+2"],
    ["a control character", "\u0001=1+2"],
    ["a delete character", "\u007F@SUM(A1)"],
    ["spaces before |", " |cmd"],
    ["spaces before %", " %0A=1"],
  ])(
    "guards a cell whose first character after %s could start a formula",
    (_name, value) => {
      expect(csvCell(value)).toBe(`"'${value}"`);
    }
  );

  it("leaves a cell alone whose first character after spaces is plain", () => {
    expect(csvCell("  Ada")).toBe(`"  Ada"`);
    expect(csvCell("\u0001Ada")).toBe(`"\u0001Ada"`);
  });

  it("guards OWASP's example and doubles its quotes", () => {
    expect(csvCell('=1+2";=1+2')).toBe(`"'=1+2"";=1+2"`);
  });

  it("guards a joined value as a whole, by its first character only", () => {
    expect(csvCell("=HYPERLINK(1); title")).toBe(`"'=HYPERLINK(1); title"`);
    // A trigger later in the value starts no formula: the cell is quoted, so
    // nothing in it can begin a new cell.
    expect(csvCell("Total =1+2")).toBe(`"Total =1+2"`);
  });

  it("quotes every cell, a plain one included, and keeps separators inside it", () => {
    expect(csvCell("Ada Lovelace")).toBe(`"Ada Lovelace"`);
    expect(csvCell("Ada")).toBe(`"Ada"`);
    expect(csvCell('a, b; "c"\nd')).toBe(`"a, b; ""c""\nd"`);
  });

  it("writes nothing as an empty cell", () => {
    expect(csvCell(null)).toBe(`""`);
    expect(csvCell(undefined)).toBe(`""`);
    expect(csvCell("")).toBe(`""`);
  });

  it.each([
    ["a comma", "Cairo, Egypt", `"Cairo, Egypt"`],
    ["double quotes", 'the "big" one', `"the ""big"" one"`],
    ["a line feed", "first\nsecond", `"first\nsecond"`],
    ["a carriage return and line feed", "first\r\nsecond", `"first\r\nsecond"`],
  ])("keeps %s inside one quoted cell", (_name, value, expected) => {
    expect(csvCell(value)).toBe(expected);
  });

  it("writes Arabic text as it is, its own punctuation included", () => {
    expect(csvCell("مرحبا بالعالم")).toBe(`"مرحبا بالعالم"`);
    // The Arabic comma and semicolon separate nothing in a CSV.
    expect(csvCell("القاهرة، مصر؛ ١٢٣")).toBe(`"القاهرة، مصر؛ ١٢٣"`);
  });

  it("quotes and guards Arabic text as it does any other", () => {
    expect(csvCell('قال "نعم", ثم\nغادر')).toBe(`"قال ""نعم"", ثم\nغادر"`);
    expect(csvCell("=مجموع(أ١)")).toBe(`"'=مجموع(أ١)"`);
  });
});

describe("csvRow", () => {
  it("joins its cells with commas and ends the record with CRLF", () => {
    expect(csvRow(["a", "b"])).toBe(`"a","b"\r\n`);
  });

  it("quotes and guards every cell, and keeps an empty one's place", () => {
    expect(csvRow(['a, "b"\nc', null, "=1+2", undefined, "مرحبا"])).toBe(
      `"a, ""b""\nc","","'=1+2","","مرحبا"\r\n`
    );
  });
});

describe("BYTE_ORDER_MARK", () => {
  it("encodes to the three bytes that mark a file as UTF-8", () => {
    expect([...new TextEncoder().encode(BYTE_ORDER_MARK)]).toEqual([
      0xef, 0xbb, 0xbf,
    ]);
  });

  it("leaves Arabic text whole when the file is read back as UTF-8", () => {
    const bytes = new TextEncoder().encode(
      `${BYTE_ORDER_MARK}${csvRow(["الاسم", "محمد"])}`
    );
    // The decoder takes the mark off, as a spreadsheet does.
    expect(new TextDecoder("utf-8", { fatal: true }).decode(bytes)).toBe(
      `"الاسم","محمد"\r\n`
    );
  });
});
