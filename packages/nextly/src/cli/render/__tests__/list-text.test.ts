/**
 * A list as text: a table, how many of how many, and the command that gets the next page.
 * In color only when asked, so piped output holds no escape code.
 *
 * What would separate a correct list from a plausible broken one: a page read as the whole list
 * (no count, or no next page where there is one); a next-page line that cannot be run as printed;
 * a page the byte cap shortened passed off as complete; and color codes in a pipe.
 */
import { describe, expect, it } from "vitest";

import type { ListPage } from "../json-document";
import { listText } from "../list-text";

const ITEMS = [
  { id: "128", title: "Spring menu is here" },
  { id: "131", title: null },
];
const COLUMNS = ["id", "title"];
const ESCAPE = /\u001b\[/;

function lines(page: ListPage, color = false): string[] {
  return listText({
    items: ITEMS,
    columns: COLUMNS,
    page,
    command: ["posts", "list"],
    color,
  });
}

describe("listText", () => {
  it("at a terminal: the table, then how many of how many and the next page's command, in color", () => {
    const printed = lines(
      { total: 12, limit: 2, next: "c131", truncated: false },
      true
    );
    expect(printed.some(line => ESCAPE.test(line))).toBe(true);
    const plain = printed.map(line => line.replace(/\u001b\[[0-9;]*m/g, ""));
    expect(plain).toEqual([
      "id   title",
      "───  ───────────────────",
      "128  Spring menu is here",
      "131",
      "2 of 12. Next page: nextly posts list --after c131",
    ]);
  });

  it("piped: the same words with no escape code", () => {
    const printed = lines(
      { total: 12, limit: 2, next: "c131", truncated: false },
      false
    );
    expect(printed.join("\n")).not.toMatch(ESCAPE);
    expect(printed.at(-1)).toBe(
      "2 of 12. Next page: nextly posts list --after c131"
    );
  });

  it("the last page: the count, and no next page", () => {
    expect(
      lines({ total: 2, limit: 20, next: null, truncated: false }).at(-1)
    ).toBe("2 of 2.");
  });

  it("a list not counted: how many were shown", () => {
    expect(
      lines({ total: null, limit: 20, next: "c131", truncated: false }).at(-1)
    ).toBe("2 shown. Next page: nextly posts list --after c131");
  });

  it("a page the byte cap cut short says so", () => {
    const printed = lines({
      total: 40,
      limit: 20,
      next: "c131",
      truncated: true,
    });
    expect(printed.at(-1)).toContain("stopped early at its size limit");
  });

  it("an empty list: no table, the count alone", () => {
    expect(
      listText({
        items: [],
        columns: COLUMNS,
        page: { total: 0, limit: 20, next: null, truncated: false },
        command: ["posts", "list"],
        color: false,
      })
    ).toEqual(["0 of 0."]);
  });
});
