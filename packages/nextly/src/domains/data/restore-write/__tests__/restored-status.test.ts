/**
 * A restored status is refused where a person's create would refuse it: a
 * workflow decides when the entry is published, and the status is neither
 * "draft" nor "published". Its own status and each language's are asked.
 */
import { describe, expect, it } from "vitest";

import { restoredStatusIssues, type StatusRule } from "../restored-status";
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

/** A status rule: governed, lifecycle and per-language statuses off unless named. */
const rule = (over: Partial<StatusRule>): StatusRule => ({
  governed: false,
  lifecycle: false,
  perLanguage: false,
  keepsDrafts: false,
  ...over,
});

describe("the statuses a restore refuses", () => {
  it("refuses a status a workflow does not know, naming it", () => {
    expect(
      restoredStatusIssues(
        entry("archived"),
        rule({ governed: true, lifecycle: true, perLanguage: true })
      )
    ).toEqual([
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
        rule({ governed: true, lifecycle: true, perLanguage: true })
      )
    ).toEqual([
      expect.objectContaining({
        path: "status",
        code: "UNKNOWN_STATUS",
        locale: "de",
      }),
    ]);
  });

  it("keeps draft and published", () => {
    expect(
      restoredStatusIssues(
        entry("published", {
          en: language("draft"),
          de: language("published"),
        }),
        rule({ governed: true, lifecycle: true, perLanguage: true })
      )
    ).toEqual([]);
  });

  it("CONTROL: where no workflow governs, refuses nothing, as a create does", () => {
    expect(
      restoredStatusIssues(
        entry("archived"),
        rule({ governed: false, lifecycle: true })
      )
    ).toEqual([]);
  });

  it("refuses a missing status where the entry's own row holds one", () => {
    expect(
      restoredStatusIssues(entry(null), rule({ lifecycle: true }))
    ).toEqual([
      expect.objectContaining({
        path: "status",
        code: "REQUIRED",
        locale: null,
      }),
    ]);
  });

  it("refuses a language's missing status where each language holds one", () => {
    expect(
      restoredStatusIssues(
        entry("draft", { en: language("published"), de: language(null) }),
        rule({ lifecycle: true, perLanguage: true })
      )
    ).toEqual([
      expect.objectContaining({
        path: "status",
        code: "REQUIRED",
        locale: "de",
      }),
    ]);
  });

  it("CONTROL: a missing status where no row holds one is no refusal", () => {
    expect(
      restoredStatusIssues(entry(null, { de: language(null) }), rule({}))
    ).toEqual([]);
  });

  it("keeps an empty status where no workflow governs, as a save stores it", () => {
    expect(restoredStatusIssues(entry(""), rule({ lifecycle: true }))).toEqual(
      []
    );
  });

  it("refuses a status given where no row holds one, rather than dropping it", () => {
    expect(
      restoredStatusIssues(
        entry("published", { de: language("draft") }),
        rule({ lifecycle: false, perLanguage: false })
      )
    ).toEqual([
      expect.objectContaining({
        path: "status",
        code: "NOT_HELD",
        locale: null,
      }),
      expect.objectContaining({
        path: "status",
        code: "NOT_HELD",
        locale: "de",
      }),
    ]);
  });

  it("refuses a working draft where the target keeps none, a lifecycle or not", () => {
    const withDraft = {
      ...entry("published", {}),
      workingDrafts: [
        {
          locale: null,
          snapshot: {},
          createdBy: null,
          createdAt: new Date(0),
          updatedAt: new Date(0),
        },
      ],
    };
    expect(restoredStatusIssues(withDraft, rule({ lifecycle: true }))).toEqual([
      expect.objectContaining({ path: "workingDrafts", code: "NOT_HELD" }),
    ]);
    // The control: one that keeps them takes it.
    expect(
      restoredStatusIssues(
        withDraft,
        rule({ lifecycle: true, keepsDrafts: true })
      )
    ).toEqual([]);
  });
});
