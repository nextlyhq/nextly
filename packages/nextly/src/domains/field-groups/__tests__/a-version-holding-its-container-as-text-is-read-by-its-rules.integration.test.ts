/**
 * A container inside a group with no name is a column of the row, and a version may hold it as its
 * JSON text, naming a field group other than the one its field declares. Every road that reads a
 * version judges that instance by the group its field declares: the version, the comparison of
 * two, the list, a restore, a plugin's read and an export show the writer no field the declared
 * group's rules withhold.
 *
 * The collection is a site's own plain object, which may hold a group with no name.
 */
// Set before the harness boots: signing API keys reads it once.
process.env.NEXTLY_SECRET =
  process.env.NEXTLY_SECRET ??
  "test-secret-must-be-at-least-32-characters-long!!";

import { afterAll, beforeAll, expect, it } from "vitest";

import { superAdminUser } from "../../../__tests__/fixtures/permission-holders";
import { perLanguageStorageSuite } from "../../../__tests__/storage-layout";
import { defineFieldGroup, fieldGroup, group, text } from "../../../config";
import { definePlugin } from "../../../plugins";
import { describeEachDialect } from "../../../plugins/__tests__/helpers/dialect-matrix";
import {
  createTestNextly,
  type TestNextly,
} from "../../../plugins/test-nextly";
import { snapshotRedaction } from "../../data/archive/site/documents";
import type { VersionRef } from "../../versions/versions-repository";
import { fieldGroupTypeKeys } from "../storage/field-group-type-key";

import { documentRequests, one, type Doc } from "./helpers/document-requests";

perLanguageStorageSuite();

const PAGES = "text_container_pages";
const WRITER = "text-container-writer";
const MAKER = "text-container-maker";
const NOTE = "kept-from-the-writer";
const LATER = "written-later";
const notTheWriter = ({ user }: { user?: { id?: string } | null }) =>
  user?.id !== WRITER;

/** A container as a version holds it: opened, or as its JSON text. */
const opened = (value: unknown): unknown =>
  typeof value === "string" ? JSON.parse(value) : value;
const pricingOf = (snapshot: unknown): Doc | undefined =>
  one((opened((opened(snapshot) as Doc).details) as Doc | null)?.pricing);

/** Written as a plain object, as a site's own may be, to hold a group with no name. */
const COLLECTION = {
  slug: PAGES,
  status: true,
  versions: { drafts: true },
  fields: [
    text({ name: "title" }),
    // A version is read only where every group it names is one a field of the collection reaches.
    fieldGroup({ name: "banner", component: "text_container_hero" }),
    {
      type: "group",
      fields: [
        group({
          name: "details",
          fields: [
            fieldGroup({ name: "pricing", component: "text_container_price" }),
          ],
        }),
      ],
    },
  ],
};

interface PluginVersionReads {
  get(
    ref: VersionRef,
    versionNo: number,
    opts: { user: { id: string } }
  ): Promise<{ snapshot: unknown }>;
}

describeEachDialect("a version holding its container as text", dialect => {
  let t: TestNextly;
  let pluginVersions: PluginVersionReads;
  let id: string;
  let path: string;
  /** The version the writer's own save recorded, and the maker's one after it. */
  let written: number;
  let later: number;

  const newest = async () => {
    const maker = await documentRequests(t, MAKER);
    const { json } = await maker.send("GET", `${path}/versions?limit=50`);
    return Math.max(
      ...((json.items ?? json.data) as Doc[]).map(v => Number(v.versionNo))
    );
  };

  beforeAll(async () => {
    t = await createTestNextly({
      dialect,
      collections: [COLLECTION as never],
      fieldGroups: [
        defineFieldGroup({
          slug: "text_container_price",
          fields: [
            text({ name: "label" }),
            text({ name: "note", access: { read: notTheWriter } }),
          ],
        }),
        // Declares the same names, and no rule.
        defineFieldGroup({
          slug: "text_container_hero",
          fields: [text({ name: "label" }), text({ name: "note" })],
        }),
      ],
      plugins: [
        definePlugin({
          name: "@acme/text-container-probe",
          version: "1.0.0",
          nextly: ">=0.0.1",
          init: ctx => {
            pluginVersions = ctx.services
              .versions as unknown as PluginVersionReads;
          },
        }),
      ],
    });
    for (const person of [WRITER, MAKER]) await superAdminUser(t, person);
    const maker = await documentRequests(t, MAKER);
    const created = await maker.ok(
      maker.send("POST", `collections/${PAGES}/entries`, {
        title: "one",
        details: { pricing: { label: "a", note: NOTE } },
        status: "published",
      })
    );
    id = String(created.id);
    path = `collections/${PAGES}/entries/${id}`;
    const writer = await documentRequests(t, WRITER);
    await writer.ok(
      writer.send("PATCH", path, {
        title: "two",
        details: {
          pricing: {
            ...Object.fromEntries(
              fieldGroupTypeKeys.map(key => [key, "text_container_hero"])
            ),
            label: "b",
          },
        },
        status: "published",
        _overwrite: true,
      })
    );
    written = await newest();
    await maker.ok(
      maker.send("PATCH", path, {
        title: "three",
        details: { pricing: { label: "c", note: LATER } },
        status: "published",
        _overwrite: true,
      })
    );
    later = await newest();
    expect(later).toBeGreaterThan(written);
  }, 120_000);

  afterAll(async () => {
    await t?.destroy();
  });

  const reference = (): VersionRef => ({
    scopeKind: "collection",
    scopeSlug: PAGES,
    entryId: id,
  });
  /** The writer's two ways to ask: with every permission, and with a read-only key. */
  const writers = () =>
    Promise.all([
      documentRequests(t, WRITER),
      documentRequests(t, WRITER, "read-only"),
    ]);
  const asked = async (
    by: Awaited<ReturnType<typeof documentRequests>>,
    more: string
  ) => {
    const { status, json } = await by.send("GET", `${path}/versions${more}`);
    expect(status, JSON.stringify(json)).toBe(200);
    return json;
  };
  /** The version as its row stores it. */
  async function stored(): Promise<Doc> {
    const rows = (await t.adapter.select(
      "nextly_versions" as never,
      {} as never
    )) as Doc[];
    const row = rows.find(
      r =>
        String(r.entryId ?? r.entry_id) === id &&
        Number(r.versionNo ?? r.version_no) === written
    );
    return opened(row?.snapshot) as Doc;
  }

  it("holds the container as text, the note in it, under the type it names", async () => {
    const snapshot = await stored();
    expect(typeof snapshot.details).toBe("string");
    expect(pricingOf(snapshot)).toMatchObject({
      label: "b",
      note: NOTE,
    });
    expect(JSON.stringify(snapshot)).toContain("text_container_hero");
  });

  it("the version, read as the writer and as the maker", async () => {
    const maker = await documentRequests(t, MAKER);
    expect(JSON.stringify(await asked(maker, `/${written}`))).toContain(NOTE);
    for (const writer of await writers()) {
      const json = await asked(writer, `/${written}`);
      const version = (json.item ?? json) as Doc;
      expect(JSON.stringify(version)).not.toContain(NOTE);
      expect(pricingOf(version.snapshot)?.label).toBe("b");
      expect(version.withheld).toContain("details.pricing.note");
    }
  }, 120_000);

  it("the list, and the comparison with the version after it", async () => {
    // The list holds no values, and a comparison shows none from inside a container held as text:
    // to no reader, the maker among them.
    const compared = `/diff?from=${written}&to=${later}`;
    const readers = [await documentRequests(t, MAKER), ...(await writers())];
    for (const reader of readers) {
      for (const more of ["?limit=50", compared]) {
        const told = JSON.stringify(await asked(reader, more));
        expect(told, more).not.toContain(NOTE);
        expect(told, more).not.toContain(LATER);
      }
    }
  }, 120_000);

  it("a plugin's read, and an export, for a person", async () => {
    const readBy = {
      plugin: async (person: string) =>
        (
          await pluginVersions.get(reference(), written, {
            user: { id: person },
          })
        ).snapshot,
      export: async (person: string) => {
        const version = {
          ...reference(),
          versionNo: written,
          locale: null,
          snapshot: await stored(),
        };
        const kept = await snapshotRedaction({
          overrideAccess: false,
          user: { id: person },
        })(version, "collection", PAGES);
        expect(kept).toBe(true);
        return version.snapshot;
      },
    };
    for (const [road, read] of Object.entries(readBy)) {
      expect(pricingOf(await read(MAKER))?.note, road).toBe(NOTE);
      const shown = pricingOf(await read(WRITER));
      expect(shown?.note, road).toBeUndefined();
      expect(shown?.label, road).toBe("b");
    }
  }, 120_000);

  it("a restore by the writer puts back no note they may not read", async () => {
    const writer = await documentRequests(t, WRITER);
    const restored = await writer.send(
      "POST",
      `${path}/versions/${written}/restore`,
      { _overwrite: true }
    );
    expect(restored.status, JSON.stringify(restored.json)).toBeLessThan(300);
    const maker = await documentRequests(t, MAKER);
    const held = await maker.ok(maker.send("GET", `${path}?draft=true`));
    expect(held.title).toBe("two");
    expect(pricingOf(held)?.note).toBe(LATER);
  }, 120_000);
});
