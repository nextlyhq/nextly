/**
 * The parts of the first-deploy check that decide without a project: what the check writes to
 * each collection, the order it writes them in, how a read-back is compared, and what it asks
 * of a search index. The checks against a real project run in the Scaffold build workflow.
 */
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import {
  collectionsToWrite,
  entryFor,
  missingRuleCollections,
  expectedPlugins,
  pluginSetProblems,
  readBackDifferences,
  searchIndexProblems,
  singleDifferences,
  statusProblems,
  valueForField,
  writeOrder,
} from "./scaffold-first-deploy-check.mjs";

describe("the value written to a field", () => {
  it("takes the field's own type, a select its first option", () => {
    expect(valueForField({ type: "number" }, "t")).toBe(1);
    expect(valueForField({ type: "checkbox" }, "t")).toBe(true);
    expect(valueForField({ type: "email" }, "A b")).toBe("a-b@example.com");
    expect(
      valueForField(
        { type: "select", options: [{ value: "draft" }, { value: "live" }] },
        "t"
      )
    ).toBe("draft");
    expect(
      valueForField(
        { type: "select", hasMany: true, options: ["one", "two"] },
        "t"
      )
    ).toEqual(["one"]);
  });

  it("writes nothing for a type whose value no literal stands for", () => {
    for (const type of ["group", "repeater", "blocks", "upload"])
      expect(valueForField({ type }, "t")).toBeUndefined();
  });
});

describe("the entry written to a collection", () => {
  it("fills the required fields and names the entry written for each relationship", () => {
    const collection = {
      slug: "posts",
      fields: [
        { name: "title", type: "text", required: true },
        { name: "summary", type: "text" },
        { name: "author", type: "relationship", relationTo: "authors" },
      ],
    };
    expect(entryFor(collection, { authors: "a1" })).toEqual({
      title: "first-deploy-posts-title",
      author: "a1",
    });
  });

  it("applies a plugin's rule over the derived values", () => {
    const submissions = {
      slug: "form-submissions",
      fields: [
        { name: "form", type: "relationship", relationTo: "forms" },
        { name: "data", type: "json", required: true },
      ],
    };
    expect(entryFor(submissions, { forms: "f1" })).toEqual({
      form: "f1",
      data: { name: "first deploy" },
    });
  });

  it("writes no template where the project has no collection of its own to draw", () => {
    const templates = {
      slug: "templates",
      fields: [{ name: "title", type: "text", required: true }],
    };
    expect(entryFor(templates, {}, [])).toBeNull();
    expect(
      entryFor(templates, {}, [
        { slug: "posts", fields: [{ name: "slug", type: "text" }] },
      ])
    ).toMatchObject({ collection: "posts" });
  });
});

describe("the collections the write check writes", () => {
  it("leaves out an internal collection and one its plugin retired, and writes the rest", () => {
    const collections = [
      { slug: "pages" },
      { slug: "layouts" },
      { slug: "form-uploads", internal: true },
    ];

    const { writable, internal, retired } = collectionsToWrite(collections);

    expect(writable.map(c => c.slug)).toEqual(["pages"]);
    expect(internal.map(c => c.slug)).toEqual(["form-uploads"]);
    expect(retired.map(c => c.slug)).toEqual(["layouts"]);
  });

  it("asks for a retired collection where its plugin is registered", () => {
    expect(
      missingRuleCollections(
        ["@nextlyhq/plugin-page-builder"],
        [{ slug: "templates" }]
      )
    ).toContain(
      '@nextlyhq/plugin-page-builder is registered and has no collection "layouts", which this check holds a rule for'
    );
    expect(missingRuleCollections([], [])).toEqual([]);
  });
});

describe("a plugin rule's collection", () => {
  it("must be there when its plugin is registered", () => {
    expect(
      missingRuleCollections(
        ["@nextlyhq/plugin-form-builder"],
        [{ slug: "forms" }]
      )
    ).toEqual([
      '@nextlyhq/plugin-form-builder is registered and has no collection "form-submissions", which this check holds a rule for',
    ]);
  });

  it("is not asked for where its plugin is not registered", () => {
    expect(missingRuleCollections([], [])).toEqual([]);
    expect(
      missingRuleCollections(
        ["@nextlyhq/plugin-form-builder", "@nextlyhq/plugin-page-builder"],
        [
          { slug: "forms" },
          { slug: "form-submissions" },
          { slug: "templates" },
          { slug: "layouts" },
        ]
      )
    ).toEqual([]);
  });
});

describe("the order collections are written in", () => {
  it("writes a relationship's target before the collection that points at it", () => {
    const order = writeOrder([
      {
        slug: "submissions",
        fields: [{ type: "relationship", relationTo: "forms" }],
      },
      { slug: "forms", fields: [] },
    ]).map(c => c.slug);
    expect(order).toEqual(["forms", "submissions"]);
  });

  it("still writes every collection of a cycle", () => {
    const order = writeOrder([
      { slug: "a", fields: [{ type: "relationship", relationTo: "b" }] },
      { slug: "b", fields: [{ type: "relationship", relationTo: "a" }] },
    ]).map(c => c.slug);
    expect(order.sort()).toEqual(["a", "b"]);
  });
});

describe("a read-back", () => {
  it("is clean when every field reads back as written", () => {
    expect(
      readBackDifferences(
        {
          title: "x",
          at: "2026-01-02T03:04:05.000Z",
          data: { b: 1, a: [2] },
          form: "f1",
        },
        {
          title: "x",
          at: new Date("2026-01-02T03:04:05Z"),
          data: { a: [2], b: 1 },
          form: { id: "f1" },
        }
      )
    ).toEqual([]);
  });

  it("compares a list of objects whatever order the database gives their keys", () => {
    expect(
      readBackDifferences(
        { fields: [{ type: "text", name: "name" }] },
        { fields: [{ name: "name", type: "text" }] }
      )
    ).toEqual([]);
    expect(
      readBackDifferences(
        { fields: [{ type: "text", name: "name" }] },
        { fields: [{ name: "other", type: "text" }] }
      )
    ).toHaveLength(1);
  });

  it("names a field that reads back different, or not at all", () => {
    expect(readBackDifferences({ title: "x", n: 1 }, { title: "y" })).toEqual([
      'title: wrote "x", read "y"',
      "n: wrote 1, read undefined",
    ]);
  });
});

describe("the search index", () => {
  let dir;
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "first-deploy-search-"));
  });
  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  function project({ build, status, pagefind }) {
    writeFileSync(
      join(dir, "package.json"),
      JSON.stringify({ scripts: { build } })
    );
    mkdirSync(join(dir, "scripts"), { recursive: true });
    writeFileSync(join(dir, "scripts/build-search-index.mjs"), "");
    mkdirSync(join(dir, "public"), { recursive: true });
    if (status)
      writeFileSync(
        join(dir, "public/search-status.json"),
        JSON.stringify({ state: status })
      );
    if (pagefind) {
      mkdirSync(join(dir, "public/pagefind"), { recursive: true });
      writeFileSync(join(dir, "public/pagefind/pagefind.js"), "");
    }
  }
  const last = "next build && node scripts/build-search-index.mjs";

  it("is not asked of a project that ships no builder", () => {
    writeFileSync(
      join(dir, "package.json"),
      JSON.stringify({ scripts: { build: "next build" } })
    );
    expect(searchIndexProblems(dir)).toBeNull();
  });

  it("passes a built index, and an empty one, written by the last step", () => {
    project({ build: last, status: "built", pagefind: true });
    expect(searchIndexProblems(dir)).toEqual([]);
    rmSync(join(dir, "public/pagefind"), { recursive: true });
    writeFileSync(
      join(dir, "public/search-status.json"),
      JSON.stringify({ state: "empty" })
    );
    expect(searchIndexProblems(dir)).toEqual([]);
  });

  it("fails a builder that is not the build's last step", () => {
    project({
      build: "node scripts/build-search-index.mjs && next build",
      status: "built",
      pagefind: true,
    });
    expect(searchIndexProblems(dir)).toEqual([
      `the build script's last step is "next build", not scripts/build-search-index.mjs`,
    ]);
  });

  it("fails a last step that only names the builder, and passes one that runs it as ./", () => {
    project({
      build: "next build && echo scripts/build-search-index.mjs",
      status: "built",
      pagefind: true,
    });
    expect(searchIndexProblems(dir)).toEqual([
      `the build script's last step is "echo scripts/build-search-index.mjs", not scripts/build-search-index.mjs`,
    ]);
    writeFileSync(
      join(dir, "package.json"),
      JSON.stringify({
        scripts: {
          build: "next build && node ./scripts/build-search-index.mjs",
        },
      })
    );
    expect(searchIndexProblems(dir)).toEqual([]);
  });

  it("fails a status file that names no state", () => {
    project({ build: last, pagefind: true });
    writeFileSync(join(dir, "public/search-status.json"), JSON.stringify({}));
    expect(searchIndexProblems(dir)).toEqual([
      "public/search-status.json names no state",
    ]);
  });

  it("fails a build that wrote no status, or an index it says it built and did not", () => {
    project({ build: last });
    expect(searchIndexProblems(dir)).toEqual([
      "public/search-status.json was not written",
    ]);
    writeFileSync(
      join(dir, "public/search-status.json"),
      JSON.stringify({ state: "built" })
    );
    expect(searchIndexProblems(dir)).toEqual([
      "the index says built, and public/pagefind has no pagefind.js",
    ]);
  });
});

describe("a migrate:status --check verdict", () => {
  const document = body => JSON.stringify(body);

  it("is clean only where the command exits 0", () => {
    expect(statusProblems({ status: 0, stdout: "", stderr: "" })).toEqual([]);
  });

  it("names each difference and each migration out of step from the document, not the log", () => {
    const run = {
      status: 2,
      stdout: document({
        schema: {
          tables: 124,
          differences: [
            {
              kind: "-",
              table: "dc_pages",
              detail: "dc_pages.title absent from DB",
            },
            {
              kind: "-",
              table: "dc_pages",
              detail:
                "index 'idx_dc_pages_layout' on 'dc_pages' absent from DB",
            },
          ],
        },
        outOfStep: [
          { filename: "20261218_000001_init", reason: "not applied here" },
        ],
      }),
      stderr: "[WARN] a line the planner logs about a table it leaves alone",
    };

    expect(statusProblems(run)).toEqual([
      "exited 2",
      "- dc_pages.title absent from DB",
      "- index 'idx_dc_pages_layout' on 'dc_pages' absent from DB",
      "20261218_000001_init: not applied here",
    ]);
  });

  it("names the error of a run that could not tell, and the log of one with no document", () => {
    expect(
      statusProblems({
        status: 1,
        stdout: document({ error: "A migration is in progress." }),
        stderr: "",
      })
    ).toEqual(["exited 1", "A migration is in progress."]);
    expect(
      statusProblems({
        status: 1,
        stdout: "not json",
        stderr: "the database could not be read",
      })
    ).toEqual(["exited 1", "not json", "the database could not be read"]);
  });
});

describe("an edited plugin module", () => {
  it("is named from the plugin's own --check document", () => {
    const run = {
      status: 2,
      stdout: JSON.stringify({
        outOfStep: [
          {
            filename: "plugin:@nextlyhq/plugin-seo/20261201_000000_init",
            reason: "edited since it was applied (checksum differs)",
          },
        ],
      }),
      stderr: "",
    };

    expect(statusProblems(run)).toEqual([
      "exited 2",
      "plugin:@nextlyhq/plugin-seo/20261201_000000_init: edited since it was applied (checksum differs)",
    ]);
  });
});

describe("the plugins a start registers", () => {
  const website = [
    "@nextlyhq/plugin-page-builder",
    "@nextlyhq/plugin-seo",
    "@nextlyhq/plugin-form-builder",
  ];

  it("pass only as exactly the expected set, in any order", () => {
    expect(pluginSetProblems(website, [...website].reverse())).toEqual([]);
    expect(pluginSetProblems([], [])).toEqual([]);
  });

  it("name one expected feature the start lost, and one it gained", () => {
    expect(
      pluginSetProblems(website, [
        "@nextlyhq/plugin-page-builder",
        "@nextlyhq/plugin-form-builder",
      ])
    ).toEqual(["@nextlyhq/plugin-seo is expected and not registered"]);
    expect(pluginSetProblems([], ["@nextlyhq/plugin-seo"])).toEqual([
      "@nextlyhq/plugin-seo is registered and not expected",
    ]);
  });

  it("are read from --plugins, a list or none", () => {
    expect(expectedPlugins(["--plugins", website.join(",")])).toEqual(website);
    expect(expectedPlugins(["--plugins", "none"])).toEqual([]);
    expect(expectedPlugins([])).toBeNull();
    expect(expectedPlugins(["--plugins"])).toBeNull();
  });
});

describe("a Single's round trip", () => {
  const single = {
    slug: "site",
    fields: [
      { name: "title", type: "text" },
      { name: "links", type: "repeater" },
    ],
  };

  it("is clean when the same document reads back with every field as written", () => {
    const written = {
      id: "s1",
      title: "Hello",
      links: [{ label: "a" }],
      updatedAt: "x",
    };
    expect(
      singleDifferences(single, written, { ...written, updatedAt: "y" })
    ).toEqual([]);
  });

  it("names a field that reads back different in the same document", () => {
    expect(
      singleDifferences(
        single,
        { id: "s1", title: "expected" },
        { id: "s1", title: "corrupted" }
      )
    ).toEqual(['site: title: wrote "expected", read "corrupted"']);
  });

  it("reads a checkbox stored as 1 or 0 as true or false, and still names a changed one", () => {
    const flagged = {
      slug: "seo",
      fields: [{ name: "large", type: "checkbox" }],
    };
    expect(
      singleDifferences(
        flagged,
        { id: "s1", large: 1 },
        { id: "s1", large: true }
      )
    ).toEqual([]);
    expect(
      singleDifferences(
        flagged,
        { id: "s1", large: 1 },
        { id: "s1", large: false }
      )
    ).toEqual(["seo: large: wrote true, read false"]);
  });

  it("names a document not stored, or another document", () => {
    expect(singleDifferences(single, { id: "s1" }, null)).toEqual([
      "site: its default document was not stored",
    ]);
    expect(singleDifferences(single, { id: "s1" }, { id: "s2" })).toEqual([
      "site: wrote s1, read s2",
    ]);
  });
});
