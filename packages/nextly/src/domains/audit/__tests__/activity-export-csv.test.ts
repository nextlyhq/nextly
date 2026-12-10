/**
 * The CSV export's cells and records: every cell that a spreadsheet could
 * read as a formula is guarded, every cell is quoted, and a row's record has
 * exactly the header's columns, the owners' two only in an owner's file.
 *
 * @module domains/audit/__tests__/activity-export-csv.test
 */
import { describe, expect, it } from "vitest";

import { csvCell, csvHeader, csvRecord } from "../activity-export-csv";
import { ACTIVITY_EXPORT_COLUMNS } from "../activity-export-format";
import type { ActivityLogItem } from "../activity-log-read";

/**
 * The cells of one CSV record, read back as a spreadsheet would: quoted
 * cells, doubled quotes, separated by commas, ended by CRLF.
 */
function cellsOf(recordText: string): string[] {
  expect(recordText.endsWith("\r\n")).toBe(true);
  const body = recordText.slice(0, -2);
  const cells: string[] = [];
  let i = 0;
  while (i < body.length) {
    expect(body[i]).toBe('"');
    let cell = "";
    i += 1;
    for (;;) {
      if (body[i] === '"' && body[i + 1] === '"') {
        cell += '"';
        i += 2;
      } else if (body[i] === '"') {
        i += 1;
        break;
      } else {
        cell += body[i];
        i += 1;
      }
    }
    cells.push(cell);
    if (i < body.length) {
      expect(body[i]).toBe(",");
      i += 1;
    }
  }
  return cells;
}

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
    expect(cellsOf(`${csvCell('a, b; "c"\nd')},${csvCell("e")}\r\n`)).toEqual([
      'a, b; "c"\nd',
      "e",
    ]);
  });

  it("writes nothing as an empty cell", () => {
    expect(csvCell(null)).toBe(`""`);
    expect(csvCell(undefined)).toBe(`""`);
    expect(csvCell("")).toBe(`""`);
  });
});

/** A sign-in by an agent's person, with every column filled. */
const ITEM: ActivityLogItem = {
  id: "security:5b3c",
  record: "security",
  at: "2026-12-07T11:20:51+05:00",
  type: { id: "security", label: "Sign-ins and security" },
  kind: { id: "login-succeeded", label: "Signed in" },
  what: { action: "login-succeeded" },
  actor: {
    kind: "agent",
    variant: "named",
    source: "agents",
    words: "Cursor, for Sara Malik, approved on phone",
    person: { id: "u-1", name: "Sara Malik" },
    key: { id: "k-1", name: "Till sync", madeBy: "Sara Malik" },
    agent: {
      name: "=cmd|' /C calc'!A0",
      door: "command",
      session: "0b1c2d3e",
      approvedVia: "phone",
      decision: "approved",
    },
  },
  target: { kind: "user", id: "u-1", label: "Sara Malik", exists: true },
  changedFields: ["title", "status"],
  facts: { strategy: "password" },
  locale: "fr",
  ipAddress: "203.0.113.7",
  userAgent: "Mozilla/5.0",
};

describe("csvHeader and csvRecord", () => {
  it("gives an owner every column, and anyone else none of the owners' two", () => {
    expect(cellsOf(csvHeader(true))).toEqual([...ACTIVITY_EXPORT_COLUMNS]);
    const others = cellsOf(csvHeader(false));
    expect(others).not.toContain("IP address");
    expect(others).not.toContain("Browser");
    expect(others).toEqual(
      ACTIVITY_EXPORT_COLUMNS.filter(c => c !== "IP address" && c !== "Browser")
    );
  });

  it("writes a row's cells in the header's order, guarded", () => {
    const header = cellsOf(csvHeader(true));
    const cells = cellsOf(csvRecord(ITEM, true));
    expect(cells).toHaveLength(header.length);
    const byColumn = Object.fromEntries(header.map((h, i) => [h, cells[i]]));
    expect(byColumn).toEqual({
      When: "2026-12-07T11:20:51+05:00",
      Type: "Sign-ins and security",
      What: "Signed in",
      Action: "Signed in",
      Who: "Cursor, for Sara Malik, approved on phone",
      "Actor kind": "Agent",
      Source: "Agents",
      // An agent's name is the agent's to choose: guarded.
      Agent: "'=cmd|' /C calc'!A0",
      For: "Sara Malik",
      Door: "Command line",
      Key: "Till sync",
      Session: "0b1c2d3e",
      Approval: "approved on phone",
      Deployment: "",
      Target: "Sara Malik",
      "Target kind": "user",
      "Target id": "u-1",
      "Changed fields": "title; status",
      Details: '{"strategy":"password"}',
      Language: "fr",
      Reference: "security:5b3c",
      "IP address": "203.0.113.7",
      Browser: "Mozilla/5.0",
    });
  });

  it("keeps a safe setting's before and after inside the Details JSON, never as a formula", () => {
    // A role renamed to a formula: the pair is part of the facts, so the
    // cell is the facts' JSON, which starts with a brace, and a spreadsheet
    // reads it as text.
    const renamed: ActivityLogItem = {
      ...ITEM,
      kind: { id: "role-updated", label: "Role changed" },
      what: { action: "role-updated" },
      facts: {
        role: "editors",
        values: { name: { before: "Editors", after: '=HYPERLINK("x")' } },
      },
    };
    const header = cellsOf(csvHeader(true));
    const cells = cellsOf(csvRecord(renamed, true));
    const details = cells[header.indexOf("Details")];
    expect(details.startsWith("{")).toBe(true);
    expect(JSON.parse(details)).toEqual(renamed.facts);
    expect(csvRecord(renamed, true)).toContain(
      '"{""role"":""editors"",""values"":{""name"":{""before"":""Editors"",""after"":""=HYPERLINK(\\""x\\"")""}}}"'
    );
  });

  it("leaves both owners' cells out of anyone else's record", () => {
    const cells = cellsOf(csvRecord(ITEM, false));
    expect(cells).toHaveLength(cellsOf(csvHeader(false)).length);
    expect(cells).not.toContain("203.0.113.7");
    expect(cells).not.toContain("Mozilla/5.0");
  });

  it("names an activity row's event, action word or settings change as its Action", () => {
    const activity = (
      what: ActivityLogItem["what"],
      target: ActivityLogItem["target"]
    ): string => {
      const header = cellsOf(csvHeader(false));
      const cells = cellsOf(
        csvRecord(
          {
            ...ITEM,
            id: "activity:1",
            record: "activity",
            what,
            target,
            ipAddress: undefined,
            userAgent: undefined,
          },
          false
        )
      );
      return cells[header.indexOf("Action")];
    };
    const entry = {
      kind: "entry" as const,
      slug: "posts",
      id: "p1",
      exists: true as const,
    };
    expect(activity({ action: "update", event: "published" }, entry)).toBe(
      "Published"
    );
    expect(activity({ action: "read" }, entry)).toBe("Read");
    expect(activity({ action: "run" }, entry)).toBe("Ran");
    expect(
      activity({ action: "update" }, { kind: "settings", slug: "email" })
    ).toBe("Settings changed");
    // An operation's run is a settings row too, and its action word wins.
    expect(
      activity(
        { action: "run" },
        {
          kind: "settings",
          slug: "operation-runs",
          label: "posts publish",
        }
      )
    ).toBe("Ran");
  });

  it("names a deployment by host and short commit, and a deleted target as one", () => {
    const header = cellsOf(csvHeader(false));
    const cells = cellsOf(
      csvRecord(
        {
          ...ITEM,
          actor: {
            kind: "deployment",
            variant: "named",
            source: "system",
            words: "Deployment (Vercel build, commit 3f2a1c9)",
            deployment: { host: "Vercel build", commit: "3f2a1c9aa0" },
          },
          target: { kind: "user", id: "u-2", label: null, exists: false },
        },
        false
      )
    );
    expect(cells[header.indexOf("Deployment")]).toBe(
      "Vercel build, commit 3f2a1c9"
    );
    expect(cells[header.indexOf("Target")]).toBe("Deleted user");
    expect(cells[header.indexOf("Agent")]).toBe("");
    expect(cells[header.indexOf("For")]).toBe("");
    expect(cells[header.indexOf("Key")]).toBe("");
  });

  it.each([
    [
      "an entry by its title",
      {
        kind: "entry",
        slug: "posts",
        id: "p1",
        label: "Spring menu",
        exists: true,
      },
      false,
      "Spring menu",
    ],
    [
      "an untitled entry by its id",
      { kind: "entry", slug: "posts", id: "p1", exists: true },
      false,
      "p1",
    ],
    [
      "a Single by its label",
      { kind: "single", slug: "home", label: "Home page" },
      false,
      "Home page",
    ],
    [
      "an unlabelled Single by its slug",
      { kind: "single", slug: "home" },
      false,
      "home",
    ],
    [
      "a collection by its slug",
      { kind: "collection", slug: "posts" },
      false,
      "posts",
    ],
    [
      "a settings area by its slug",
      { kind: "settings", slug: "email-providers" },
      false,
      "email-providers",
    ],
    [
      "a settings area by the name its row stored",
      { kind: "settings", slug: "webhooks", label: "Order sync" },
      false,
      "Order sync",
    ],
    [
      // A webhook's name is a person's to choose: guarded.
      "a settings area's stored name that reads as a formula, guarded",
      { kind: "settings", slug: "webhooks", label: "=HYPERLINK(1)" },
      false,
      "'=HYPERLINK(1)",
    ],
    [
      "a key that is gone",
      { kind: "key", id: "k-9", label: null, exists: false },
      false,
      "Deleted API key",
    ],
    [
      "a key by its name",
      { kind: "key", id: "k-1", label: "Till sync", exists: true },
      false,
      "Till sync",
    ],
    [
      "an entry closed to owners",
      { kind: "collection", slug: "hr-cases" },
      true,
      "Closed to owners (hr-cases)",
    ],
  ] as const)("names %s as the Target", (_name, target, closed, expected) => {
    const header = cellsOf(csvHeader(false));
    const cells = cellsOf(
      csvRecord(
        { ...ITEM, target, ...(closed ? { closedToOwners: true } : {}) },
        false
      )
    );
    expect(cells[header.indexOf("Target")]).toBe(expected);
  });

  it("leaves the Target empty for a row about nothing", () => {
    const header = cellsOf(csvHeader(false));
    const cells = cellsOf(csvRecord({ ...ITEM, target: null }, false));
    expect(cells[header.indexOf("Target")]).toBe("");
    expect(cells[header.indexOf("Target kind")]).toBe("");
  });

  it("names a deleted entry as one, and no one as For on a person's own row", () => {
    const header = cellsOf(csvHeader(false));
    const cells = cellsOf(
      csvRecord(
        {
          ...ITEM,
          actor: {
            kind: "person",
            variant: "named",
            source: "people",
            words: "Sara Malik",
            person: { id: "u-1", name: "Sara Malik" },
          },
          target: { kind: "entry", slug: "posts", exists: false },
        },
        false
      )
    );
    expect(cells[header.indexOf("Target")]).toBe("Deleted entry in posts");
    expect(cells[header.indexOf("Target id")]).toBe("");
    expect(cells[header.indexOf("For")]).toBe("");
  });
});
