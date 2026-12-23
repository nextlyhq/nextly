/**
 * Comparing what two sites hold: each site sends a summary of the content the
 * person may read (counts, ids, titles, and a short hash per readable field),
 * and the comparison says, per collection and Single, what the second site
 * added, changed and is missing next to the first.
 */
import { describe, expect, it } from "vitest";

import {
  compareContent,
  fieldHash,
  type ContentScopeSummary,
  type SiteContentSummary,
} from "../diff/content";

/** An entry as a site summarises it, from its readable values. */
function entry(
  id: string,
  values: Record<string, unknown>,
  title: string | null = typeof values.title === "string" ? values.title : null
) {
  return {
    id,
    title,
    fields: Object.fromEntries(
      Object.entries(values).map(([field, value]) => [field, fieldHash(value)])
    ),
  };
}

function posts(
  entries: ContentScopeSummary["entries"],
  fields: readonly string[] = ["title", "body"]
): ContentScopeSummary {
  return {
    kind: "collection",
    slug: "posts",
    readable: true,
    fields: [...fields],
    count: entries.length,
    entries,
  };
}

function site(
  scopes: ContentScopeSummary[],
  schemaVersion: string | null = "20261201_init"
): Omit<SiteContentSummary, "site"> {
  return { schemaVersion, scopes };
}

describe("fieldHash", () => {
  it("is the same for the same value, whatever order an object's keys come in", () => {
    expect(fieldHash({ a: 1, b: [1, { c: 2, d: 3 }] })).toBe(
      fieldHash({ b: [1, { d: 3, c: 2 }], a: 1 })
    );
  });

  it("differs for a different value, and tells null, missing and empty apart", () => {
    const hashes = [
      fieldHash("Hello"),
      fieldHash("Hello!"),
      fieldHash(null),
      fieldHash(undefined),
      fieldHash(""),
      fieldHash([]),
      fieldHash(0),
      fieldHash("0"),
    ];
    expect(new Set(hashes).size).toBe(hashes.length);
  });

  it("never holds the value itself", () => {
    const hash = fieldHash("a-personal-value@example.com");
    expect(hash).not.toContain("personal");
    expect(hash).toMatch(/^[0-9a-f]{16}$/);
  });
});

describe("compareContent", () => {
  const first = entry("p1", { title: "First", body: "One" });
  const second = entry("p2", { title: "Second", body: "Two" });
  const third = entry("p3", { title: "Third", body: "Three" });

  it("names the entries added, changed and missing on the second site, with both counts", () => {
    const from = site([posts([first, second, third])]);
    const to = site([
      posts([
        first,
        entry("p2", { title: "Second, edited", body: "Two" }),
        entry("p4", { title: "Fourth", body: "Four" }),
      ]),
    ]);
    // p3 was deleted on the second site; p2's title edited; p4 added.
    const diff = compareContent(
      { site: "production", ...from },
      { site: "staging", ...to }
    );
    expect(diff.same).toBe(false);
    expect(diff.scopes).toEqual([
      {
        kind: "collection",
        slug: "posts",
        state: "differs",
        from: { readable: true, count: 3 },
        to: { readable: true, count: 3 },
        added: [{ id: "p4", title: "Fourth" }],
        changed: [{ id: "p2", title: "Second, edited", fields: ["title"] }],
        missing: [{ id: "p3", title: "Third" }],
        notCompared: [],
      },
    ]);
  });

  it("carries each side's site name and schema version", () => {
    const diff = compareContent(
      { site: "production", ...site([], "20261201_init") },
      { site: "staging", ...site([], "20261215_tags") }
    );
    expect(diff.from).toEqual({
      site: "production",
      schemaVersion: "20261201_init",
    });
    expect(diff.to).toEqual({
      site: "staging",
      schemaVersion: "20261215_tags",
    });
  });

  it("says two sites holding the same content are the same", () => {
    const diff = compareContent(
      { site: "a", ...site([posts([first, second])]) },
      { site: "b", ...site([posts([second, first])]) }
    );
    expect(diff.same).toBe(true);
    expect(diff.scopes[0]).toMatchObject({
      state: "same",
      added: [],
      changed: [],
      missing: [],
    });
  });

  it("compares only fields readable on both sides, and names the others as not compared", () => {
    // The second site lets this person read `body` no more: a body that
    // differs there must not show as a change, nor as the same.
    const from = site([posts([first], ["title", "body"])]);
    const to = site([
      posts([entry("p1", { title: "First" })], ["title"]),
    ]);
    const diff = compareContent({ site: "a", ...from }, { site: "b", ...to });
    expect(diff.scopes[0]).toMatchObject({
      state: "same",
      changed: [],
      notCompared: ["body"],
    });
    expect(diff.same).toBe(true);
  });

  it("names a field one side holds no value for as changed", () => {
    const from = site([posts([entry("p1", { title: "First", body: "One" })])]);
    const to = site([posts([entry("p1", { title: "First" })])]);
    const diff = compareContent({ site: "a", ...from }, { site: "b", ...to });
    expect(diff.scopes[0]?.changed).toEqual([
      { id: "p1", title: "First", fields: ["body"] },
    ]);
  });

  it("names a collection only one site has, and one the person may not read on a side", () => {
    const tags: ContentScopeSummary = {
      kind: "collection",
      slug: "tags",
      readable: true,
      fields: ["name"],
      count: 1,
      entries: [entry("t1", { name: "News" }, "News")],
    };
    const secretsRefused: ContentScopeSummary = {
      kind: "collection",
      slug: "secrets",
      readable: false,
      fields: [],
      count: null,
      entries: [],
    };
    const secretsReadable: ContentScopeSummary = {
      kind: "collection",
      slug: "secrets",
      readable: true,
      fields: ["note"],
      count: 1,
      entries: [entry("s1", { note: "x" }, null)],
    };
    const diff = compareContent(
      { site: "a", ...site([tags, secretsReadable]) },
      { site: "b", ...site([secretsRefused]) }
    );
    const bySlug = Object.fromEntries(diff.scopes.map(s => [s.slug, s]));
    expect(bySlug.tags).toMatchObject({
      state: "only-from",
      from: { readable: true, count: 1 },
      to: { readable: false, count: null },
      added: [],
      missing: [],
    });
    // Nothing of a scope the person may not read on one side is compared,
    // so nothing read on the other side is shown against it.
    expect(bySlug.secrets).toMatchObject({
      state: "not-readable",
      from: { readable: true, count: 1 },
      to: { readable: false, count: null },
      added: [],
      changed: [],
      missing: [],
    });
    expect(diff.same).toBe(false);
  });

  it("compares a Single as one entry", () => {
    const single = (values: Record<string, unknown>): ContentScopeSummary => ({
      kind: "single",
      slug: "site-settings",
      readable: true,
      fields: ["siteName", "tagline"],
      count: 1,
      entries: [entry("site-settings", values, null)],
    });
    const diff = compareContent(
      { site: "a", ...site([single({ siteName: "Acme", tagline: "Old" })]) },
      { site: "b", ...site([single({ siteName: "Acme", tagline: "New" })]) }
    );
    expect(diff.scopes[0]).toMatchObject({
      kind: "single",
      slug: "site-settings",
      state: "differs",
      changed: [{ id: "site-settings", title: null, fields: ["tagline"] }],
    });
  });

  it("lists collections before Singles, each by slug, whatever order the sites sent", () => {
    const scope = (
      kind: ContentScopeSummary["kind"],
      slug: string
    ): ContentScopeSummary => ({
      kind,
      slug,
      readable: true,
      fields: [],
      count: 0,
      entries: [],
    });
    const diff = compareContent(
      {
        site: "a",
        ...site([scope("single", "home"), scope("collection", "posts")]),
      },
      {
        site: "b",
        ...site([scope("collection", "authors"), scope("single", "footer")]),
      }
    );
    expect(diff.scopes.map(s => `${s.kind}:${s.slug}`)).toEqual([
      "collection:authors",
      "collection:posts",
      "single:footer",
      "single:home",
    ]);
  });
});
