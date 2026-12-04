/**
 * A restored status is refused where a person's create would refuse it: a
 * workflow decides when the entry is published, and the status is neither
 * "draft" nor "published". Its own status and each language's are asked.
 */
import { describe, expect, it } from "vitest";

import { restoredStatusIssues } from "../restored-status";
import type { RestoredEntry, RestoredLanguage } from "../types";

const at = new Date("2024-01-01T00:00:00.000Z");
const language = (status: string | null): RestoredLanguage => ({
  values: {},
  status,
  revision: 1,
  updatedAt: at,
  changedAt: null,
  changedBy: null,
});
const entry = (
  status: string | null,
  languages: Record<string, RestoredLanguage> = {}
): RestoredEntry => ({
  kind: "collection",
  slug: "posts",
  id: "0b7f3a52-6c1e-4d3a-9f0e-2a4b6c8d0e1f",
  createdAt: at,
  updatedAt: at,
  status,
  firstPublishedAt: null,
  revision: 1,
  changedAt: null,
  changedBy: null,
  values: {},
  languages,
});

describe("the statuses a restore refuses", () => {
  it("refuses a status a workflow does not know, naming it", () => {
    expect(restoredStatusIssues(entry("archived"), true)).toEqual([
      expect.objectContaining({
        path: "status",
        code: "UNKNOWN_STATUS",
        locale: null,
      }),
    ]);
  });

  it("refuses a language's status a workflow does not know, in that language", () => {
    expect(
      restoredStatusIssues(
        entry("draft", { en: language("published"), de: language("archived") }),
        true
      )
    ).toEqual([
      expect.objectContaining({
        path: "status",
        code: "UNKNOWN_STATUS",
        locale: "de",
      }),
    ]);
  });

  it("keeps draft and published, and a status the entry does not carry", () => {
    expect(
      restoredStatusIssues(
        entry("published", { en: language("draft"), de: language(null) }),
        true
      )
    ).toEqual([]);
  });

  it("CONTROL: where no workflow governs, refuses nothing, as a create does", () => {
    expect(restoredStatusIssues(entry("archived"), false)).toEqual([]);
  });
});
