import { describe, expect, it } from "vitest";

import type { JournalRow } from "@admin/services/journalApi";

import { schemaChangeWords, type EntityNames } from "./schema-change-words";

const NAMES: EntityNames = {
  collection: slug => (slug === "posts" ? "Posts" : undefined),
  single: slug => (slug === "home" ? "Home page" : undefined),
};

function row(overrides: Partial<JournalRow> = {}): JournalRow {
  return {
    id: "a",
    source: "ui",
    event: "ui_save",
    status: "success",
    scope: { kind: "collection", slug: "posts" },
    appliedBy: { kind: "person", name: "Sara", standing: "found" },
    startedAt: "2026-12-08T10:00:00.000Z",
    endedAt: "2026-12-08T10:00:00.199Z",
    durationMs: 199,
    errorCode: null,
    errorMessage: null,
    ...overrides,
  };
}

describe("schemaChangeWords", () => {
  it("says a Builder save changed which collection, by whom, where", () => {
    expect(schemaChangeWords(row(), NAMES)).toEqual({
      title: "Posts collection changed",
      how: "By Sara in the Schema Builder",
      state: "done",
    });
  });

  it("says a push from code changed it, naming no one", () => {
    expect(
      schemaChangeWords(
        row({ event: "dev_push", source: "code", appliedBy: null }),
        NAMES
      )
    ).toEqual({
      title: "Posts collection changed",
      how: "From code",
      state: "done",
    });
  });

  it("says db:sync changed the database's schema", () => {
    expect(
      schemaChangeWords(
        row({
          event: "db_sync",
          source: "code",
          appliedBy: null,
          scope: { kind: "global" },
        }),
        NAMES
      )
    ).toEqual({ title: "Schema changed", how: "By db:sync", state: "done" });
  });

  it("says a change failed, and why, in the first line of its error", () => {
    expect(
      schemaChangeWords(
        row({
          status: "failed",
          errorMessage:
            'column "title" already exists\n    at push (pipeline.ts:10)',
        }),
        NAMES
      )
    ).toEqual({
      title: "Couldn't change the Posts collection",
      how: "By Sara in the Schema Builder",
      state: "failed",
      problem: 'column "title" already exists',
    });
  });

  it("says a failure recorded no reason rather than showing nothing", () => {
    expect(
      schemaChangeWords(row({ status: "failed", errorMessage: null }), NAMES)
        .problem
    ).toBe("No reason was recorded.");
  });

  it("names a Single and a field group, and says a change still running or undone", () => {
    expect(
      schemaChangeWords(
        row({ status: "in_progress", scope: { kind: "single", slug: "home" } }),
        NAMES
      )
    ).toMatchObject({
      title: "Changing the Home page Single…",
      state: "running",
    });
    expect(
      schemaChangeWords(
        row({ status: "aborted", scope: { kind: "component", slug: "seo" } }),
        NAMES
      )
    ).toMatchObject({
      title: "Change to the seo field group undone",
      state: "undone",
    });
  });

  it("names an entity since deleted by its slug", () => {
    expect(
      schemaChangeWords(
        row({ scope: { kind: "collection", slug: "old-news" } }),
        NAMES
      ).title
    ).toBe("old-news collection changed");
  });

  it("says who for a person found without a name, one deleted, and one the users read missed", () => {
    const how = (appliedBy: JournalRow["appliedBy"]) =>
      schemaChangeWords(row({ appliedBy }), NAMES).how;
    expect(how({ kind: "person", name: null, standing: "found" })).toBe(
      "By a user in the Schema Builder"
    );
    expect(how({ kind: "person", name: null, standing: "deleted" })).toBe(
      "By a deleted user in the Schema Builder"
    );
    // The read of users failed: no claim that anyone was deleted.
    expect(how({ kind: "person", name: null, standing: "unknown" })).toBe(
      "By someone in the Schema Builder"
    );
    // A save from before people were recorded.
    expect(how(null)).toBe("In the Schema Builder");
  });

  it("says who for an API key, by its maker as the read found them", () => {
    const how = (appliedBy: JournalRow["appliedBy"]) =>
      schemaChangeWords(row({ appliedBy }), NAMES).how;
    expect(how({ kind: "apiKey", name: "Omar", standing: "found" })).toBe(
      "By Omar's API key"
    );
    expect(how({ kind: "apiKey", name: null, standing: "found" })).toBe(
      "By a user's API key"
    );
    expect(how({ kind: "apiKey", name: null, standing: "deleted" })).toBe(
      "By a deleted user's API key"
    );
    expect(how({ kind: "apiKey", name: null, standing: "unknown" })).toBe(
      "By an API key"
    );
  });

  it("says a change that never ended was interrupted", () => {
    expect(
      schemaChangeWords(row({ status: "interrupted", endedAt: null }), NAMES)
    ).toMatchObject({
      title: "Change to the Posts collection was interrupted",
      state: "interrupted",
    });
  });

  it("never reads like a log line: no duration, no apply jargon", () => {
    const words = schemaChangeWords(row({ scope: { kind: "global" } }), NAMES);
    const text = Object.values(words).join(" ");
    expect(text).not.toMatch(/ms\b|Global|apply/i);
  });
});
