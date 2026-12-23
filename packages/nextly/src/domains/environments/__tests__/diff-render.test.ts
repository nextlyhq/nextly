/**
 * The comparisons as people read them: `data diff` as terminal text and as a
 * Markdown summary for a pull request, `sites diff` as terminal text.
 */
import { describe, expect, it } from "vitest";

import {
  compareContent,
  fieldHash,
  type ContentScopeSummary,
} from "../diff/content";
import {
  contentMarkdown,
  contentText,
  markdownCell,
  setupText,
} from "../diff/render";
import { compareSetup, type SiteSetupSummary } from "../diff/setup";

function entry(id: string, values: Record<string, unknown>) {
  return {
    id,
    title: typeof values.title === "string" ? values.title : null,
    fields: Object.fromEntries(
      Object.entries(values).map(([field, value]) => [field, fieldHash(value)])
    ),
  };
}

function scope(
  kind: ContentScopeSummary["kind"],
  slug: string,
  entries: ContentScopeSummary["entries"],
  fields: string[] = ["title", "body"]
): ContentScopeSummary {
  return { kind, slug, readable: true, fields, count: entries.length, entries };
}

const REFUSED = (slug: string): ContentScopeSummary => ({
  kind: "collection",
  slug,
  readable: false,
  fields: [],
  count: null,
  entries: [],
});

const DIFF = compareContent(
  {
    site: "production",
    schemaVersion: "20261201_init",
    scopes: [
      scope("collection", "posts", [
        entry("p1", { title: "First", body: "One" }),
        entry("p2", { title: "Second", body: "Two" }),
        entry("p3", { title: "Third", body: "Three" }),
      ]),
      scope("collection", "pages", [
        entry("g1", { title: "Home", body: "Hi" }),
      ]),
      scope("collection", "tags", []),
      scope("collection", "secrets", [entry("s1", { title: "x" })]),
      scope(
        "single",
        "site-settings",
        [entry("site-settings", { tagline: "Old" })],
        ["tagline"]
      ),
    ],
  },
  {
    site: "staging",
    schemaVersion: "20261215_tags",
    scopes: [
      scope("collection", "posts", [
        entry("p1", { title: "First", body: "One" }),
        entry("p2", { title: "Second, edited", body: "Two" }),
        entry("p4", { title: "Fourth | with a pipe", body: "Four" }),
      ]),
      scope("collection", "pages", [
        entry("g1", { title: "Home", body: "Hi" }),
      ]),
      REFUSED("secrets"),
      scope(
        "single",
        "site-settings",
        [entry("site-settings", { tagline: "New" })],
        ["tagline"]
      ),
    ],
  }
);

describe("contentText", () => {
  it("shows each collection and Single, both counts, and the entries that differ", () => {
    expect(contentText(DIFF).join("\n")).toMatchSnapshot();
  });

  it("says so in one line when nothing differs", () => {
    const same = compareContent(
      {
        site: "a",
        schemaVersion: "v1",
        scopes: [scope("collection", "posts", [])],
      },
      {
        site: "b",
        schemaVersion: "v1",
        scopes: [scope("collection", "posts", [])],
      }
    );
    expect(contentText(same)).toContain(
      "a and b hold the same content, as far as you may read it."
    );
  });

  it("lists at most 20 entries of a kind, and says how many more --json lists", () => {
    const many = Array.from({ length: 25 }, (_, index) =>
      entry(`n${String(index).padStart(2, "0")}`, { title: `New ${index}` })
    );
    const diff = compareContent(
      {
        site: "a",
        schemaVersion: null,
        scopes: [scope("collection", "posts", [], ["title"])],
      },
      {
        site: "b",
        schemaVersion: null,
        scopes: [scope("collection", "posts", many, ["title"])],
      }
    );
    const lines = contentText(diff);
    expect(
      lines.filter(line => line.trimStart().startsWith("+ "))
    ).toHaveLength(20);
    expect(lines).toContain(
      "      … and 5 more added (--json lists every one)"
    );
  });
});

describe("contentMarkdown", () => {
  it("gives a table a pull request can show, then the entries that differ", () => {
    expect(contentMarkdown(DIFF).join("\n")).toMatchSnapshot();
  });
});

describe("markdownCell", () => {
  it("keeps a site's text from breaking the table or adding markup", () => {
    expect(markdownCell("a | b")).toBe("a \\| b");
    expect(markdownCell("<img src=x onerror=alert(1)>")).toBe(
      "&lt;img src=x onerror=alert(1)&gt;"
    );
    expect(markdownCell("**bold** [link](https://x) `code` _i_")).toBe(
      "\\*\\*bold\\*\\* \\[link\\](https://x) \\`code\\` \\_i\\_"
    );
    expect(markdownCell("line\nbreak")).toBe("line break");
  });
});

describe("setupText", () => {
  const PRODUCTION: SiteSetupSummary = {
    nextly: "0.0.2-alpha.106",
    schemaVersion: "20261201_init",
    environment: "production",
    plugins: [{ name: "@nextlyhq/plugin-seo", version: "0.0.2-alpha.106" }],
    roles: ["admin", "editor", "super-admin"],
    email: { provider: { kind: "Resend" }, catchAllSet: false },
    webhooks: "normal",
    storage: {
      kind: "s3",
      fingerprint: "sha256:aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
    },
    changedDefaults: [],
  };
  const STAGING: SiteSetupSummary = {
    ...PRODUCTION,
    environment: "staging",
    email: { provider: { kind: "Resend" }, catchAllSet: true },
    webhooks: "one-by-one",
  };

  it("lines the two sites up, marking each fact that differs", () => {
    const diff = compareSetup(
      { site: "production", setup: PRODUCTION },
      { site: "staging", setup: STAGING }
    );
    expect(setupText(diff).join("\n")).toMatchSnapshot();
  });

  it("marks a fact a site withheld with ?, and says how many could not be compared", () => {
    const diff = compareSetup(
      { site: "production", setup: PRODUCTION },
      { site: "staging", setup: { ...STAGING, plugins: null } }
    );
    const lines = setupText(diff);
    expect(lines.find(line => line.includes("Plugins"))).toMatch(
      /^\? Plugins\s+@nextlyhq\/plugin-seo\s+not readable$/
    );
    expect(lines.at(-1)).toBe(
      "3 of 10 facts differ. 1 could not be compared: you may not be told them on a site."
    );
  });
});
