/**
 * A one-instance field group nobody filled in, saved with the rest of the document.
 *
 * A field group added to a collection that already holds entries reaches each of them empty, and
 * the editor sends it as its form seeds it: every field blank, or at its declared default. A
 * required field inside it then refused every save of every existing entry until someone filled
 * the group in, though nobody had asked for the group. An instance holding nothing but blanks and
 * defaults counts as absent, as an optional group with nothing in it is: its fields' required
 * rules apply once it holds a value, or when the field placing the group is itself required.
 *
 * Both storage settings, an entry and a Single, and both saves: saved published, and held then
 * published.
 */
// Set before the harness boots: signing API keys reads it once.
process.env.NEXTLY_SECRET =
  process.env.NEXTLY_SECRET ??
  "test-secret-must-be-at-least-32-characters-long!!";

import { afterAll, beforeAll, beforeEach, expect, it } from "vitest";

import { superAdminUser } from "../../../__tests__/fixtures/permission-holders";
import {
  checkbox,
  defineCollection,
  defineFieldGroup,
  defineSingle,
  fieldGroup,
  text,
} from "../../../config";
import { describeEachDialectAndStorage } from "../../../plugins/__tests__/helpers/dialect-matrix";
import {
  createTestNextly,
  type TestNextly,
} from "../../../plugins/test-nextly";
import { perLanguageStorageEnabled } from "../../i18n/per-language-storage";

import { documentRequests, one, type Doc } from "./helpers/document-requests";

const MAKER = "untouched-group-maker";

/** The group as the editor's form seeds it before anyone types in it; held to the form's own below. */
const UNTOUCHED = {
  kind: "",
  note: "",
  tone: "plain",
  shown: false,
  featured: true,
};

type FormSeed = (fields: unknown[], stored?: Doc) => Doc;

/**
 * The admin form's own seeding, as its edit screen runs it on the schema and document it reads.
 * Loaded from the admin's source by path: this package does not depend on the admin, and the
 * check is that both sides agree on the one shape.
 */
async function formSeed(): Promise<FormSeed> {
  const source = new URL(
    "../../../../../admin/src/lib/form/default-values.ts",
    import.meta.url
  );
  const loaded: unknown = await import(source.href);
  const seed =
    typeof loaded === "object" && loaded !== null
      ? (loaded as { getDefaultValues?: unknown }).getDefaultValues
      : undefined;
  if (typeof seed !== "function") {
    throw new Error("the admin form no longer seeds by getDefaultValues");
  }
  return seed as FormSeed;
}

describeEachDialectAndStorage(
  "an untouched one-instance field group asks for nothing",
  (dialect, { perLanguageStorage }) => {
    let t: TestNextly;
    let by: Awaited<ReturnType<typeof documentRequests>>;
    let made = 0;

    beforeAll(async () => {
      const shape = {
        localized: true,
        status: true,
        versions: { drafts: true },
        fields: [
          text({ name: "title" }),
          fieldGroup({ name: "hero", component: "blurb" }),
        ],
      };
      t = await createTestNextly({
        dialect,
        perLanguageStorage,
        fieldGroups: [
          defineFieldGroup({
            slug: "blurb",
            localized: true,
            fields: [
              text({ name: "kind", required: true }),
              text({ name: "note" }),
              text({ name: "tone", defaultValue: "plain" }),
              checkbox({ name: "shown" }),
              checkbox({ name: "featured", defaultValue: true }),
            ],
          }),
        ],
        collections: [
          defineCollection({ slug: "untouched_pages", ...shape }),
          // The same group placed by a required field: nobody may leave it out.
          defineCollection({
            slug: "untouched_required",
            ...shape,
            fields: [
              text({ name: "title" }),
              fieldGroup({ name: "hero", component: "blurb", required: true }),
            ],
          }),
        ],
        // A Single of its own for each case, so no case starts from another's held change.
        singles: [1, 2, 3, 4].map(n =>
          defineSingle({ slug: `untouched_home_${n}`, ...shape })
        ),
        localization: { locales: ["en", "de"], defaultLocale: "en" },
      });
      await superAdminUser(t, MAKER);
    }, 120_000);

    beforeEach(async () => {
      by = await documentRequests(t, MAKER);
    });

    afterAll(async () => {
      await t?.destroy();
    });

    // Each leg runs the layout it names, which the integration setup puts in force for the boot.
    it("runs the storage layout its title names", () => {
      expect(perLanguageStorageEnabled()).toBe(perLanguageStorage);
    });

    /** A published document saved before anyone gave its group a value. */
    async function existing(
      kind: "entry" | "Single",
      n: number,
      collection = "untouched_pages"
    ) {
      const content = { title: "before", status: "published" };
      if (kind === "Single") {
        const path = `singles/untouched_home_${n}`;
        await by.ok(by.save(path, "en", content));
        return path;
      }
      const created = await by.ok(
        by.send(
          "POST",
          `collections/${collection}/entries?locale=en&fallback-locale=none`,
          { ...content, slug: `before-${++made}` }
        )
      );
      return `collections/${collection}/entries/${String(created.id)}`;
    }

    for (const [kind, n] of [
      ["entry", 1],
      ["Single", 1],
    ] as const) {
      it(`${kind}: saved published with the group untouched`, async () => {
        const path = await existing(kind, n);
        const answer = await by.save(path, "en", {
          title: "after",
          hero: UNTOUCHED,
          status: "published",
        });
        expect(answer.status, JSON.stringify(answer.json)).toBe(200);
        const live = await by.read(path, "en");
        expect(live.title).toBe("after");
        // Nothing is written for it: the field still holds no instance.
        expect(one(live.hero)).toBeUndefined();
      });
    }

    for (const [kind, n] of [
      ["entry", 2],
      ["Single", 2],
    ] as const) {
      it(`${kind}: held with the group untouched, then published`, async () => {
        const path = await existing(kind, n);
        await by.ok(by.save(path, "en", { title: "after", hero: UNTOUCHED }));
        const answer = await by.publish(path, {
          locales: ["en"],
          shared: true,
        });
        expect(answer.status, JSON.stringify(answer.json)).toBe(200);
        const live = await by.read(path, "en");
        expect(live.title).toBe("after");
        const hero = one(live.hero);
        if (!perLanguageStorage) {
          // Kept whole, the held instance is new and nobody filled it in: nothing is written.
          expect(hero).toBeUndefined();
          return;
        }
        // Kept by part, the held instance carries an id of its own, as a part of a held change
        // does, so it is written, and as the change holds it: nothing in it filled in.
        expect({
          kind: hero?.kind ?? "",
          note: hero?.note ?? "",
          tone: hero?.tone,
          shown: hero?.shown,
          featured: hero?.featured,
        }).toEqual(UNTOUCHED);
      });
    }

    // Once the group holds a value, its required field applies: the rule is not dropped.
    for (const [kind, n] of [
      ["entry", 3],
      ["Single", 3],
    ] as const) {
      it(`${kind}: a group holding a value still needs its required field`, async () => {
        const path = await existing(kind, n);
        const answer = await by.save(path, "en", {
          title: "after",
          hero: { ...UNTOUCHED, note: "something" },
          status: "published",
        });
        expect(answer.status, JSON.stringify(answer.json)).toBe(400);
        expect(JSON.stringify(answer.json)).toContain("kind");
        expect(one((await by.read(path, "en")).hero)?.note ?? null).toBe(null);
      });
    }

    // The form and the server agree: what the edit screen seeds for the group is what counts as
    // absent, read from the schema and the document the screen reads.
    for (const [kind, n] of [
      ["entry", 4],
      ["Single", 4],
    ] as const) {
      it(`${kind}: the group as the admin form seeds it saves`, async () => {
        const path = await existing(kind, n);
        const schema = await by.read(
          kind === "Single"
            ? `singles/untouched_home_${n}/schema`
            : "collections/schema/untouched_pages",
          "en"
        );
        const fields = (schema.fields ??
          (schema.schemaDefinition as Doc | undefined)?.fields) as unknown;
        expect(Array.isArray(fields)).toBe(true);
        const seeded = (await formSeed())(
          fields as unknown[],
          await by.read(path, "en", "&draft=1")
        );
        expect(seeded.hero).toEqual(UNTOUCHED);
        const answer = await by.save(path, "en", {
          title: "after",
          hero: seeded.hero as Doc,
          status: "published",
        });
        expect(answer.status, JSON.stringify(answer.json)).toBe(200);
        const live = await by.read(path, "en");
        expect(live.title).toBe("after");
        // Nothing is written for it: the field still holds no instance.
        expect(one(live.hero)).toBeUndefined();
      });
    }

    // Each field is held to its own default: a box declared ticked that someone unticked is a value.
    it("entry: a group whose ticked-by-default box was unticked needs its required field", async () => {
      const path = await existing("entry", 0);
      const answer = await by.save(path, "en", {
        title: "after",
        hero: { ...UNTOUCHED, featured: false },
        status: "published",
      });
      expect(answer.status, JSON.stringify(answer.json)).toBe(400);
      expect(JSON.stringify(answer.json)).toContain("kind");
    });

    it("entry: a group its field requires still needs its required field when untouched", async () => {
      const answer = await by.send(
        "POST",
        "collections/untouched_required/entries?locale=en&fallback-locale=none",
        {
          title: "required",
          slug: `required-${++made}`,
          hero: UNTOUCHED,
          status: "published",
        }
      );
      expect(answer.status, JSON.stringify(answer.json)).toBe(400);
      expect(JSON.stringify(answer.json)).toContain("kind");
    });
  }
);
