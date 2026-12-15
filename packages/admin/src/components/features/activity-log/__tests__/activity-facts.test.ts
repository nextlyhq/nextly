/**
 * A row's declared facts in words.
 *
 * @module components/features/activity-log/__tests__/activity-facts.test
 */
import { describe, expect, it } from "vitest";

import {
  browserWords,
  countsText,
  durationText,
  factLines,
  permissionMovesOf,
  runSummaryOf,
  valueChangeLines,
} from "../activity-facts";

const when = (iso: string) => `at ${iso}`;

describe("a run's facts", () => {
  it("says its counts, time taken and result", () => {
    expect(
      runSummaryOf({
        run: "import",
        outcome: "finished",
        durationMs: 41_000,
        counts: { updated: 18, read: 212, created: 3 },
      })
    ).toEqual({
      counts: "212 read · 3 created · 18 updated",
      took: "41 s",
      outcome: { text: "Finished", tone: "success" },
    });
    expect(runSummaryOf({ role: "Editor" })).toBeUndefined();
  });

  it("names the trash's clean-up as its run", () => {
    expect(
      factLines(
        { run: "trash-purge", outcome: "finished", counts: { deleted: 3 } },
        when
      ).map(line => [line.label, line.value])
    ).toEqual(expect.arrayContaining([["Ran", "Trash clean-up"]]));
  });

  it("writes a time taken as a person would", () => {
    expect(durationText(200)).toBe("0.2 s");
    expect(durationText(1800)).toBe("1.8 s");
    expect(durationText(125_000)).toBe("2 min 5 s");
    expect(durationText(3_840_000)).toBe("1 h 4 min");
    expect(countsText({ deleted: 0 })).toBe("0 deleted");
    expect(countsText("12")).toBeUndefined();
  });
});

describe("the details list's facts", () => {
  it("names the facts it knows and formats them, run facts first", () => {
    const lines = factLines(
      {
        attempts: 2,
        run: "job",
        outcome: "failed",
        failedReason: "TIMEOUT",
        expiresAt: "2026-12-31T00:00:00.000Z",
      },
      when
    );
    expect(lines.map(line => [line.label, line.value])).toEqual([
      ["Ran", "Background job"],
      ["Result", "Failed"],
      ["Attempts", "2"],
      ["Why it failed", "TIMEOUT"],
      ["Until", "at 2026-12-31T00:00:00.000Z"],
    ]);
    expect(lines[1].tone).toBe("danger");
    expect(lines[3].code).toBe(true);
  });

  it("draws any other plain fact under its own name, and never a nested one or an id", () => {
    const lines = factLines(
      {
        workflowState: "In review",
        shared: true,
        locales: ["en", "fr"],
        collections: { posts: { created: 1 } },
        nested: { secret: "x" },
        mixed: ["a", { b: 1 }],
        apiKeyId: "k-1",
      },
      when
    );
    expect(lines.map(line => [line.label, line.value])).toEqual([
      ["Workflow state", "In review"],
      ["Shared", "Yes"],
      ["Languages", "en, fr"],
    ]);
  });

  it("writes an export's format and the filters it was made under", () => {
    const lines = factLines(
      {
        format: "csv",
        filters: {
          types: ["security", "people"],
          sources: [],
          from: "2026-11-07T00:00:00.000Z",
          who: { kind: "user", id: "u-1" },
          plugin: [{ name: "shop.app", column: "agentName", value: "Mobile" }],
        },
      },
      when
    );
    expect(lines.map(line => [line.label, line.value])).toEqual([
      ["Format", "CSV"],
      [
        "Filters",
        "Type: security, people · Who: user:u-1 · From at 2026-11-07T00:00:00.000Z · shop.app: Mobile",
      ],
    ]);
    expect(
      factLines({ filters: { types: [], sources: [], plugin: [] } }, when).map(
        line => line.value
      )
    ).toEqual(["No filters"]);
  });

  it("writes each kind of export filter, and skips what names nothing", () => {
    const [line] = factLines(
      {
        filters: {
          types: [],
          sources: ["agents"],
          to: "2026-12-07T23:59:59.000Z",
          target: { kind: "entry", slug: "posts", id: "p1" },
          agentsOnly: true,
          plugin: [{ value: "no name" }, null, { name: "shop.app", value: 3 }],
        },
      },
      when
    );
    expect(line).toEqual({
      key: "filters",
      label: "Filters",
      value:
        "Source: agents · Target: entry:posts:p1 · Agents only: Yes · To at 2026-12-07T23:59:59.000Z · shop.app: 3",
    });
  });

  it.each([
    ["a list", ["security"]],
    ["nothing", null],
    ["text", "type=security"],
  ])("draws no filters line for %s", (_name, filters) => {
    expect(factLines({ filters }, when)).toEqual([]);
  });

  it.each([
    ["cli-browser", "Command line, browser"],
    ["cli-phone", "Command line, phone code"],
    ["password", "password"],
    ["acme:saml", "acme:saml"],
  ])("names the sign-in method %s as %s", (strategy, shown) => {
    expect(factLines({ strategy }, when)).toEqual([
      { key: "strategy", label: "Sign-in method", value: shown },
    ]);
  });

  it("writes a retention window in days, or forever", () => {
    expect(
      factLines({ activityAfter: 120, authAfter: "forever" }, when).map(
        l => l.value
      )
    ).toEqual(["120 days", "Kept forever"]);
  });
});

describe("a browser", () => {
  it("is named in a few words where its user agent can be read", () => {
    expect(
      browserWords(
        "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36"
      )
    ).toBe("Chrome 131 on Windows");
    expect(
      browserWords(
        "Mozilla/5.0 (Macintosh; Intel Mac OS X 14_5) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/19.0 Safari/605.1.15"
      )
    ).toBe("Safari 19 on macOS");
    expect(browserWords("curl/8.4.0")).toBeUndefined();
  });
});

describe("valueChangeLines", () => {
  it("draws each safe setting's before and after, a switch On or Off, none as Not set", () => {
    expect(
      valueChangeLines({
        values: {
          name: { before: "Editors", after: "Content editors" },
          enabled: { before: true, after: false },
          applicationName: { before: null, after: "Acme" },
        },
      })
    ).toEqual([
      {
        field: "name",
        label: "Name",
        before: { text: "Editors", unset: false },
        after: { text: "Content editors", unset: false },
      },
      {
        field: "enabled",
        label: "Enabled",
        before: { text: "On", unset: false },
        after: { text: "Off", unset: false },
      },
      {
        field: "applicationName",
        label: "Site name",
        before: { text: "Not set", unset: true },
        after: { text: "Acme", unset: false },
      },
    ]);
  });

  it("names a webhook's staging switch as its page does", () => {
    expect(
      valueChangeLines({
        values: { sendFromStaging: { before: false, after: true } },
      })
    ).toEqual([
      {
        field: "sendFromStaging",
        label: "Send from this staging site",
        before: { text: "Off", unset: false },
        after: { text: "On", unset: false },
      },
    ]);
  });

  it("draws nothing for a side that is not plain, or for no pairs", () => {
    expect(
      valueChangeLines({
        values: { name: { before: { nested: "x" }, after: "b" }, other: 3 },
      })
    ).toEqual([]);
    expect(valueChangeLines({ values: ["a"] })).toEqual([]);
    expect(valueChangeLines(undefined)).toEqual([]);
  });

  it("never draws `values` as a plain fact", () => {
    expect(
      factLines({ values: { name: { before: "a", after: "b" } } }, iso => iso)
    ).toEqual([]);
  });
});

describe("permissionMovesOf", () => {
  it("reads a role's permissions added and removed, on that kind of row only", () => {
    const facts = { added: ["read-media"], removed: ["delete-posts"] };
    expect(
      permissionMovesOf({ kind: { id: "role-permissions-changed" }, facts })
    ).toEqual({ added: ["read-media"], removed: ["delete-posts"] });
    expect(
      permissionMovesOf({ kind: { id: "role-updated" }, facts })
    ).toBeUndefined();
    expect(
      permissionMovesOf({
        kind: { id: "role-permissions-changed" },
        facts: { added: [1], removed: [] },
      })
    ).toBeUndefined();
  });
});
