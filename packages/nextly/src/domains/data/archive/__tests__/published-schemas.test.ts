/**
 * What the writer puts out against the published JSON Schemas themselves,
 * read from `docs/data/archive-format/` and judged by a JSON Schema validator
 * that knows nothing of zod.
 *
 * `scripts/check-archive-schemas.mjs` holds the published files to the zod
 * schemas the code uses; this shows the conversion keeps their meaning: a
 * real archive's manifest and every value it holds pass, and a manifest
 * missing what the format requires, or naming a part the format does not
 * know, fails.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";

import Ajv2020 from "ajv/dist/2020";
import addFormats from "ajv-formats";
import { beforeAll, describe, expect, it, vi } from "vitest";

import { loadDialectTables } from "../../../../database/dialect-tables";
import { ARCHIVE_FORMAT_VERSION } from "../format";
import { PART_KINDS } from "../part-kinds";
import { archiveManifestSchema, type ArchivePart } from "../schemas/manifest";
import {
  archiveJsonSchemas,
  PUBLISHED_ARCHIVE_SCHEMAS,
} from "../schemas/published";
import { writeSiteArchive } from "../site/site-archive";

import { bytesOf, MADE_AT, tarFiles } from "./helpers/fixture-archive";
import { stubSite } from "./helpers/stub-site";

const PUBLISHED = join(
  __dirname,
  "../../../../../../../docs/data/archive-format"
);

/** Each part kind's published schema file. */
const FILE_OF: Record<ArchivePart["kind"], string> = {
  schema: "schema",
  settings: "settings",
  single: "single",
  content: "entry",
  versions: "version",
  "media-folders": "media-folder",
  "media-index": "media-record",
  plugin: "plugin-row",
};

function validatorFor(name: string) {
  const ajv = new Ajv2020({ strict: false, allErrors: true });
  addFormats(ajv);
  return ajv.compile(
    JSON.parse(readFileSync(join(PUBLISHED, `${name}.schema.json`), "utf8"))
  );
}

let files: Awaited<ReturnType<typeof tarFiles>>;
let manifest: Record<string, unknown>;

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
  const written = await writeSiteArchive(stubSite().source, {
    history: true,
    mediaFiles: true,
    readAs: { overrideAccess: true },
    madeBy: { kind: "person", id: "u1", name: "Sara" },
    madeFor: null,
    site: { siteId: "site-1", environment: "local" },
    now: () => new Date(MADE_AT),
  });
  files = await tarFiles(await bytesOf(written.stream));
  manifest = JSON.parse(files[0].body.toString("utf8")) as Record<
    string,
    unknown
  >;
});

describe("what is published", () => {
  it("is every schema the code checks an archive with, each under the name its part's schema file takes", () => {
    expect(PUBLISHED_ARCHIVE_SCHEMAS.manifest.schema).toBe(
      archiveManifestSchema
    );
    for (const [kind, { schema }] of Object.entries(PART_KINDS)) {
      const name = FILE_OF[kind as ArchivePart["kind"]];
      expect(PUBLISHED_ARCHIVE_SCHEMAS[name]?.schema, kind).toBe(schema);
    }
  });
});

describe("each published file", () => {
  it("names itself by the format version and its file, as draft 2020-12 JSON Schema", () => {
    const files = archiveJsonSchemas();
    expect(Object.keys(files).sort()).toEqual(
      Object.keys(PUBLISHED_ARCHIVE_SCHEMAS)
        .map(name => `${name}.schema.json`)
        .sort()
    );
    for (const [file, schema] of Object.entries(files)) {
      expect(schema.$id).toBe(
        `https://nextlyhq.com/schemas/archive/v${ARCHIVE_FORMAT_VERSION}/${file}`
      );
      expect(schema.$schema).toBe(
        "https://json-schema.org/draft/2020-12/schema"
      );
    }
  });
});

describe("the published manifest schema", () => {
  it("takes the manifest a site's archive is written with", () => {
    const validate = validatorFor("manifest");
    expect(validate(manifest), JSON.stringify(validate.errors)).toBe(true);
  });

  it("refuses a manifest whose part has no SHA-256", () => {
    const validate = validatorFor("manifest");
    const parts = (manifest.parts as Array<Record<string, unknown>>).map(
      ({ sha256: _dropped, ...part }) => part
    );
    expect(validate({ ...manifest, parts })).toBe(false);
  });

  it("refuses a manifest naming a part kind the format does not have", () => {
    const validate = validatorFor("manifest");
    const parts = [
      ...(manifest.parts as Array<Record<string, unknown>>),
      {
        kind: "users",
        path: "users/1.ndjson",
        sha256: "a".repeat(64),
        bytes: 1,
        lines: 1,
      },
    ];
    expect(validate({ ...manifest, parts })).toBe(false);
  });

  it("refuses an export that says it is encrypted, and a backup that does not", () => {
    const validate = validatorFor("manifest");
    const encryption = {
      algorithm: "aes-256-gcm",
      keyFingerprint: "a".repeat(64),
    };
    expect(validate({ ...manifest, encryption })).toBe(false);
    expect(validate({ ...manifest, profile: "backup" })).toBe(false);
    expect(validate({ ...manifest, profile: "backup", encryption })).toBe(true);
  });
});

describe("the published part schemas", () => {
  it("take every value of every part the archive holds", () => {
    const parts = manifest.parts as ArchivePart[];
    expect(new Set(parts.map(part => part.kind)).size).toBeGreaterThanOrEqual(
      7
    );
    for (const part of parts) {
      const validate = validatorFor(FILE_OF[part.kind]);
      const text = files
        .find(file => file.name === part.path)!
        .body.toString("utf8");
      const values =
        PART_KINDS[part.kind].layout === "json"
          ? [JSON.parse(text)]
          : text
              .trim()
              .split("\n")
              .map(line => JSON.parse(line) as unknown);
      for (const value of values) {
        expect(
          validate(value),
          `${part.path}: ${JSON.stringify(validate.errors)}`
        ).toBe(true);
      }
    }
  });

  it("refuse an entry line with a language status that is not text", () => {
    const validate = validatorFor("entry");
    const line = JSON.parse(
      files
        .find(file => file.name === "content/posts/1.ndjson")!
        .body.toString("utf8")
        .split("\n")[0]
    ) as { languages: Record<string, { status: unknown }> };
    line.languages.en.status = 1;
    expect(validate(line)).toBe(false);
  });
});
