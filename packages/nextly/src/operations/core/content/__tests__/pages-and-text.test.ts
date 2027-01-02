/**
 * What a list's page is made of apart from any site: its cursor, where its size cuts it, and the
 * text a person reads.
 *
 * Stored text is anyone's. A title that holds an escape sequence would move the cursor, recolour
 * or hide what a terminal shows, and one that holds a newline would read as another row or field,
 * so what is asserted is that no such character is printed and that the words still are. A mark
 * that turns the direction of text shows a title as another one, so none is printed either, while
 * the marks ordinary Arabic and Hebrew text holds stay where they are.
 */
import { describe, expect, it } from "vitest";

import { cursorOf, cursorRead, listFingerprint } from "../cursor";
import { CONTENT_OPERATIONS } from "../index";
import type { ContentItem, ListOutput } from "../input";
import { howManyFit, PAGE_BYTES } from "../page-cap";
import { itemLines, listColumns } from "../text";

const [list, get] = CONTENT_OPERATIONS;

/** An escape sequence that clears the screen, one that sets the title, a C1 one and a DEL. */
const HOSTILE =
  "Spring\u001b[2J\u001b]0;owned\u0007 menu\u009b31m\u007f\r\nid: forged";

/** Every control character, the line's own end left out. */
const CONTROLS = /\p{Cc}/u;

const page = (
  items: ContentItem[],
  next: string | null = null
): ListOutput => ({
  items,
  meta: { limit: 20, next, total: 45, truncated: false },
});

const listText = (output: ListOutput, again = ["posts", "list"]) =>
  (list.text as (o: ListOutput, s: object) => readonly string[])(output, {
    color: false,
    again,
  });

describe("a list as text", () => {
  it("is a table of the usual columns, the count and the command for the next page", () => {
    expect(
      listText(
        page(
          [
            {
              id: "1",
              title: "Spring",
              slug: "spring",
              status: "published",
              body: { root: {} },
              createdAt: "2026-12-28T10:00:00.000Z",
              _rev: "1",
            },
          ],
          "abc"
        ),
        ["posts", "list", "--sort", "title"]
      )
    ).toEqual([
      "id  title   slug    status     createdAt",
      "──  ──────  ──────  ─────────  ────────────────────────",
      "1   Spring  spring  published  2026-12-28T10:00:00.000Z",
      "1 of 45. Next page: nextly posts list --sort title --after abc",
    ]);
    expect(listText(page([]))).toEqual(["No entries."]);
    // An empty page is the end only where there is no next one.
    expect(listText(page([], "abc"))).toEqual([
      "0 of 45. Next page: nextly posts list --after abc",
    ]);
  });

  it("has a column for each field that was named, and no other", () => {
    const items = [
      { body: "x", id: "1" },
      { body: "y", id: "2", stars: 3 },
    ];
    expect(listColumns(items, ["posts", "list"])).toEqual(["id"]);
    for (const again of [
      ["posts", "list", "--fields", "body,id,stars"],
      ["posts", "list", "--data", '\'{"fields":["body","id","stars"]}\''],
    ]) {
      expect(listColumns(items, again)).toEqual(["body", "id", "stars"]);
    }
  });

  it("says a waiting draft beside the status, and once below the table", () => {
    const waiting = {
      items: [
        { id: "1", status: "published", _draft: "waiting" },
        { id: "2", status: "published" },
      ],
      meta: { limit: 20, next: null, total: 2, truncated: false },
      _note: "for an agent",
    };
    expect(listText(waiting)).toEqual([
      "id  status",
      "──  ────────────────────────",
      "1   published, draft waiting",
      "2   published",
      "2 of 2.",
      "Draft waiting: later changes are saved and not published. Show them with get <id> --draft.",
    ]);
    // Where the status wasn't asked for, the mark has a column of its own.
    expect(
      listText({ ...waiting, items: [{ title: "A", _draft: "waiting" }] }, [
        "posts",
        "list",
        "--fields",
        "title",
      ])[0]
    ).toBe("title  _draft");
  });

  it("prints a hostile title as one row of words", () => {
    const lines = listText(
      page([
        { id: "1", title: HOSTILE },
        { id: "2", title: "Autumn" },
      ])
    );
    // The heading, the rule, two rows and the count: the newline made no row of its own.
    expect(lines).toHaveLength(5);
    for (const line of lines) expect(line).not.toMatch(CONTROLS);
    expect(lines[2]).toContain("Spring");
    expect(lines[2]).toContain("id: forged");
  });

  it("prints a hostile value inside an object as words too", () => {
    const lines = listText(page([{ id: "1", seo: { note: HOSTILE } }]), [
      "posts",
      "list",
      "--fields",
      "id,seo",
    ]);
    for (const line of lines) expect(line).not.toMatch(CONTROLS);
    expect(lines.join("\n")).toContain("forged");
  });
});

describe("one entry as text", () => {
  it("is one field a line, a value of several lines set in under its name", () => {
    expect(
      itemLines({
        id: "1",
        title: "Spring",
        stars: 0,
        featured: false,
        note: null,
        tags: ["a", "b"],
        body: "## Soup\n\nHot.",
      })
    ).toEqual([
      "id: 1",
      "title: Spring",
      "stars: 0",
      "featured: false",
      "note: -",
      'tags: ["a","b"]',
      "body:",
      "  ## Soup",
      "",
      "  Hot.",
    ]);
    expect(get.text).toBeDefined();
  });

  it("says last, apart from the fields, what is to be known of its draft", () => {
    expect(
      itemLines({
        title: "Spring",
        _draft: "waiting",
        _note: "Two\u001b[2J words.",
      })
    ).toEqual(["title: Spring", "", "Two [2J words."]);
  });

  it("prints a hostile value so that none of it reads as another field", () => {
    const lines = itemLines({
      id: "1",
      title: HOSTILE,
      seo: { note: HOSTILE },
    });
    for (const line of lines) expect(line).not.toMatch(CONTROLS);
    expect(lines.filter(line => line.startsWith("id:"))).toEqual(["id: 1"]);
    expect(lines).toContain("  id: forged");
  });
});

describe("text that turns its direction", () => {
  // Each embedding, override and isolate there is, and what ends each.
  const TURNS = "\u202a\u202b\u202c\u202d\u202e\u2066\u2067\u2068\u2069";
  const TURNED = `Menu \u202egnp.exe\u202c${TURNS} \u2067end\u2069`;
  const AS_WRITTEN = "Menu gnp.exe end";
  // An Arabic title, with the marks such text uses around a number and a Latin word.
  const ARABIC = "\u200fقائمة الطعام 2026\u061c (Menu\u200e)";

  it("is printed without the marks, in a list, an entry, an object and Markdown", () => {
    const lines = listText(page([{ id: "1", title: TURNED }]));
    expect(lines[2]).toBe(`1   ${AS_WRITTEN}`);
    expect(
      itemLines({
        title: TURNED,
        seo: { note: TURNED },
        body: `## ${TURNED}\n\n${TURNED}`,
      })
    ).toEqual([
      `title: ${AS_WRITTEN}`,
      `seo: {"note":"${AS_WRITTEN}"}`,
      "body:",
      `  ## ${AS_WRITTEN}`,
      "",
      `  ${AS_WRITTEN}`,
    ]);
  });

  it("is left exactly as it is in an ordinary Arabic title", () => {
    expect(listText(page([{ id: "1", title: ARABIC }]))[2]).toBe(
      `1   ${ARABIC}`
    );
    expect(itemLines({ title: ARABIC })).toEqual([`title: ${ARABIC}`]);
  });
});

describe("a cursor", () => {
  const list = { collection: "posts" };

  it("reads back as the place it names", () => {
    const cursor = { o: 20, l: 20, f: listFingerprint(list) };
    expect(cursorRead(cursorOf(cursor))).toEqual(cursor);
  });

  it("is none for text a list never gave", () => {
    const f = listFingerprint(list);
    for (const other of [
      "",
      "nonsense",
      cursorOf({ o: 0, l: 20, f }),
      cursorOf({ o: 20, l: 101, f }),
      cursorOf({ o: 1.5, l: 20, f }),
      cursorOf({ o: 20, l: 20, f: "" }),
      Buffer.from('{"o":20,"l":20}').toString("base64url"),
    ]) {
      expect(cursorRead(other), other).toBeUndefined();
    }
  });

  it("belongs to one collection, filter, order, status and language", () => {
    const where = '{"title":{"equals":"x"}}';
    const every = [
      list,
      { collection: "pages" },
      { ...list, where },
      { ...list, sort: "title" },
      { ...list, status: "draft" },
      { ...list, locale: "de" },
    ].map(listFingerprint);
    expect(new Set(every).size).toBe(every.length);
    // The same list typed another way.
    expect(listFingerprint({ ...list, status: "published" })).toBe(every[0]);
    expect(
      listFingerprint({ ...list, where: '{ "title": { "equals": "x" } }' })
    ).toBe(every[2]);
  });
});

describe("the size of a page", () => {
  const entry = (bytes: number) => ({ t: "x".repeat(bytes - 8) });

  it("counts whole entries up to the size, and one past it", () => {
    expect(howManyFit([entry(40), entry(40), entry(40)], 100)).toBe(2);
    expect(howManyFit([entry(50), entry(50), entry(1_000)], 100)).toBe(2);
    expect(howManyFit([entry(50), entry(50)], 100)).toBe(2);
    expect(howManyFit([entry(500), entry(10)], 100)).toBe(1);
    expect(howManyFit([entry(500)], 100)).toBe(1);
    expect(howManyFit([], 100)).toBe(0);
    expect(PAGE_BYTES).toBe(65_536);
  });

  it("counts bytes, not characters", () => {
    const twoBytes = { t: "é".repeat(46) };
    expect(howManyFit([twoBytes, twoBytes], 150)).toBe(1);
  });
});
