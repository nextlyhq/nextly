/**
 * One CSV cell as the usage download writes it: quoted where a comma, a
 * quote or a line break would split it, and opened as text by a spreadsheet
 * where it would otherwise run as a formula.
 */
import { describe, expect, it } from "vitest";

import { csvCell } from "./csv";

describe("a usage CSV cell", () => {
  it("gives text a spreadsheet would run as a formula a leading quote", () => {
    expect(csvCell('=HYPERLINK("http://x")')).toBe(
      '"\'=HYPERLINK(""http://x"")"'
    );
    expect(csvCell("+1+2")).toBe("'+1+2");
    expect(csvCell("-2+3")).toBe("'-2+3");
    expect(csvCell("@SUM(A1)")).toBe("'@SUM(A1)");
    expect(csvCell("\tlead")).toBe("'\tlead");
    // A task owner's scope starts with "@" too, and is guarded the same.
    expect(csvCell("@acme/seo")).toBe("'@acme/seo");
  });

  it("quotes a cell holding a comma, a quote or a line break, doubling its quotes", () => {
    expect(csvCell("a,b")).toBe('"a,b"');
    expect(csvCell('say "hi"')).toBe('"say ""hi"""');
    expect(csvCell("two\nlines")).toBe('"two\nlines"');
  });

  it("writes plain text, numbers and empty cells as they are", () => {
    expect(csvCell("meta-description")).toBe("meta-description");
    expect(csvCell(12_500)).toBe("12500");
    expect(csvCell(null)).toBe("");
    expect(csvCell(undefined)).toBe("");
  });
});
