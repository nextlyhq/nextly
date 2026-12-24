/**
 * A version's field groups are read by the group their field declares.
 *
 * A field that declares one field group holds instances of that group, and a version records them
 * under it, at every depth: inside a group with no name too, whose containers are columns of the
 * row. Reading a version applies that group's field rules, as reading the document does, for a
 * person and for a read-only key, and a field the group shows stays shown.
 */
// Set before the harness boots: signing API keys reads it once.
process.env.NEXTLY_SECRET =
  process.env.NEXTLY_SECRET ??
  "test-secret-must-be-at-least-32-characters-long!!";

import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import { superAdminUser } from "../../../__tests__/fixtures/permission-holders";
import {
  defineCollection,
  defineFieldGroup,
  fieldGroup,
  group,
  text,
} from "../../../config";
import { dispatchCollections } from "../../../dispatcher/handlers/collection-dispatcher";
import { dispatchSingles } from "../../../dispatcher/handlers/single-dispatcher";
import {
  describeEachDialect,
  STORAGE_MODES,
} from "../../../plugins/__tests__/helpers/dialect-matrix";
import {
  createTestNextly,
  type TestNextly,
} from "../../../plugins/test-nextly";
import type { ServiceContainer } from "../../../services";
import {
  fieldGroupTypeKeys,
  readFieldGroupType,
} from "../storage/field-group-type-key";

import { documentRequests, one, type Doc } from "./helpers/document-requests";

const WRITER = "declared-group-writer";
const MAKER = "declared-group-maker";
const notTheWriter = ({ user }: { user?: { id?: string } | null }) =>
  user?.id !== WRITER;
/** An instance claiming `slug` under every spelling of the type key. */
const claiming = (slug: string): Doc =>
  Object.fromEntries(fieldGroupTypeKeys.map(key => [key, slug]));
const NOTE = "kept-from-the-writer";

// As the Builder stores them. A collection takes a group with no name at its top through a schema
// change; a Single holds one inside a named group.
const ENTRY_FIELDS = [
  { name: "title", type: "text" },
  {
    type: "group",
    fields: [
      {
        name: "details",
        type: "group",
        fields: [{ name: "pricing", type: "component", component: "price" }],
      },
    ],
  },
  { name: "banner", type: "component", component: "hero" },
];
const SINGLE_FIELDS = [
  { name: "title", type: "text" },
  { name: "outer", type: "group", fields: [ENTRY_FIELDS[1]] },
  ENTRY_FIELDS[2],
];
const placed = (kind: Kind, pricing: Doc): Doc =>
  kind === "entry"
    ? { details: { pricing } }
    : { outer: { details: { pricing } } };
const pricingOf = (kind: Kind, doc: Doc): Doc | undefined => {
  const holder = kind === "entry" ? doc : (doc.outer as Doc | undefined);
  return one((holder?.details as Doc | undefined)?.pricing);
};

type Kind = "entry" | "single";

describeEachDialect("a version's field groups", dialect => {
  describe.each(STORAGE_MODES)("$name", ({ perLanguageStorage }) => {
    let t: TestNextly;
    let basePath: string;

    beforeAll(async () => {
      basePath = await mkdtemp(join(tmpdir(), "declared-group-"));
      // A Builder save applies its change in development only.
      vi.stubEnv("NODE_ENV", "development");
      t = await createTestNextly({
        dialect,
        perLanguageStorage,
        ...(perLanguageStorage
          ? { localization: { locales: ["en"], defaultLocale: "en" } }
          : {}),
        basePath,
        db: { migrationsDir: "./migrations", uiSchemaFile: "./ui-schema.json" },
        // A version recorded under another group, and a restore, which puts a version back as a
        // waiting change: drafts, and a field reaching the group a field used to declare.
        collections: [
          defineCollection({
            slug: "priced_drafts",
            status: true,
            versions: { drafts: true },
            fields: [
              text({ name: "title" }),
              group({
                name: "details",
                fields: [fieldGroup({ name: "pricing", component: "price" })],
              }),
              fieldGroup({ name: "banner", component: "hero" }),
              fieldGroup({ name: "legacy", component: "former" }),
            ],
          }),
        ],
        fieldGroups: [
          defineFieldGroup({
            slug: "price",
            fields: [
              text({ name: "label" }),
              text({ name: "note", access: { read: notTheWriter } }),
            ],
          }),
          defineFieldGroup({
            slug: "hero",
            fields: [text({ name: "label" }), text({ name: "note" })],
          }),
          // The group a field used to declare, for a version recorded under it.
          defineFieldGroup({
            slug: "former",
            fields: [text({ name: "label" }), text({ name: "caption" })],
          }),
        ],
      } as never);
      for (const person of [WRITER, MAKER]) await superAdminUser(t, person);
      await dispatchCollections(
        {} as ServiceContainer,
        "createCollection",
        {},
        {
          name: "priced",
          label: "Priced",
          versions: true,
          fields: [{ name: "title", type: "text" }],
        } as never
      );
      await dispatchCollections(
        {} as ServiceContainer,
        "applySchemaChanges",
        { collectionName: "priced" },
        { fields: ENTRY_FIELDS, confirmed: true, schemaVersion: 1 } as never
      );
      await dispatchSingles("createSingle", {}, {
        slug: "priced_page",
        label: "Priced page",
        versions: true,
        fields: SINGLE_FIELDS,
      } as never);
    }, 120_000);

    afterAll(async () => {
      await t?.destroy();
      vi.unstubAllEnvs();
      await rm(basePath, { recursive: true, force: true });
    });

    /** A document the maker saved with `note`, and its address. */
    async function made(kind: Kind, collection = "priced"): Promise<string> {
      const maker = await documentRequests(t, MAKER);
      const body = {
        title: "one",
        ...placed(kind, { label: "a", note: NOTE }),
      };
      if (kind === "entry") {
        const created = await maker.ok(
          maker.send("POST", `collections/${collection}/entries`, {
            ...body,
            ...(collection === "priced" ? {} : { status: "published" }),
          })
        );
        return `collections/${collection}/entries/${String(created.id)}`;
      }
      await maker.ok(
        maker.send("PATCH", "singles/priced_page", {
          ...body,
          _overwrite: true,
        })
      );
      return "singles/priced_page";
    }

    /** Each version's number and snapshot as stored, oldest first. */
    async function storedVersions(path: string): Promise<Doc[]> {
      const maker = await documentRequests(t, MAKER);
      const { json } = await maker.send("GET", `${path}/versions?limit=50`);
      const numbers = ((json.items ?? json.data) as Doc[])
        .map(v => Number(v.versionNo))
        .filter(n => Number.isFinite(n))
        .sort((a, b) => a - b);
      return Promise.all(
        numbers.map(async n => ({
          n,
          ...(await maker.ok(maker.send("GET", `${path}/versions/${n}`))),
        }))
      );
    }

    /** What each reader is shown of `pricing` in every version, by number. */
    async function shown(kind: Kind, path: string) {
      const out: Record<string, (Doc | undefined)[]> = {};
      for (const [who, reader] of [
        ["person", await documentRequests(t, WRITER)],
        ["read-only key", await documentRequests(t, WRITER, "read-only")],
      ] as const) {
        const versions = await storedVersions(path);
        out[who] = await Promise.all(
          versions.map(async ({ n }) => {
            const version = await reader.ok(
              reader.send("GET", `${path}/versions/${String(n)}`)
            );
            return pricingOf(kind, version.snapshot as Doc);
          })
        );
      }
      return out;
    }

    it.each(["entry", "single"] as const)(
      "records each instance under the group its field declares: %s",
      async kind => {
        const path = await made(kind);
        const writer = await documentRequests(t, WRITER);
        await writer.ok(
          writer.send("PATCH", path, {
            title: "two",
            ...placed(kind, { ...claiming("hero"), label: "b" }),
            _overwrite: true,
          })
        );
        const versions = await storedVersions(path);
        const latest = versions[versions.length - 1];
        expect(
          readFieldGroupType(pricingOf(kind, latest.snapshot as Doc))
        ).toBe("price");
      },
      120_000
    );

    it.each(["entry", "single"] as const)(
      "reads a version by the group its field declares: %s",
      async kind => {
        const path = await made(kind);
        const writer = await documentRequests(t, WRITER);
        await writer.ok(
          writer.send("PATCH", path, {
            title: "two",
            ...placed(kind, { ...claiming("hero"), label: "b" }),
            _overwrite: true,
          })
        );
        // The maker still has every version hold the note, so its absence below is a reading.
        for (const { snapshot } of await storedVersions(path)) {
          expect(pricingOf(kind, snapshot as Doc)?.note).toBe(NOTE);
        }
        for (const [who, pricings] of Object.entries(await shown(kind, path))) {
          for (const pricing of pricings) {
            expect(pricing?.note, who).toBeUndefined();
            expect(pricing?.label, who).toBeDefined();
          }
        }
        const maker = await documentRequests(t, MAKER);
        await maker.ok(
          maker.send("PATCH", path, { title: "three", _overwrite: true })
        );
        for (const [who, pricings] of Object.entries(await shown(kind, path))) {
          expect(pricings.length, who).toBeGreaterThanOrEqual(3);
          for (const pricing of pricings) {
            expect(pricing?.note, who).toBeUndefined();
          }
        }
        // The document itself, read as the writer: the same.
        const live = await writer.ok(writer.send("GET", path));
        expect(pricingOf(kind, live)?.note).toBeUndefined();
      },
      120_000
    );

    /** Version `n` of `path` as stored, recorded under `slug` and with `more` laid on its pricing. */
    async function recordedUnder(
      path: string,
      n: number,
      slug: string,
      more: Doc = {}
    ) {
      const rows = (await t.adapter.select(
        "nextly_versions" as never,
        {} as never
      )) as Doc[];
      const row = rows.find(
        r =>
          String(r.entryId ?? r.entry_id) === path.split("/").pop() &&
          Number(r.versionNo ?? r.version_no) === n
      );
      expect(row).toBeDefined();
      const asText = typeof row?.snapshot === "string";
      const snapshot = (
        asText ? JSON.parse(row.snapshot as string) : row?.snapshot
      ) as Doc;
      // The group a version holds may be recorded as its column's JSON text.
      const detailsAsText = typeof snapshot.details === "string";
      const details = (
        detailsAsText
          ? JSON.parse(snapshot.details as string)
          : snapshot.details
      ) as Doc;
      Object.assign(one(details.pricing) as Doc, claiming(slug), more);
      snapshot.details = detailsAsText ? JSON.stringify(details) : details;
      await t.adapter.update(
        "nextly_versions" as never,
        { snapshot: asText ? JSON.stringify(snapshot) : snapshot } as never,
        { and: [{ column: "id", op: "=", value: row?.id }] } as never
      );
    }

    it("restores by the group its field declares", async () => {
      const path = await made("entry", "priced_drafts");
      const [first] = await storedVersions(path);
      await recordedUnder(path, Number(first.n), "hero");
      const maker = await documentRequests(t, MAKER);
      await maker.ok(
        maker.send("PATCH", path, {
          title: "changed",
          ...placed("entry", { label: "a", note: "changed-since" }),
          status: "published",
          _overwrite: true,
        })
      );
      const writer = await documentRequests(t, WRITER);
      const restored = await writer.send(
        "POST",
        `${path}/versions/${String(first.n)}/restore`,
        { _overwrite: true }
      );
      expect(restored.status, JSON.stringify(restored.json)).toBeLessThan(300);
      // The note the writer may not read is not put back by their restore; the title is.
      const held = await maker.ok(maker.send("GET", `${path}?draft=true`));
      expect(pricingOf("entry", held)?.note).toBe("changed-since");
      expect(held.title).toBe("one");
    }, 120_000);

    it("reads a version after its field declares a different group", async () => {
      const path = await made("entry", "priced_drafts");
      const [first] = await storedVersions(path);
      // As a version from before the field was pointed at `price`: recorded under `former`.
      await recordedUnder(path, Number(first.n), "former", { caption: "c" });
      const writer = await documentRequests(t, WRITER);
      const version = await writer.ok(
        writer.send("GET", `${path}/versions/${String(first.n)}`)
      );
      const read = pricingOf("entry", version.snapshot as Doc);
      // The former group's own field is shown; the declared group's rule still keeps the note.
      expect(read?.caption).toBe("c");
      expect(read?.label).toBe("a");
      expect(read?.note).toBeUndefined();
    }, 120_000);
  });
});
