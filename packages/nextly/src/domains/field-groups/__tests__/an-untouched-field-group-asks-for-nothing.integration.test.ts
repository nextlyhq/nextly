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
 * A new instance nobody filled in is left out: the write leaves it absent, and a held change drops
 * it, so both storage settings publish nothing for it. An instance already stored, or one another
 * language has filled in, is judged as before.
 *
 * Both storage settings, an entry and a Single, and both saves: saved published, and held then
 * published.
 */
// Set before the harness boots: signing API keys reads it once.
process.env.NEXTLY_SECRET =
  process.env.NEXTLY_SECRET ??
  "test-secret-must-be-at-least-32-characters-long!!";

import { randomUUID } from "node:crypto";

import { afterAll, beforeAll, beforeEach, expect, it } from "vitest";

import { superAdminUser } from "../../../__tests__/fixtures/permission-holders";
import {
  checkbox,
  defineCollection,
  defineFieldGroup,
  defineSingle,
  fieldGroup,
  number,
  select,
  text,
} from "../../../config";
import { describeEachDialectAndStorage } from "../../../plugins/__tests__/helpers/dialect-matrix";
import {
  createTestNextly,
  type TestNextly,
} from "../../../plugins/test-nextly";
import { seededShapeOf } from "../../../shared/lib/entry-validation";
import { perLanguageStorageEnabled } from "../../i18n/per-language-storage";

import { writeFieldGroupType } from "../storage/field-group-type-key";

import { documentRequests, one, type Doc } from "./helpers/document-requests";

const MAKER = "untouched-group-maker";
/** A writer the group's required field is hidden from: its read rule refuses this one person. */
const HIDDEN = "untouched-group-hidden";
/** A writer whose saves a validator refuses: it reads who is writing, so only the write knows. */
const STRICT = "untouched-group-strict";

/** The group as the editor's form seeds it before anyone types in it; held to the form's own below. */
const UNTOUCHED = {
  kind: "",
  note: "",
  tone: "plain",
  shown: false,
  featured: true,
};

/** A number and a choice, both required, as the form seeds them: empty. */
const UNTOUCHED_TALLY = { amount: null, choice: null, caption: "" };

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
          // Required fields with no text to blank: a number and a choice, seeded empty.
          fieldGroup({ name: "stats", component: "tally" }),
          // A field offering several field groups, holding one instance.
          fieldGroup({
            name: "lead",
            components: ["blurb", "tally", "framed"],
          }),
          // Its required field filled by its own default: nothing refuses it untouched.
          fieldGroup({ name: "preset", component: "settled" }),
          // A field group holding another directly in its fields.
          fieldGroup({ name: "frame", component: "framed" }),
          // Lists of instances, of one field group and of several, each able to hold another.
          fieldGroup({ name: "frames", component: "framed", repeatable: true }),
          fieldGroup({
            name: "leads",
            components: ["framed", "blurb"],
            repeatable: true,
          }),
          // A list field with a default the form seeds as a list.
          fieldGroup({ name: "tagset", component: "tagged" }),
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
              text({
                name: "kind",
                required: true,
                access: {
                  read: ({ user }: { user?: { id?: string } | null }) =>
                    user?.id !== HIDDEN,
                },
              }),
              text({ name: "note" }),
              text({
                name: "tone",
                defaultValue: "plain",
                validate: (_value: unknown, { req }) =>
                  (req as { user?: { id?: string } }).user?.id !== STRICT ||
                  "tone is not this writer's to set",
              }),
              checkbox({ name: "shown" }),
              checkbox({ name: "featured", defaultValue: true }),
            ],
          }),
          defineFieldGroup({
            slug: "framed",
            localized: true,
            fields: [
              text({ name: "heading" }),
              fieldGroup({ name: "badge", component: "seal" }),
            ],
          }),
          defineFieldGroup({
            slug: "seal",
            localized: true,
            fields: [text({ name: "label", required: true })],
          }),
          defineFieldGroup({
            slug: "tagged",
            localized: true,
            fields: [
              text({ name: "label", required: true }),
              select({
                name: "tags",
                hasMany: true,
                defaultValue: "x",
                options: [
                  { label: "X", value: "x" },
                  { label: "Y", value: "y" },
                ],
              }),
            ],
          }),
          defineFieldGroup({
            slug: "settled",
            localized: true,
            fields: [
              text({ name: "label", required: true, defaultValue: "ready" }),
              text({ name: "aside" }),
            ],
          }),
          defineFieldGroup({
            slug: "tally",
            localized: true,
            fields: [
              number({ name: "amount", required: true }),
              select({
                name: "choice",
                required: true,
                options: [
                  { label: "One", value: "one" },
                  { label: "Two", value: "two" },
                ],
              }),
              text({ name: "caption" }),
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
        singles: [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14].map(n =>
          defineSingle({ slug: `untouched_home_${n}`, ...shape })
        ),
        localization: { locales: ["en", "de"], defaultLocale: "en" },
      });
      await superAdminUser(t, MAKER);
      await superAdminUser(t, HIDDEN);
      await superAdminUser(t, STRICT);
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
        // Left out of the held change, so nothing is published for it, in both layouts.
        expect(one(live.hero)).toBeUndefined();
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

    // Required fields a blank cannot fill: left out, nothing reaches their columns.
    for (const [kind, n] of [
      ["entry", 5],
      ["Single", 5],
    ] as const) {
      it(`${kind}: a group with a required number and choice, held untouched, then published`, async () => {
        const path = await existing(kind, n);
        await by.ok(
          by.save(path, "en", { title: "after", stats: UNTOUCHED_TALLY })
        );
        const answer = await by.publish(path, {
          locales: ["en"],
          shared: true,
        });
        expect(answer.status, JSON.stringify(answer.json)).toBe(200);
        const live = await by.read(path, "en");
        expect(live.title).toBe("after");
        expect(one(live.stats)).toBeUndefined();
      });
    }

    it("entry: a group with a required number and choice, saved published untouched", async () => {
      const path = await existing("entry", 0);
      const answer = await by.save(path, "en", {
        title: "after",
        stats: UNTOUCHED_TALLY,
        status: "published",
      });
      expect(answer.status, JSON.stringify(answer.json)).toBe(200);
      expect(one((await by.read(path, "en")).stats)).toBeUndefined();
    });

    it("entry: a field offering several field groups, its one instance untouched, saves", async () => {
      const path = await existing("entry", 0);
      const instance: Record<string, unknown> = { ...UNTOUCHED };
      writeFieldGroupType(instance, "blurb");
      const answer = await by.save(path, "en", {
        title: "after",
        lead: instance,
        status: "published",
      });
      expect(answer.status, JSON.stringify(answer.json)).toBe(200);
      expect(one((await by.read(path, "en")).lead)).toBeUndefined();
    });

    // The several-field-groups path leaves its one untouched instance absent too, held then
    // published, as the one-instance path does.
    for (const [kind, n] of [
      ["entry", 10],
      ["Single", 10],
    ] as const) {
      it(`${kind}: a field offering several field groups, held untouched, then published, publishes nothing`, async () => {
        const path = await existing(kind, n);
        const instance: Record<string, unknown> = { ...UNTOUCHED };
        writeFieldGroupType(instance, "blurb");
        await by.ok(by.save(path, "en", { title: "after", lead: instance }));
        const answer = await by.publish(path, {
          locales: ["en"],
          shared: true,
        });
        expect(answer.status, JSON.stringify(answer.json)).toBe(200);
        const live = await by.read(path, "en");
        expect(live.title).toBe("after");
        expect(one(live.lead)).toBeUndefined();
      });
    }

    it("entry: a held new instance a client sends with an id and nothing else needs its required field", async () => {
      const path = await existing("entry", 0);
      const answer = await by.save(path, "en", {
        title: "after",
        hero: { id: randomUUID() },
      });
      expect(answer.status, JSON.stringify(answer.json)).toBe(400);
      expect(JSON.stringify(answer.json)).toContain("kind");
    });

    // A field group placed directly in a filled-in instance, untouched: the write leaves it absent,
    // and so does the held change, so it publishes as the direct write stores it.
    for (const [kind, n] of [
      ["entry", 11],
      ["Single", 11],
    ] as const) {
      it(`${kind}: a field group nobody filled in, inside a filled-in one, held then published, is left out`, async () => {
        const path = await existing(kind, n);
        await by.ok(
          by.save(path, "en", {
            frame: { heading: "Framed", badge: { label: "" } },
          })
        );
        const answer = await by.publish(path, {
          locales: ["en"],
          shared: true,
        });
        expect(answer.status, JSON.stringify(answer.json)).toBe(200);
        const frame = one((await by.read(path, "en")).frame);
        expect(frame?.heading).toBe("Framed");
        expect(one(frame?.badge)).toBeUndefined();
      });
    }

    // The same inside an instance of a field offering several field groups, and inside each
    // instance of a list: only the untouched field groups are left out, each in its own place.
    for (const [kind, n] of [
      ["entry", 12],
      ["Single", 12],
    ] as const) {
      it(`${kind}: a field group nobody filled in, inside an instance of several kinds or of a list, held then published, is left out`, async () => {
        const path = await existing(kind, n);
        const framed = (heading: string, label: string) => ({
          heading,
          badge: { label },
        });
        await by.ok(
          by.save(path, "en", {
            lead: { _componentType: "framed", ...framed("Lead", "") },
            frames: [framed("First", ""), framed("Second", "Kept")],
            leads: [
              { _componentType: "framed", ...framed("One", "Kept too") },
              { _componentType: "framed", ...framed("Two", "") },
            ],
          })
        );
        const answer = await by.publish(path, {
          locales: ["en"],
          shared: true,
        });
        expect(answer.status, JSON.stringify(answer.json)).toBe(200);
        const live = await by.read(path, "en");
        const lead = one(live.lead);
        expect(lead?.heading).toBe("Lead");
        expect(one(lead?.badge)).toBeUndefined();
        const badges = (list: unknown) =>
          (list as Doc[]).map(item => [
            item.heading,
            (one(item.badge) as Doc | undefined)?.label,
          ]);
        expect(badges(live.frames)).toEqual([
          ["First", undefined],
          ["Second", "Kept"],
        ]);
        expect(badges(live.leads)).toEqual([
          ["One", "Kept too"],
          ["Two", undefined],
        ]);
      });
    }

    // A default the form seeds as a list (a select holding many, declared as one value).
    it("entry: a group whose list default the form seeds as a list, untouched, saves", async () => {
      const path = await existing("entry", 0);
      await by.ok(
        by.save(path, "en", {
          tagset: { label: "", tags: ["x"] },
          status: "published",
        })
      );
      expect(one((await by.read(path, "en")).tagset)).toBeUndefined();
      await by.ok(by.save(path, "en", { tagset: { label: "", tags: ["x"] } }));
      const answer = await by.publish(path, { locales: ["en"], shared: true });
      expect(answer.status, JSON.stringify(answer.json)).toBe(200);
      expect(one((await by.read(path, "en")).tagset)).toBeUndefined();
    });

    // The shape a declared default is compared in is the one the admin's form seeds.
    it("compares a declared default in the shape the admin's form seeds it", async () => {
      const seed = await formSeed();
      const fieldsSeeded = [
        { type: "select", name: "many", hasMany: true, defaultValue: "x" },
        {
          type: "select",
          name: "list",
          hasMany: true,
          defaultValue: ["x", "y"],
        },
        { type: "select", name: "one", defaultValue: ["a", "b"] },
        { type: "radio", name: "pick", defaultValue: "a" },
        {
          type: "relationship",
          name: "refs",
          hasMany: true,
          defaultValue: "r1",
        },
        { type: "upload", name: "files", hasMany: true, defaultValue: "m1" },
        { type: "text", name: "words", hasMany: true, defaultValue: "w" },
        { type: "text", name: "line", defaultValue: "l" },
      ];
      const seeded = seed(fieldsSeeded);
      for (const field of fieldsSeeded) {
        expect(seededShapeOf(field, field.defaultValue), field.name).toEqual(
          seeded[field.name]
        );
      }
    });

    // An id of its own is a part of a held change, or a client naming the instance: it is judged.
    it("entry: a new instance a client sends with an id and nothing else needs its required field", async () => {
      const path = await existing("entry", 0);
      const answer = await by.save(path, "en", {
        title: "after",
        hero: { id: randomUUID() },
        status: "published",
      });
      expect(answer.status, JSON.stringify(answer.json)).toBe(400);
      expect(JSON.stringify(answer.json)).toContain("kind");
    });

    // A stored instance emptied is not absent: whoever wants it gone removes the group.
    it("entry: a stored instance cleared to blanks still needs its required field", async () => {
      const path = await existing("entry", 0);
      await by.ok(
        by.save(path, "en", {
          hero: { ...UNTOUCHED, kind: "Hello" },
          status: "published",
        })
      );
      const stored = one((await by.read(path, "en")).hero) as Doc;
      const answer = await by.save(path, "en", {
        hero: { ...stored, ...UNTOUCHED },
        status: "published",
      });
      expect(answer.status, JSON.stringify(answer.json)).toBe(400);
      expect(JSON.stringify(answer.json)).toContain("kind");
      expect(one((await by.read(path, "en")).hero)?.kind).toBe("Hello");
    });

    // One language has filled the new instance in; another then saves it untouched: the instance
    // the change holds stays, and the first language's text goes live with it.
    for (const [kind, n] of [
      ["entry", 6],
      ["Single", 6],
    ] as const) {
      it(`${kind}: a new instance another language filled in, saved untouched, keeps that language's text`, async () => {
        const path = await existing(kind, n);
        // German needs a translation of its own before it can hold a change.
        await by.ok(
          by.save(path, "de", { title: "eins", status: "published" })
        );
        await by.ok(
          by.save(path, "en", { hero: { ...UNTOUCHED, kind: "Art" } })
        );
        await by.ok(by.save(path, "de", { hero: UNTOUCHED }));
        const answer = await by.publish(path, {
          locales: ["en"],
          shared: true,
        });
        expect(answer.status, JSON.stringify(answer.json)).toBe(200);
        expect(one((await by.read(path, "en")).hero)?.kind).toBe("Art");
        // The other language's change, published after, is answered as each layout answers it
        // today, and none of those answers touches the first language's text:
        // - kept by part, German's change holds the instance with its required text left blank,
        //   and publishing German needs German's required text: refused, rightly;
        // - kept whole, an entry's German change began before English published the group, the
        //   shared value it holds is out of date: the take-the-live-values refusal;
        // - kept whole, a Single counts the group German's form sent as an edit of its own.
        const german = await by.publish(path, { locales: ["de"] });
        const error = german.json.error as Doc;
        expect(german.status, JSON.stringify(german.json)).toBe(
          perLanguageStorage || kind === "Single" ? 400 : 409
        );
        if (perLanguageStorage) {
          expect((error.data as Doc).errors).toEqual([
            expect.objectContaining({ path: "kind", code: "REQUIRED" }),
          ]);
        } else if (kind === "Single") {
          expect((error.data as Doc).errors).toEqual([
            expect.objectContaining({
              path: "hero",
              code: "SHARED_EDITS_PENDING",
            }),
          ]);
        } else {
          expect(error.code).toBe("CONFLICT");
          expect(error.data).toMatchObject({
            reason: "shared-fields-out-of-date",
            fields: ["hero"],
          });
        }
        expect(one((await by.read(path, "en")).hero)?.kind).toBe("Art");
      });
    }

    // The same held save, but the writer names the instance by its id: an id a writer sends names
    // an instance, which is judged in full, so its blank required text is refused, held or not.
    // Only an id the held change gave an instance sent without one is set aside for judging. Kept
    // by part only: kept whole, the held instance is read with no id to send.
    for (const [kind, n] of perLanguageStorage
      ? ([
          ["entry", 13],
          ["Single", 13],
        ] as const)
      : []) {
      it(`${kind}: a new instance another language filled in, saved untouched under its id, is judged`, async () => {
        const path = await existing(kind, n);
        await by.ok(
          by.save(path, "de", { title: "eins", status: "published" })
        );
        await by.ok(
          by.save(path, "en", { hero: { ...UNTOUCHED, kind: "Art" } })
        );
        const held = one((await by.read(path, "en", "&draft=1")).hero) as Doc;
        expect(typeof held.id).toBe("string");
        const answer = await by.save(path, "de", {
          hero: { ...UNTOUCHED, id: held.id },
        });
        expect(answer.status, JSON.stringify(answer.json)).toBe(400);
        expect(JSON.stringify(answer.json)).toContain("kind");
      });
    }

    // Untouched and sent without an id, but refused by a rule other than a required field's: still
    // refused. Only required fields left empty let an untouched instance through a held save.
    for (const [kind, n] of [
      ["entry", 14],
      ["Single", 14],
    ] as const) {
      it(`${kind}: a new instance another language filled in, saved untouched by a writer a validator refuses, is refused`, async () => {
        const path = await existing(kind, n);
        await by.ok(
          by.save(path, "de", { title: "eins", status: "published" })
        );
        await by.ok(
          by.save(path, "en", { hero: { ...UNTOUCHED, kind: "Art" } })
        );
        const strict = await documentRequests(t, STRICT);
        const answer = await strict.save(path, "de", { hero: UNTOUCHED });
        expect(answer.status, JSON.stringify(answer.json)).toBe(400);
        expect(JSON.stringify(answer.json)).toContain("not this writer's");
      });
    }

    // Filled in while held, then emptied again before it went live: nothing goes live.
    for (const [kind, n] of [
      ["entry", 7],
      ["Single", 7],
    ] as const) {
      it(`${kind}: a new instance filled in while held, then emptied again, publishes nothing`, async () => {
        const path = await existing(kind, n);
        await by.ok(
          by.save(path, "en", { hero: { ...UNTOUCHED, kind: "Art" } })
        );
        const held = one((await by.read(path, "en", "&draft=1")).hero) as Doc;
        expect(held.kind).toBe("Art");
        await by.ok(by.save(path, "en", { hero: { ...held, ...UNTOUCHED } }));
        const answer = await by.publish(path, {
          locales: ["en"],
          shared: true,
        });
        expect(answer.status, JSON.stringify(answer.json)).toBe(200);
        expect(one((await by.read(path, "en")).hero)).toBeUndefined();
      });
    }

    // Nobody filled it in, but nothing refuses it either: its defaults satisfy it, so it is created
    // as a direct save creates it, held or not, in both layouts.
    for (const [kind, n] of [
      ["entry", 8],
      ["Single", 8],
    ] as const) {
      it(`${kind}: a group its defaults satisfy, held untouched, goes live with its defaults`, async () => {
        const path = await existing(kind, n);
        await by.ok(
          by.save(path, "en", { preset: { label: "ready", aside: "" } })
        );
        const answer = await by.publish(path, {
          locales: ["en"],
          shared: true,
        });
        expect(answer.status, JSON.stringify(answer.json)).toBe(200);
        expect(one((await by.read(path, "en")).preset)?.label).toBe("ready");
      });
    }

    it("entry: a group its defaults satisfy, saved published untouched, goes live with its defaults", async () => {
      const path = await existing("entry", 0);
      await by.ok(
        by.save(path, "en", {
          preset: { label: "ready", aside: "" },
          status: "published",
        })
      );
      expect(one((await by.read(path, "en")).preset)?.label).toBe("ready");
    });

    // A validator that reads who is writing refuses this writer's untouched group: the held save
    // asks the write itself, with that writer, so held and published give the same refusal.
    for (const [kind, n] of [
      ["entry", 9],
      ["Single", 9],
    ] as const) {
      it(`${kind}: a validator reading the writer refuses an untouched group held as it does published`, async () => {
        const path = await existing(kind, n);
        const strict = await documentRequests(t, STRICT);
        const held = await strict.save(path, "en", { hero: UNTOUCHED });
        expect(held.status, JSON.stringify(held.json)).toBe(400);
        expect(JSON.stringify(held.json)).toContain("not this writer's");
        const published = await strict.save(path, "en", {
          hero: UNTOUCHED,
          status: "published",
        });
        expect(published.status, JSON.stringify(published.json)).toBe(400);
        expect(JSON.stringify(published.json)).toContain("not this writer's");
      });
    }

    // Whether the group stays absent is decided from the judging itself, not from what this
    // writer may read of its issues: a hidden required field is still only a required field.
    it("entry: a writer who may not read the group's required field saves it untouched", async () => {
      const path = await existing("entry", 0);
      const hidden = await documentRequests(t, HIDDEN);
      const answer = await hidden.save(path, "en", {
        title: "after",
        hero: UNTOUCHED,
        status: "published",
      });
      expect(answer.status, JSON.stringify(answer.json)).toBe(200);
      expect(one((await by.read(path, "en")).hero)).toBeUndefined();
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
