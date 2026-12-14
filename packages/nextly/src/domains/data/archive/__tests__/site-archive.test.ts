/**
 * A small site's archive, written from fixed values: the golden file of the
 * whole archive, and the properties it must hold whatever the golden says.
 *
 * The golden file (`__fixtures__/small-site.nextly.txt`) lists every entry of
 * the file in order with its content, and the SHA-256 of the whole file, so a
 * change to any byte the writer puts out (a key's order, a tar header, a
 * part's split) shows in review as a change to that file.
 */
import { Readable } from "node:stream";

import { beforeAll, describe, expect, it, vi } from "vitest";

import { loadDialectTables } from "../../../../database/dialect-tables";
import { DEFAULT_READ_MAX_BYTES } from "../../../../storage/fetch-stored-bytes";
import { MANIFEST_PATH, mediaFileHashOf, SETTINGS_PATHS } from "../format";
import { openArchive } from "../read-archive";
import { entryLineSchema } from "../schemas/parts";
import { documentOf } from "../site/documents";
import { writeSiteArchive } from "../site/site-archive";
import { createTempDirSpool, type ArchiveSpool } from "../spool";

import {
  bytesOf,
  MADE_AT,
  sha256Of,
  tarFiles,
} from "./helpers/fixture-archive";
import {
  LOGO,
  PASSWORD_DEFAULT,
  STALE_SHA256,
  stubSite,
  T0,
  T1,
} from "./helpers/stub-site";

// The versions API resolves a collection's current schema through the
// service container, which a unit test does not start: here it answers the
// stub site's schema instead.
vi.mock("../../../../api/versions-access", async importOriginal => ({
  ...(await importOriginal<Record<string, unknown>>()),
  currentRedactionSchema: (await import("./helpers/stub-site"))
    .stubRedactionSchema,
}));

beforeAll(async () => {
  await loadDialectTables("sqlite");
});

/** The small site written with history and media files, as bytes. */
async function writeSmallSite() {
  const { source, db } = stubSite();
  const written = await writeSiteArchive(source, {
    history: true,
    mediaFiles: true,
    readAs: { overrideAccess: true },
    madeBy: { kind: "agent", id: "agent-1", name: "Content agent" },
    madeFor: { kind: "person", id: "u1", name: "Sara" },
    site: { siteId: "site-1", environment: "production" },
    now: () => new Date(MADE_AT),
  });
  return { ...written, bytes: await bytesOf(written.stream), db };
}

/** The archive as the golden file lists it. */
async function rendered(bytes: Buffer): Promise<string> {
  const out = [`SHA-256 of the file: ${sha256Of(bytes)}`];
  for (const file of await tarFiles(bytes)) {
    out.push("", `== ${file.name} (${file.body.length} bytes)`);
    if (mediaFileHashOf(file.name) !== undefined) {
      out.push(`bytes with SHA-256 ${sha256Of(file.body)}`);
      continue;
    }
    for (const line of file.body.toString("utf8").split("\n")) {
      if (line !== "") out.push(JSON.stringify(JSON.parse(line), null, 2));
    }
  }
  return `${out.join("\n")}\n`;
}

describe("a small site's archive", () => {
  it("is the golden file", async () => {
    const { bytes } = await writeSmallSite();
    await expect(await rendered(bytes)).toMatchFileSnapshot(
      "./__fixtures__/small-site.nextly.txt"
    );
  });

  it("is written the same, byte for byte, every time", async () => {
    const first = await writeSmallSite();
    const second = await writeSmallSite();
    expect(sha256Of(second.bytes)).toBe(sha256Of(first.bytes));
  });

  it("opens as it was written", async () => {
    const { manifest, bytes } = await writeSmallSite();
    const opened = await openArchive(Readable.from([bytes]));
    expect(opened.manifest).toEqual(manifest);
    for await (const each of opened.entries()) {
      if (each.type === "lines") for await (const line of each.lines) void line;
      if (each.type === "media-file")
        for await (const chunk of each.stream) void chunk;
    }
  });

  it("stores the shared file once, under the SHA-256 of its bytes, never a record's stale one", async () => {
    const { bytes, manifest } = await writeSmallSite();
    const files = (await tarFiles(bytes)).filter(
      file => mediaFileHashOf(file.name) !== undefined
    );
    expect(files.map(file => file.name)).toEqual([
      `media/files/${sha256Of(LOGO)}`,
    ]);
    expect(manifest.counts.media).toEqual({
      records: 2,
      folders: 1,
      files: 1,
      fileBytes: LOGO.length,
    });
    const index = (await tarFiles(bytes)).find(
      file => file.name === "media/index.ndjson"
    );
    const records = index!.body
      .toString("utf8")
      .trim()
      .split("\n")
      .map(line => JSON.parse(line) as { id: string; sha256: string });
    expect(records.map(r => [r.id, r.sha256])).toEqual([
      ["m1", sha256Of(LOGO)],
      ["m2", sha256Of(LOGO)],
    ]);
    expect(JSON.stringify(records)).not.toContain(STALE_SHA256);
  });

  it("gives a record with no fingerprint the one it read, and leaves a record's own alone", async () => {
    const { db } = await writeSmallSite();
    expect(db.updates).toEqual([
      { table: "media", data: { sha256: sha256Of(LOGO) } },
    ]);
  });

  it("writes only the settings that move with content", async () => {
    const { bytes } = await writeSmallSite();
    const files = await tarFiles(bytes);
    const settings = JSON.parse(
      files
        .find(file => file.name === SETTINGS_PATHS.content)!
        .body.toString("utf8")
    ) as { tables: Record<string, Array<Record<string, unknown>>> };
    expect(settings.tables.site_settings).toEqual([
      expect.objectContaining({ id: "s1", application_name: "Harbor Cafe" }),
    ]);
    const row = settings.tables.site_settings[0];
    // The site's address describes this site; the admin's address is a
    // person's; the preview counter is the site's own working state.
    expect(row).not.toHaveProperty("site_url");
    expect(row).not.toHaveProperty("admin_email");
    expect(row).not.toHaveProperty("preview_token_generation");
    expect(files.some(file => file.name === SETTINGS_PATHS.site)).toBe(false);
  });

  it("names the manifest first", async () => {
    const { bytes } = await writeSmallSite();
    expect((await tarFiles(bytes))[0].name).toBe(MANIFEST_PATH);
  });
});

describe("who the archive reads as", () => {
  it("carries each entry's author only for a trusted reader, since a read never tells anyone else", async () => {
    const { source } = stubSite({ versions: false });
    const written = await writeSiteArchive(source, {
      history: false,
      mediaFiles: false,
      readAs: { overrideAccess: false, user: { id: "u2" } },
      madeBy: { kind: "person", id: "u2", name: "Editor" },
      madeFor: null,
      site: { siteId: null, environment: "local" },
      now: () => new Date(MADE_AT),
    });
    const files = await tarFiles(await bytesOf(written.stream));
    const lines = files
      .find(file => file.name === "content/posts/1.ndjson")!
      .body.toString("utf8")
      .trim()
      .split("\n")
      .map(line => JSON.parse(line) as { id: string; createdBy: unknown });
    expect(lines.map(line => [line.id, line.createdBy])).toEqual([
      ["p1", null],
      ["p2", null],
    ]);
  });
  it("carries no settings for a person, and names them as unreadable", async () => {
    // Each settings table has its own read rule (email templates their own
    // permission, the site's settings theirs), which the labels do not say:
    // the labels say what may leave the site, not who may read it.
    const { source } = stubSite({ versions: false });
    const written = await writeSiteArchive(source, {
      history: false,
      mediaFiles: false,
      readAs: { overrideAccess: false, user: { id: "u2" } },
      madeBy: { kind: "person", id: "u2", name: "Editor" },
      madeFor: null,
      site: { siteId: null, environment: "local" },
      now: () => new Date(MADE_AT),
    });
    const files = await tarFiles(await bytesOf(written.stream));
    const settings = JSON.parse(
      files
        .find(file => file.name === SETTINGS_PATHS.content)!
        .body.toString("utf8")
    ) as { tables: Record<string, unknown> };
    expect(settings.tables).toEqual({});
    expect(written.warnings.unreadable).toContainEqual({ kind: "settings" });
  });
});

/** Every line of the parts whose path starts with `prefix`, as JSON. */
async function linesUnder(
  bytes: Buffer,
  prefix: string
): Promise<Array<Record<string, unknown>>> {
  return (await tarFiles(bytes))
    .filter(file => file.name.startsWith(prefix))
    .flatMap(file =>
      file.body
        .toString("utf8")
        .trim()
        .split("\n")
        .map(line => JSON.parse(line) as Record<string, unknown>)
    );
}

/** A stub site written with no history and no files, as bytes. */
async function writeStub(site: ReturnType<typeof stubSite>, history = false) {
  const written = await writeSiteArchive(site.source, {
    history,
    mediaFiles: false,
    readAs: { overrideAccess: true },
    madeBy: null,
    madeFor: null,
    site: { siteId: null, environment: "local" },
    now: () => new Date(MADE_AT),
  });
  return { manifest: written.manifest, bytes: await bytesOf(written.stream) };
}

describe("what the schema part leaves out", () => {
  it("never carries a password field's default, however deep it sits", async () => {
    const { bytes } = await writeSmallSite();
    const schema = (await tarFiles(bytes)).find(
      file => file.name === "schema/schema.json"
    );
    expect(schema?.body.toString("utf8")).toContain('"pin"');
    expect(bytes.includes(Buffer.from(PASSWORD_DEFAULT))).toBe(false);
  });

  it("never carries a password inside a container's default, and keeps the rest of it", async () => {
    // Each container's default holds a password beside a value that is not
    // one: the password must go, and the value beside it stay, so a writer
    // that drops every default whole is told apart from one that strips it.
    const site = stubSite();
    const containers = [
      {
        name: "login",
        type: "group",
        fields: [
          { name: "pin", type: "password" },
          { name: "hint", type: "text" },
        ],
        defaultValue: { pin: "group-secret-1111", hint: "kept-group-hint" },
      },
      {
        name: "keys",
        type: "repeater",
        fields: [
          { name: "secret", type: "password" },
          { name: "label", type: "text" },
        ],
        defaultValue: [
          { secret: "repeater-secret-2222", label: "kept-repeater-label" },
        ],
      },
      {
        name: "outer",
        type: "group",
        fields: [
          {
            name: "inner",
            type: "group",
            fields: [
              { name: "pin", type: "password" },
              { name: "note", type: "text" },
            ],
          },
        ],
        defaultValue: {
          inner: { pin: "nested-secret-3333", note: "kept-nested-note" },
        },
      },
      {
        name: "card",
        type: "component",
        component: "login-card",
        defaultValue: { code: "component-secret-4444", title: "kept-card" },
      },
    ];
    const registries = site.source.registries;
    const source = {
      ...site.source,
      registries: {
        ...registries,
        collections: {
          getAllCollections: async () =>
            (await registries.collections.getAllCollections()).map(
              collection => ({
                ...collection,
                fields: [...(collection.fields as unknown[]), ...containers],
              })
            ),
        },
        fieldGroups: {
          getAllComponents: () =>
            Promise.resolve([
              {
                slug: "login-card",
                tableName: "comp_login_card",
                fields: [
                  { name: "code", type: "password" },
                  { name: "title", type: "text" },
                ],
              },
            ]),
        },
      },
    };
    const { bytes } = await writeStub({ ...site, source });
    const schema = (await tarFiles(bytes))
      .find(file => file.name === "schema/schema.json")
      ?.body.toString("utf8");
    for (const kept of [
      "kept-group-hint",
      "kept-repeater-label",
      "kept-nested-note",
      "kept-card",
    ]) {
      expect(schema).toContain(kept);
    }
    for (const secret of [
      "group-secret-1111",
      "repeater-secret-2222",
      "nested-secret-3333",
      "component-secret-4444",
    ]) {
      expect(bytes.includes(Buffer.from(secret)), secret).toBe(false);
    }
  });
});

describe("a media file larger than a fetched response may be", () => {
  it("is read whole up to the size its record names, where storage cannot stream", async () => {
    const large = Buffer.alloc(DEFAULT_READ_MAX_BYTES + 1024, 7);
    const { source } = stubSite({ mediaFile: large });
    const written = await writeSiteArchive(source, {
      history: false,
      mediaFiles: true,
      readAs: { overrideAccess: true },
      madeBy: null,
      madeFor: null,
      site: { siteId: null, environment: "local" },
      now: () => new Date(MADE_AT),
    });
    const files = (await tarFiles(await bytesOf(written.stream))).filter(file =>
      file.name.startsWith("media/files/")
    );
    expect(files.map(file => file.body.length)).toEqual([large.length]);
    expect(files[0].name).toBe(`media/files/${sha256Of(large)}`);
  });
});

describe("columns plugins add to media", () => {
  it("names each one labelled to leave, which this file does not carry, and none labelled to stay", async () => {
    const site = stubSite();
    const { archives } = site.source.plugins;
    const source = {
      ...site.source,
      plugins: {
        ...site.source.plugins,
        archives: {
          ...archives,
          labels: {
            ...archives.labels,
            contributedColumns: {
              media: [
                { name: "credit_line", label: "content" as const },
                { name: "review_state", label: "runtime" as const },
                { name: "scratch_note" },
              ],
            },
          },
        },
      },
    };
    const written = await writeSiteArchive(source, {
      history: false,
      mediaFiles: false,
      readAs: { overrideAccess: true },
      madeBy: null,
      madeFor: null,
      site: { siteId: null, environment: "local" },
      now: () => new Date(MADE_AT),
    });
    await bytesOf(written.stream);
    expect(written.warnings.notCarried).toEqual([
      { table: "media", column: "credit_line" },
    ]);
    // A column nobody labelled stays home and is named as unlabelled, as
    // before: it is not one the file fails to carry.
    expect(written.warnings.unlabelled).toContainEqual({
      table: "media",
      column: "scratch_note",
    });
  });
});

describe("media tags", () => {
  it("are the list the column answers", async () => {
    const { bytes } = await writeSmallSite();
    const tags = (await linesUnder(bytes, "media/index.ndjson")).map(
      line => line.tags
    );
    expect(tags).toEqual([["brand"], ["brand"]]);
  });

  /** The small site's records with `tags` as the read hands them. */
  async function tagsWritten(handed: unknown): Promise<unknown[]> {
    const { source } = stubSite();
    const db: typeof source.db = {
      ...source.db,
      select: async <T>(
        table: string,
        options?: Parameters<typeof source.db.select>[1]
      ) => {
        const rows = await source.db.select<Record<string, unknown>>(
          table,
          options
        );
        return (
          table === "media" ? rows.map(row => ({ ...row, tags: handed })) : rows
        ) as T[];
      },
    };
    const written = await writeSiteArchive(
      { ...source, db },
      {
        history: false,
        mediaFiles: false,
        readAs: { overrideAccess: true },
        madeBy: null,
        madeFor: null,
        site: { siteId: null, environment: null },
        now: () => new Date(MADE_AT),
      }
    );
    const bytes = await bytesOf(written.stream);
    return (await linesUnder(bytes, "media/index.ndjson")).map(
      line => line.tags
    );
  }

  it("keep a list of two tags as both", async () => {
    expect(await tagsWritten(["hero", "brand"])).toEqual([
      ["hero", "brand"],
      ["hero", "brand"],
    ]);
  });

  it("read stored text handed past the column exactly as the column reads it", async () => {
    // A JSON list of strings is its list; anything else is one bare tag, a
    // JSON list of numbers among them, as the SQLite column reads them.
    for (const [stored, read] of [
      ['["hero","brand"]', ["hero", "brand"]],
      ["hero", ["hero"]],
      ["[1,2]", ["[1,2]"]],
    ] as const) {
      expect(await tagsWritten(stored), stored).toEqual([read, read]);
    }
  });
});

describe("the parts kept for the file", () => {
  it("are named to the site's operator when they cannot be removed, without stopping the file's reader", async () => {
    const real = await createTempDirSpool();
    const failing: ArchiveSpool = {
      append: (path, bytes) => real.append(path, bytes),
      read: path => real.read(path),
      dispose: async () => {
        await real.dispose();
        throw new Error("the temporary folder is gone");
      },
    };
    const { source, warnings } = stubSite();
    const written = await writeSiteArchive(source, {
      history: false,
      mediaFiles: false,
      readAs: { overrideAccess: true },
      madeBy: null,
      madeFor: null,
      site: { siteId: null, environment: "local" },
      now: () => new Date(MADE_AT),
      spool: failing,
    });
    await bytesOf(written.stream);
    // An unhandled rejection from the disposal would fail this run.
    await new Promise(resolve => setTimeout(resolve, 20));
    expect(warnings).toEqual([
      expect.objectContaining({
        meta: { error: "the temporary folder is gone" },
      }),
    ]);
  });
});

describe("paging through a collection", () => {
  it("writes every entry once when the read hooks reorder each page", async () => {
    const site = stubSite({
      extraPosts: 205,
      readHook: docs => [...docs].reverse(),
    });
    const { bytes } = await writeStub(site);
    const ids = (await linesUnder(bytes, "content/posts/")).map(
      line => line.id
    );
    expect(ids).toHaveLength(207);
    expect(new Set(ids).size).toBe(207);
  });

  it("goes on to the next page when the read hooks drop an entry from one", async () => {
    const site = stubSite({ extraPosts: 205, readHook: docs => docs.slice(1) });
    const { bytes } = await writeStub(site);
    const ids = (await linesUnder(bytes, "content/posts/")).map(
      line => line.id
    );
    // One entry dropped from each of the three pages, none of the rest.
    expect(ids).toHaveLength(204);
    expect(ids).toContain("p0207");
  });
});

describe("history", () => {
  it("keeps a collection's history apart from that of a Single with the same slug", async () => {
    const { manifest, bytes } = await writeStub(
      stubSite({ singleNamedPosts: true }),
      true
    );
    const parts = manifest.parts.filter(part => part.kind === "versions");
    expect(
      parts.map(part => [part.kind === "versions" && part.scope, part.path])
    ).toEqual([
      ["collection", "versions/collections/posts/1.ndjson"],
      ["single", "versions/singles/posts/1.ndjson"],
    ]);
    expect(
      (await linesUnder(bytes, "versions/singles/posts/")).map(
        line => line.entryId
      )
    ).toEqual(["s1"]);
    const opened = await openArchive(Readable.from([bytes]));
    for await (const each of opened.entries()) {
      if (each.type === "lines") for await (const line of each.lines) void line;
    }
  });
});

describe("an entry line", () => {
  it("holds every language with its own status, the shared values, the dates and the author", () => {
    const doc = {
      id: "p1",
      status: "published",
      title: "Hello",
      heading: "Hello",
      createdAt: T0,
      updatedAt: T1,
      firstPublishedAt: T0,
      _allLocales: { heading: { en: "Hello", de: "Hallo", fr: null } },
      _translations: {
        en: { translated: true, status: "published" },
        de: { translated: true, status: "draft" },
        fr: { translated: false },
      },
      _rev: "1.en:1",
    };
    const line = {
      ...documentOf(doc, { default: "en", all: ["en", "de", "fr"] }, true),
      createdBy: "u1",
      workingDrafts: [],
    };
    expect(line).toEqual({
      id: "p1",
      status: "published",
      createdAt: T0,
      updatedAt: T1,
      firstPublishedAt: T0,
      createdBy: "u1",
      values: { title: "Hello" },
      languages: {
        en: { status: "published", values: { heading: "Hello" } },
        de: { status: "draft", values: { heading: "Hallo" } },
      },
      workingDrafts: [],
    });
    expect(entryLineSchema.parse(line)).toEqual(line);
  });

  it("holds every value in `values` for a collection without languages", () => {
    const doc = {
      id: "n1",
      name: "Note",
      createdAt: T0,
      updatedAt: T0,
      _rev: "1",
    };
    expect(
      documentOf(doc, { default: "en", all: ["en", "de"] }, false)
    ).toEqual({
      id: "n1",
      status: null,
      createdAt: T0,
      updatedAt: T0,
      firstPublishedAt: null,
      values: { name: "Note" },
      languages: {},
    });
  });

  it("keeps a field named `status` as a value where there is no lifecycle, whatever it holds", () => {
    const doc = { id: "n1", status: 3, label: "Three", _rev: "1" };
    const line = documentOf(doc, null, false);
    expect(line.status).toBeNull();
    expect(line.values).toEqual({ status: 3, label: "Three" });
  });

  it("takes any status the lifecycle stores, however long", () => {
    const status =
      "awaiting-review-by-the-editorial-board-and-the-legal-team-before-it-goes-out";
    const line = {
      ...documentOf({ id: "n1", status, _rev: "1" }, null, true),
      createdBy: null,
      workingDrafts: [],
    };
    expect(line.status).toBe(status);
    expect(entryLineSchema.parse(line)).toEqual(line);
  });
});
