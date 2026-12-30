/**
 * A version's field groups are read by the group their field declares.
 *
 * A field that declares one field group holds instances of that group, at every depth: inside a
 * group with no name too, whose containers are columns of the row. Reading a version applies that
 * group's field rules, whatever group an instance in it names, as reading the document does, for a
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
import { buildClaims } from "../../../auth/jwt/claims";
import { signAccessToken } from "../../../auth/jwt/sign";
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
import { createDynamicHandlers } from "../../../routeHandler";
import { ServiceContainer } from "../../../services/index";
import { fieldGroupTypeKeys } from "../storage/field-group-type-key";

import { documentRequests, one, type Doc } from "./helpers/document-requests";

const WRITER = "declared-group-writer";
const MAKER = "declared-group-maker";
const notTheWriter = ({ user }: { user?: { id?: string } | null }) =>
  user?.id !== WRITER;
/** Shown unless its instance is private: a rule that reads a sibling. */
const unlessPrivate = ({ data }: { data?: Record<string, unknown> }) =>
  data?.visibility !== "private";
/** Shown where its instance's secret says so: a rule that reads a sibling withheld from the writer. */
const whereAllowed = ({ data }: { data?: Record<string, unknown> }) =>
  data?.secret === "allowed";
/** An instance claiming `slug` under every spelling of the type key. */
const claiming = (slug: string): Doc =>
  Object.fromEntries(fieldGroupTypeKeys.map(key => [key, slug]));
const NOTE = "kept-from-the-writer";
/** A container as a version holds it: opened, or as its JSON text. */
const opened = (value: unknown): unknown =>
  typeof value === "string" ? JSON.parse(value) : value;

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
  const holder = kind === "entry" ? doc : (opened(doc.outer) as Doc | null);
  return one((opened(holder?.details) as Doc | null)?.pricing);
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
              fieldGroup({ name: "screened", component: "screen" }),
              fieldGroup({ name: "screenCover", component: "screen_cover" }),
              fieldGroup({ name: "listed", component: "listing" }),
              fieldGroup({ name: "listingCover", component: "listing_cover" }),
              fieldGroup({ name: "gated", component: "gate" }),
              fieldGroup({
                name: "blocks",
                components: ["hero"],
                repeatable: true,
              }),
              group({
                name: "layout",
                fields: [
                  fieldGroup({
                    name: "blocks",
                    components: ["gate", "hero"],
                    repeatable: true,
                  }),
                  fieldGroup({ name: "choice", components: ["gate", "hero"] }),
                  // Offering two groups, one's rule reading what the other's withholds: in turn.
                  fieldGroup({
                    name: "covers",
                    components: ["listing", "listing_cover"],
                    repeatable: true,
                  }),
                  fieldGroup({
                    name: "covered",
                    components: ["listing_cover", "listing"],
                    repeatable: true,
                  }),
                ],
              }),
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
          // Two pairs of groups, each with a rule that reads a sibling the other's rules withhold.
          defineFieldGroup({
            slug: "screen",
            fields: [
              text({ name: "visibility" }),
              text({ name: "note", access: { read: unlessPrivate } }),
            ],
          }),
          defineFieldGroup({
            slug: "screen_cover",
            fields: [
              text({ name: "visibility", access: { read: notTheWriter } }),
              text({ name: "note" }),
            ],
          }),
          defineFieldGroup({
            slug: "listing",
            fields: [
              text({ name: "visibility", access: { read: notTheWriter } }),
              text({ name: "note" }),
            ],
          }),
          defineFieldGroup({
            slug: "listing_cover",
            fields: [
              text({ name: "visibility" }),
              text({ name: "note", access: { read: unlessPrivate } }),
            ],
          }),
          defineFieldGroup({
            slug: "gate",
            fields: [
              text({ name: "secret", access: { read: notTheWriter } }),
              text({ name: "label", access: { read: whereAllowed } }),
            ],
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

    /** Requests by `person` signed in, with a session as the admin sends it, not a key. */
    async function sessionRequests(person: string) {
      const role = await new ServiceContainer(
        t.adapter
      ).roles.ensureSuperAdminRole();
      const token = await signAccessToken(
        buildClaims({
          userId: person,
          email: `${person}@declared-group.test`,
          name: person,
          image: null,
          roleIds: [String(role.id)],
          sessionEpoch: 0,
        }),
        process.env.NEXTLY_SECRET ?? ""
      );
      const handlers = createDynamicHandlers();
      const send = async (method: "GET", path: string) => {
        const response = await handlers[method](
          new Request(`http://localhost/api/${path}`, {
            method,
            headers: {
              origin: "http://localhost",
              cookie: `nextly_session=${token}`,
            },
          }),
          {
            params: Promise.resolve({ params: path.split("?")[0].split("/") }),
          }
        );
        const json = (await response.json()) as Doc;
        return {
          status: response.status,
          json,
          doc: (json.item ?? json.data ?? json) as Doc,
        };
      };
      const ok = async (answer: ReturnType<typeof send>): Promise<Doc> => {
        const { status, json } = await answer;
        expect(status, JSON.stringify(json)).toBeLessThan(300);
        return (json.item ?? json.data ?? json) as Doc;
      };
      return { send, ok };
    }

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
        ["person", await sessionRequests(WRITER)],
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

    /** The writer's save of `path`, its pricing claiming `hero`; answers the writer's requests. */
    async function savedClaimingHero(kind: Kind, path: string) {
      const writer = await documentRequests(t, WRITER);
      await writer.ok(
        writer.send("PATCH", path, {
          title: "two",
          ...placed(kind, { ...claiming("hero"), label: "b" }),
          _overwrite: true,
        })
      );
      return writer;
    }

    /** The maker has every version hold the note, so its absence for a reader is a reading. */
    async function expectNoteStored(kind: Kind, path: string) {
      for (const { snapshot } of await storedVersions(path)) {
        expect(pricingOf(kind, snapshot as Doc)?.note).toBe(NOTE);
      }
    }

    /** Each reader is shown at least `count` versions, none with the note, each with `kept`. */
    async function expectNoteWithheld(
      kind: Kind,
      path: string,
      count: number,
      kept: readonly string[] = []
    ) {
      for (const [who, pricings] of Object.entries(await shown(kind, path))) {
        expect(pricings.length, who).toBeGreaterThanOrEqual(count);
        for (const pricing of pricings) {
          expect(pricing?.note, who).toBeUndefined();
          for (const name of kept) expect(pricing?.[name], who).toBeDefined();
        }
      }
    }

    it.each(["entry", "single"] as const)(
      "reads a version by the group its field declares: %s",
      async kind => {
        const path = await made(kind);
        const writer = await savedClaimingHero(kind, path);
        await expectNoteStored(kind, path);
        await expectNoteWithheld(kind, path, 2, ["label"]);
        const maker = await documentRequests(t, MAKER);
        await maker.ok(
          maker.send("PATCH", path, { title: "three", _overwrite: true })
        );
        await expectNoteWithheld(kind, path, 3);
        // The document itself, read as the writer: the same.
        const live = await writer.ok(writer.send("GET", path));
        expect(pricingOf(kind, live)?.note).toBeUndefined();
      },
      120_000
    );

    /** Version `n` of `path` as stored, changed by `edit` and written back. */
    async function editedVersion(
      path: string,
      n: number,
      edit: (snapshot: Doc) => void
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
      edit(snapshot);
      await t.adapter.update(
        "nextly_versions" as never,
        { snapshot: asText ? JSON.stringify(snapshot) : snapshot } as never,
        { and: [{ column: "id", op: "=", value: row?.id }] } as never
      );
    }

    /** The first version of a new entry holding `values`, changed by `edit`: its address. */
    async function editedFirstVersion(
      values: Doc,
      edit: (snapshot: Doc) => void
    ): Promise<string> {
      const maker = await documentRequests(t, MAKER);
      const created = await maker.ok(
        maker.send("POST", "collections/priced_drafts/entries", {
          title: "one",
          ...values,
          status: "published",
        })
      );
      const path = `collections/priced_drafts/entries/${String(created.id)}`;
      const [first] = await storedVersions(path);
      await editedVersion(path, Number(first.n), edit);
      return `${path}/versions/${String(first.n)}`;
    }

    /** The writer's two ways to read: signed in, and with a read-only key. */
    const writerReads = async () =>
      Promise.all([
        sessionRequests(WRITER),
        documentRequests(t, WRITER, "read-only"),
      ]);

    /** Version `n` of `path`, its pricing recorded under `slug` and with `more` laid on it. */
    const recordedUnder = (
      path: string,
      n: number,
      slug: string,
      more: Doc = {}
    ) =>
      editedVersion(path, n, snapshot => {
        // The group a version holds may be recorded as its column's JSON text.
        const detailsAsText = typeof snapshot.details === "string";
        const details = (
          detailsAsText
            ? JSON.parse(snapshot.details as string)
            : snapshot.details
        ) as Doc;
        Object.assign(one(details.pricing) as Doc, claiming(slug), more);
        snapshot.details = detailsAsText ? JSON.stringify(details) : details;
      });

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

    it("compares two versions by the group their field declares", async () => {
      const path = await made("entry", "priced_drafts");
      const maker = await documentRequests(t, MAKER);
      await maker.ok(
        maker.send("PATCH", path, {
          title: "two",
          ...placed("entry", { label: "b", note: "changed-since" }),
          status: "published",
          _overwrite: true,
        })
      );
      const versions = await storedVersions(path);
      const [first, last] = [versions[0], versions[versions.length - 1]];
      for (const { n } of [first, last]) {
        await recordedUnder(path, Number(n), "hero");
      }
      const compared = `${path}/versions/diff?from=${String(first.n)}&to=${String(last.n)}`;
      const whole = JSON.stringify(await maker.ok(maker.send("GET", compared)));
      expect(whole).toContain(NOTE);
      expect(whole).toContain("changed-since");
      for (const writer of await writerReads()) {
        const told = JSON.stringify(
          await writer.ok(writer.send("GET", compared))
        );
        expect(told).not.toContain(NOTE);
        expect(told).not.toContain("changed-since");
        // The label's change is still told, and the note named as held back.
        expect(told).toContain('"label"');
        expect(told).toContain('"kind":"hidden"');
      }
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
      // Named, though the group the version was recorded under declares no such field.
      expect(version.withheld).toContain("details.pricing.note");
    }, 120_000);

    it.each([
      ["screened", "screen_cover"],
      ["listed", "listing_cover"],
    ] as const)(
      "a version's field rules see the whole instance: %s",
      async (field, recorded) => {
        const maker = await documentRequests(t, MAKER);
        const created = await maker.ok(
          maker.send("POST", "collections/priced_drafts/entries", {
            title: "one",
            [field]: { visibility: "private", note: NOTE },
            status: "published",
          })
        );
        const path = `collections/priced_drafts/entries/${String(created.id)}`;
        const [first] = await storedVersions(path);
        await editedVersion(path, Number(first.n), snapshot => {
          Object.assign(one(snapshot[field]) as Doc, claiming(recorded));
        });
        const writer = await documentRequests(t, WRITER);
        const version = await writer.ok(
          writer.send("GET", `${path}/versions/${String(first.n)}`)
        );
        const read = one((version.snapshot as Doc)[field]);
        // Each group's rule on the note reads the instance as stored, its private visibility included.
        expect(read?.note).toBeUndefined();
        expect(read?.visibility).toBeUndefined();
      },
      120_000
    );

    it("a version's field rules see the whole instance: one group", async () => {
      const maker = await documentRequests(t, MAKER);
      const created = await maker.ok(
        maker.send("POST", "collections/priced_drafts/entries", {
          title: "one",
          gated: { secret: "allowed", label: "shown" },
          status: "published",
        })
      );
      const path = `collections/priced_drafts/entries/${String(created.id)}`;
      const [first] = await storedVersions(path);
      const writer = await sessionRequests(WRITER);
      const version = await writer.ok(
        writer.send("GET", `${path}/versions/${String(first.n)}`)
      );
      const read = one((version.snapshot as Doc).gated);
      // The label's rule reads the secret as stored, though the secret itself is withheld.
      expect(read?.secret).toBeUndefined();
      expect(read?.label).toBe("shown");
    }, 120_000);

    it("reads a version's block of a type its field no longer offers", async () => {
      const maker = await documentRequests(t, MAKER);
      const created = await maker.ok(
        maker.send("POST", "collections/priced_drafts/entries", {
          title: "one",
          blocks: [{ ...claiming("hero"), label: "x" }],
          status: "published",
        })
      );
      const path = `collections/priced_drafts/entries/${String(created.id)}`;
      const [first] = await storedVersions(path);
      // As blocks captured when the field offered `former` and `screen_cover` too.
      await editedVersion(path, Number(first.n), snapshot => {
        const [block] = snapshot.blocks as Doc[];
        for (const key of fieldGroupTypeKeys) delete block[key];
        Object.assign(block, claiming("former"), { caption: "c" });
        (snapshot.blocks as Doc[]).push({
          ...claiming("screen_cover"),
          visibility: "private",
          note: "n",
        });
      });
      const writer = await sessionRequests(WRITER);
      const version = await writer.ok(
        writer.send("GET", `${path}/versions/${String(first.n)}`)
      );
      const [block, covered] = (version.snapshot as Doc).blocks as Doc[];
      expect(block?.caption).toBe("c");
      expect(block?.label).toBe("x");
      // Judged by its own type's rules.
      expect(covered?.note).toBe("n");
      expect(covered?.visibility).toBeUndefined();
    }, 120_000);

    it("judges a version's block that names no type by every group its field offers", async () => {
      const path = await editedFirstVersion(
        { layout: { blocks: [{ ...claiming("hero"), label: "x" }] } },
        snapshot => {
          const layout = opened(snapshot.layout) as { blocks: Doc[] };
          layout.blocks.push({
            id: "row-1",
            secret: "allowed",
            label: "untyped",
            unheard: "U",
          });
          snapshot.layout = layout;
        }
      );
      for (const reader of await writerReads()) {
        const version = await reader.ok(reader.send("GET", path));
        const { blocks } = (version.snapshot as Doc).layout as {
          blocks: Doc[];
        };
        expect(blocks[0]?.label).toBe("x");
        // A name no offered group declares is withheld too; the instance's own id stays.
        expect(blocks[1]).toEqual({ id: "row-1", label: "untyped" });
        expect(version.withheld).toEqual(
          expect.arrayContaining([
            "layout.blocks.1.secret",
            "layout.blocks.1.unheard",
          ])
        );
      }
    }, 120_000);

    it("judges a version's one instance that names no type by every group its field offers", async () => {
      const path = await editedFirstVersion(
        { layout: { choice: { ...claiming("hero"), label: "x" } } },
        snapshot => {
          snapshot.layout = {
            ...(opened(snapshot.layout) as Doc),
            choice: { secret: "allowed", label: "untyped", unheard: "U" },
          };
        }
      );
      for (const reader of await writerReads()) {
        const version = await reader.ok(reader.send("GET", path));
        const { choice } = (version.snapshot as Doc).layout as Doc;
        expect(one(choice)).toEqual({ label: "untyped" });
        expect(version.withheld).toEqual(
          expect.arrayContaining([
            "layout.choice.secret",
            "layout.choice.unheard",
          ])
        );
      }
    }, 120_000);

    it("judges an instance that names no type by the one group its field declares", async () => {
      const path = await editedFirstVersion(
        { banner: { ...claiming("hero"), label: "x" } },
        snapshot => {
          // Text recorded without the group it is of, `secret` being another group's field.
          snapshot.banner = { label: "untyped", secret: "S" };
        }
      );
      for (const reader of await writerReads()) {
        const version = await reader.ok(reader.send("GET", path));
        // A name the declared group does not hold is withheld: its rules can't speak for it.
        expect(one((version.snapshot as Doc).banner)).toEqual({
          label: "untyped",
        });
        expect(version.withheld).toContain("banner.secret");
      }
    }, 120_000);

    it.each(["covers", "covered"])(
      "each offered group's rules see the whole block: %s",
      async field => {
        const path = await editedFirstVersion(
          { layout: { [field]: [{ ...claiming("listing"), note: "x" }] } },
          snapshot => {
            snapshot.layout = {
              ...(opened(snapshot.layout) as Doc),
              [field]: [
                { visibility: "private", note: NOTE },
                { visibility: "public", note: "shown" },
              ],
            };
          }
        );
        for (const reader of await writerReads()) {
          const version = await reader.ok(reader.send("GET", path));
          const layout = (version.snapshot as Doc).layout as Doc;
          expect(layout[field]).toEqual([{}, { note: "shown" }]);
        }
      },
      120_000
    );

    it("judges a container a version holds as text like any other", async () => {
      const path = await editedFirstVersion(
        {
          ...placed("entry", { label: "a", note: NOTE }),
          layout: { blocks: [{ ...claiming("gate"), label: "x" }] },
        },
        snapshot => {
          const details = opened(snapshot.details) as Doc;
          // Text inside text: the field group's value as text, in its group's text.
          snapshot.details = JSON.stringify({
            pricing: JSON.stringify(one(opened(details.pricing))),
          });
          snapshot.layout = JSON.stringify({
            blocks: JSON.stringify([
              { ...claiming("gate"), secret: "allowed", label: "listed" },
            ]),
          });
        }
      );
      const parts = (version: Doc) => {
        const snapshot = version.snapshot as Doc;
        const details = opened(snapshot.details) as Doc;
        const layout = opened(snapshot.layout) as Doc;
        return {
          pricing: one(opened(details.pricing)),
          block: (opened(layout.blocks) as Doc[])[0],
        };
      };
      // The version holds both, so their absence for the writer is a reading.
      const maker = await documentRequests(t, MAKER);
      const whole = parts(await maker.ok(maker.send("GET", path)));
      expect(whole.pricing?.note).toBe(NOTE);
      expect(whole.block?.secret).toBe("allowed");
      for (const reader of await writerReads()) {
        const version = await reader.ok(reader.send("GET", path));
        const read = parts(version);
        expect(read.pricing?.note).toBeUndefined();
        expect(read.pricing?.label).toBe("a");
        expect(read.block?.secret).toBeUndefined();
        expect(read.block?.label).toBe("listed");
        expect(version.withheld).toEqual(
          expect.arrayContaining([
            "details.pricing.note",
            "layout.blocks.0.secret",
          ])
        );
      }
    }, 120_000);
  });
});
