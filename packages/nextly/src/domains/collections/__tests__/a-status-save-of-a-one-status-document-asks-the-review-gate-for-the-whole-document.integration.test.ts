/**
 * The review gate is asked which parts a status save moves. A document whose one status is every
 * language's moves the whole document, its shared part, whichever language the save names: a
 * document marked translated with no translations table keeps one status, as one not marked
 * translated does, on every configured dialect and in both storage layouts, for entries and
 * Singles.
 *
 * Each case is labelled with the layout it runs in: drafts kept by part (per-language storage) is
 * what every installation runs and is production-reachable; drafts kept whole is reachable in
 * tests only.
 *
 * The gate stands for an approval workflow with chosen parts approved: it holds back every part it
 * is asked about that is not approved. The broken gate question names French alone for a French
 * publish of such a document, so an approval of French puts English live unreviewed; the control
 * approves the shared part, and the same publish goes through. What went live is read as an
 * English visitor reads it. Three languages, so one neither named nor the default is in the site.
 *
 * A translated definition whose every translatable field is laid out in a group with no name gets
 * no translations table where it runs either. Neither the code-first configuration nor the
 * collection API takes a group with no name at the top (`assertTopLevelFieldsNamed`), so that
 * shape is pinned by the helper's own tests against the table the runtime builds
 * (`per-language-fields.test.ts`).
 */
process.env.NEXTLY_SECRET =
  process.env.NEXTLY_SECRET ??
  "test-secret-must-be-at-least-32-characters-long!!";

import { afterAll, beforeAll, describe, expect, it } from "vitest";

import {
  defineCollection,
  defineFieldGroup,
  defineSingle,
  fieldGroup,
  number,
  text,
} from "../../../config";
import { container } from "../../../di/container";
import {
  createTestNextly,
  getConfiguredTestDialects,
  type TestNextly,
} from "../../../plugins/test-nextly";
import type { CollectionsHandler } from "../../../services/collections-handler";
import type { PublishGate, PublishPart } from "../services/publish-gate";

type Doc = Record<string, unknown>;

const SHAPES = ["translated without a table", "not translated, mixed"] as const;
type Shape = (typeof SHAPES)[number];

/** Table names of this file's own, so files sharing these slugs never share a table. */
const slugOf = (shape: Shape) =>
  shape === "translated without a table" ? "org_tr" : "org_mx";
const SINGLE_CASES = 2;
const singleSlugOf = (shape: Shape, slot: number) =>
  `${slugOf(shape)}_s${slot}`;

const fields = [
  number({ name: "price" }),
  text({ name: "code", localized: false }),
  fieldGroup({ name: "blurb", component: "org_blurb" }),
];
const shapeOf = (shape: Shape) => ({
  ...(shape === "translated without a table" ? { localized: true } : {}),
  status: true,
  // Visitors may read whatever is published, so a visitor's read shows what went live.
  access: { read: () => true },
});

/** A part by name: a language's code, or "shared". */
const nameOf = (part: PublishPart) =>
  part.kind === "shared" ? "shared" : part.locale;

describe.each(
  getConfiguredTestDialects().flatMap(dialect =>
    [true, false].map(byPart => [dialect, byPart] as const)
  )
)(
  "a status save of a one-status document asks the review gate for the whole document (%s, drafts kept by part: %s)",
  (dialect, byPart) => {
    const reach = byPart ? "production-reachable" : "kept-whole only";
    let t: TestNextly;
    const nextSingle = new Map<Shape, number>();
    /** The parts the stand-in workflow has approved, and the parts it was asked about. */
    const approved = new Set<string>();
    const asked: string[][] = [];

    beforeAll(async () => {
      t = await createTestNextly({
        dialect,
        perLanguageStorage: byPart,
        // A visitor's read is judged by the Public role a real boot makes.
        seedPublic: true,
        localization: { locales: ["en", "fr", "de"], defaultLocale: "en" },
        fieldGroups: [
          defineFieldGroup({
            slug: "org_blurb",
            localized: true,
            fields: [text({ name: "note" })],
          }),
        ],
        collections: SHAPES.map(shape =>
          defineCollection({
            slug: slugOf(shape),
            ...shapeOf(shape),
            fields: [...fields],
            access: { read: () => true, create: () => true },
          })
        ),
        singles: SHAPES.flatMap(shape =>
          Array.from({ length: SINGLE_CASES }, (_, slot) =>
            defineSingle({
              slug: singleSlugOf(shape, slot),
              ...shapeOf(shape),
              fields: [...fields],
            })
          )
        ),
      });
      // A PostgreSQL or MySQL leg that silently booted SQLite would prove nothing about it.
      expect(t.adapter.dialect).toBe(dialect);
      // The stand-in approval workflow: every part asked about that is not approved is held back.
      const held = (parts: readonly PublishPart[]) => {
        asked.push(parts.map(nameOf));
        return parts
          .filter(part => !approved.has(nameOf(part)))
          .map(part => ({
            part,
            code: "NOT_APPROVED" as const,
            message: "Waiting for approval.",
          }));
      };
      container.registerSingleton<PublishGate>("publishGate", () => ({
        refusals: question => Promise.resolve(held(question.parts)),
        judge: (_tx, question) =>
          Promise.resolve({
            refusals: held(question.parts),
            settle: () => Promise.resolve(),
          }),
      }));
      nextSingle.clear();
    }, 120_000);

    afterAll(async () => {
      await t?.destroy();
    });

    interface Draft {
      kind: "collection" | "single";
      slug: string;
      id: string;
    }

    /** A document never published, priced 10, written by trusted set-up code. */
    async function draftOf(
      kind: "collection" | "single",
      shape: Shape
    ): Promise<Draft> {
      const data = {
        price: 10,
        code: "C1",
        blurb: { note: "English note" },
        status: "draft",
      };
      if (kind === "collection") {
        const slug = slugOf(shape);
        const created = await (
          t.getService("collectionsHandler") as CollectionsHandler
        ).createEntry(
          { collectionName: slug, overrideAccess: true, locale: "en" },
          // An entry's own title, which a published entry needs.
          { ...data, title: "Title" }
        );
        if (!created.success) {
          throw new Error(`set-up create refused: ${created.message}`);
        }
        return { kind, slug, id: String((created.data as Doc).id) };
      }
      const slot = nextSingle.get(shape) ?? 0;
      if (slot >= SINGLE_CASES) throw new Error("out of Singles");
      nextSingle.set(shape, slot + 1);
      const slug = singleSlugOf(shape, slot);
      await t.nextly.updateSingle({
        slug: slug as never,
        data: { ...data, _overwrite: true },
        locale: "en",
      } as never);
      const read = (await t.nextly.findSingle({
        slug: slug as never,
        status: "all",
      } as never)) as Doc;
      return { kind, slug, id: String(read.id) };
    }

    /** A French save naming published, by trusted code, which the review gate still judges. */
    async function publishFromFrench(doc: Draft): Promise<void> {
      const data = { status: "published", _overwrite: true };
      await (
        doc.kind === "collection"
          ? t.nextly.update({
              collection: doc.slug as never,
              id: doc.id,
              data,
              locale: "fr",
            } as never)
          : t.nextly.updateSingle({
              slug: doc.slug as never,
              data,
              locale: "fr",
            } as never)
      ).catch(() => undefined);
    }

    /** Whether an English visitor finds the document live. */
    async function liveInEnglish(doc: Draft): Promise<boolean> {
      try {
        const read = await (doc.kind === "collection"
          ? t.nextly.findByID({
              collection: doc.slug as never,
              id: doc.id,
              locale: "en",
              fallbackLocale: false,
              overrideAccess: false,
            } as never)
          : t.nextly.findSingle({
              slug: doc.slug as never,
              locale: "en",
              fallbackLocale: false,
              overrideAccess: false,
            } as never));
        return read !== null && read !== undefined;
      } catch (error) {
        // Nothing live reads as not found; any other failure is the read breaking.
        if ((error as { code?: unknown }).code === "NOT_FOUND") return false;
        throw error;
      }
    }

    describe.each(["collection", "single"] as const)("%s", kind => {
      describe.each(SHAPES)("%s", shape => {
        it(`[${reach}] a French publish asks the gate for the whole document, and an approval of French alone does not put English live`, async () => {
          const doc = await draftOf(kind, shape);
          approved.clear();
          approved.add("fr");
          asked.length = 0;
          await publishFromFrench(doc);
          expect(asked.length).toBeGreaterThan(0);
          expect(asked.every(parts => parts.includes("shared"))).toBe(true);
          expect(await liveInEnglish(doc)).toBe(false);
        });

        it(`[${reach}] control: an approval of the whole document lets the French publish put it live`, async () => {
          const doc = await draftOf(kind, shape);
          approved.clear();
          approved.add("shared");
          approved.add("fr");
          await publishFromFrench(doc);
          expect(await liveInEnglish(doc)).toBe(true);
        });
      });
    });
  }
);
