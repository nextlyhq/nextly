/**
 * A change every language shows is judged in every language that shows it, wherever content
 * differs by language, on every configured dialect, for entries and Singles.
 *
 * Content differs by language for a translated document, and for one not marked translated whose
 * values are kept per language: the rules are told the language a request names for both alike
 * (`contentDiffersByLanguage`), so the shared-value checks key on the same answer. Such a document
 * keeps one status for every language, so publishing or taking it down in one language moves it
 * in all of them, and is asked of every language.
 *
 * A translated document with no Draft/Published lifecycle has nothing to hold a change in: a
 * change to a shared value is refused unless every language's update rules allow it.
 *
 * The caller under test may act where the languages a request involves are French alone. The
 * plausible broken checks look only at the `localized` flag, or only at documents with a
 * lifecycle, and let that caller change what English readers see. Each refusal is observed as an
 * English reader would see it, not only as an error.
 */
process.env.NEXTLY_SECRET =
  process.env.NEXTLY_SECRET ??
  "test-secret-must-be-at-least-32-characters-long!!";

import { afterAll, beforeAll, describe, expect, it } from "vitest";

import {
  grantTo,
  userWhoMay,
} from "../../../__tests__/fixtures/permission-holders";
import { perLanguageStorageSuite } from "../../../__tests__/storage-layout";
import { defineCollection, defineSingle, text } from "../../../config";
import {
  createTestNextly,
  getConfiguredTestDialects,
  type TestNextly,
} from "../../../plugins/test-nextly";
import { createDynamicHandlers } from "../../../routeHandler";
import type { CollectionsHandler } from "../../../services/collections-handler";

type Doc = Record<string, unknown>;

// Per-language storage, as every installation runs it: an entity not marked translated keeps its
// translatable values per language too.
perLanguageStorageSuite();

/** The French-only and English-only callers, and one who may act in every language. */
const FR_ONLY = "fr-only";
const EN_ONLY = "en-only";
const EVERYWHERE = "everywhere";

/**
 * Passes the French-only caller where the languages involved are French alone, the English-only
 * caller where they are English alone, and everyone else always.
 */
function frenchOnly(args: {
  user?: { id?: unknown } | null;
  locales?: readonly string[];
}): boolean {
  const only =
    args.user?.id === FR_ONLY ? "fr" : args.user?.id === EN_ONLY ? "en" : null;
  if (only === null) return true;
  const locales = args.locales ?? [];
  return locales.length > 0 && locales.every(locale => locale === only);
}

/** Table names of this file's own, so files sharing these slugs never share a table. */
const KEPT = "cl_kept";
const BARE = "cl_bare";
/** Singles are one document each, so every case gets a Single of its own. */
const SINGLE_CASES = 8;
const keptSingle = (slot: number) => `cl_kept_home${slot}`;
const bareSingle = (slot: number) => `cl_bare_home${slot}`;

/** Not marked translated, with Draft/Published: its title is kept per language all the same. */
const keptShape = {
  status: true,
  versions: { drafts: true },
  fields: [text({ name: "title" })],
  access: {
    read: () => true,
    update: frenchOnly,
    publish: frenchOnly,
    unpublish: frenchOnly,
  },
} as const;

/** Translated, with no Draft/Published lifecycle: a shared `code` beside a translated title. */
const bareShape = {
  localized: true,
  fields: [
    text({ name: "title", localized: true }),
    text({ name: "code", localized: false }),
  ],
  access: { read: () => true, update: frenchOnly },
} as const;

describe.each(getConfiguredTestDialects())(
  "a shared change is judged where content differs by language (%s)",
  dialect => {
    let t: TestNextly;
    type Send = (
      method: "GET" | "POST" | "PATCH",
      path: string,
      body?: Doc
    ) => Promise<{ status: number; json: Doc }>;
    let frOnly: Send;
    let enOnly: Send;
    let everywhere: Send;
    const next = { kept: 0, bare: 0 };

    beforeAll(async () => {
      t = await createTestNextly({
        dialect,
        seedPublic: true,
        localization: { locales: ["en", "fr"], defaultLocale: "en" },
        collections: [
          defineCollection({
            slug: KEPT,
            ...keptShape,
            access: { ...keptShape.access, create: () => true },
          }),
          defineCollection({
            slug: BARE,
            ...bareShape,
            access: { ...bareShape.access, create: () => true },
          }),
        ],
        singles: [
          ...Array.from({ length: SINGLE_CASES }, (_, slot) =>
            defineSingle({
              slug: keptSingle(slot),
              ...keptShape,
              // A Single's config takes a field list of its own to own.
              fields: [...keptShape.fields],
            })
          ),
          ...Array.from({ length: SINGLE_CASES }, (_, slot) =>
            defineSingle({
              slug: bareSingle(slot),
              ...bareShape,
              fields: [...bareShape.fields],
            })
          ),
        ],
      });
      // A PostgreSQL or MySQL leg that silently booted SQLite would prove nothing about it.
      expect(t.adapter.dialect).toBe(dialect);
      const slugs = [
        KEPT,
        BARE,
        ...Array.from({ length: SINGLE_CASES }, (_, slot) => keptSingle(slot)),
        ...Array.from({ length: SINGLE_CASES }, (_, slot) => bareSingle(slot)),
      ];
      const handlers = createDynamicHandlers();
      const sender = async (user: string): Promise<Send> => {
        await userWhoMay(t, user, "read", slugs);
        for (const action of ["update", "publish", "unpublish"]) {
          await grantTo(t, user, action, slugs);
        }
        const { key } = await t.getService("apiKeyService").createApiKey(user, {
          name: user,
          tokenType: "full-access",
          expiresIn: "unlimited",
        });
        return async (method, path, body) => {
          const response = await handlers[method](
            new Request(`http://localhost/api/${path}`, {
              method,
              headers: {
                origin: "http://localhost",
                "content-type": "application/json",
                authorization: `Bearer ${key}`,
              },
              ...(body ? { body: JSON.stringify(body) } : {}),
            }),
            {
              params: Promise.resolve({
                params: path.split("?")[0].split("/"),
              }),
            }
          );
          const text = await response.text();
          return {
            status: response.status,
            json: text === "" ? {} : (JSON.parse(text) as Doc),
          };
        };
      };
      frOnly = await sender(FR_ONLY);
      enOnly = await sender(EN_ONLY);
      everywhere = await sender(EVERYWHERE);
      next.kept = 0;
      next.bare = 0;
    }, 120_000);

    afterAll(async () => {
      await t?.destroy();
    });

    interface Doc0 {
      kind: "collection" | "single";
      slug: string;
      id: string;
      path: string;
    }

    const handler = () =>
      t.getService("collectionsHandler") as CollectionsHandler;

    /**
     * A document written in English by trusted set-up code, published where it has a status unless
     * `unpublished`.
     */
    async function documentOf(
      shape: "kept" | "bare",
      kind: "collection" | "single",
      data: Doc,
      unpublished = false
    ): Promise<Doc0> {
      const body = {
        ...data,
        ...(shape === "kept"
          ? { status: unpublished ? "draft" : "published" }
          : {}),
        _overwrite: true,
      };
      if (kind === "collection") {
        const slug = shape === "kept" ? KEPT : BARE;
        const created = await handler().createEntry(
          { collectionName: slug, overrideAccess: true, locale: "en" },
          body
        );
        const id = String((created.data as Doc).id);
        return { kind, slug, id, path: `collections/${slug}/entries/${id}` };
      }
      if (next[shape] >= SINGLE_CASES) throw new Error("out of Singles");
      const slug =
        shape === "kept"
          ? keptSingle(next[shape]++)
          : bareSingle(next[shape]++);
      await t.nextly.updateSingle({
        slug: slug as never,
        data: body,
        locale: "en",
      } as never);
      const read = (await t.nextly.findSingle({
        slug: slug as never,
        status: "all",
      } as never)) as Doc;
      return { kind, slug, id: String(read.id), path: `singles/${slug}` };
    }

    /** What an English visitor reads, or null where nothing is live in English. */
    async function englishSees(doc: Doc0): Promise<Doc | null> {
      try {
        return (await (doc.kind === "collection"
          ? t.nextly.findByID({
              collection: doc.slug as never,
              id: doc.id,
              locale: "en",
              overrideAccess: false,
            } as never)
          : t.nextly.findSingle({
              slug: doc.slug as never,
              locale: "en",
              overrideAccess: false,
            } as never))) as Doc | null;
      } catch (error) {
        // Nothing live reads as not found; any other failure is the read breaking.
        if ((error as { code?: unknown }).code === "NOT_FOUND") return null;
        throw error;
      }
    }

    const SERVER_WAYS = [
      "a batch save",
      "a save on a held transaction",
    ] as const;
    /** Each server-side way, for a caller one language allows and one every language allows. */
    const serverCases = SERVER_WAYS.flatMap(way =>
      ([EN_ONLY, EVERYWHERE] as const).map(caller => ({ way, caller }))
    );

    /**
     * A save made by server code for `caller`, in a batch or on a transaction it holds: both write
     * the default language. A refusal is read off what an English visitor sees afterwards.
     */
    async function serverSave(
      way: (typeof SERVER_WAYS)[number],
      caller: string,
      doc: Doc0,
      data: Doc
    ): Promise<void> {
      const context = {
        user: { id: caller, email: `${caller}@example.test` },
      } as never;
      const service = t.getService("collectionService");
      try {
        if (way === "a batch save") {
          await service.updateMany(doc.slug, [{ id: doc.id, data }], context);
        } else {
          await service.withTransaction(tx =>
            service.updateEntryInTransaction(
              tx,
              doc.slug,
              doc.id,
              data,
              context
            )
          );
        }
      } catch {
        // Read off what English shows below.
      }
    }

    describe.each(["collection", "single"] as const)("%s", kind => {
      describe("content kept per language, not marked translated, with Draft/Published", () => {
        it("the French-only caller may not put the document live from French", async () => {
          const doc = await documentOf(
            "kept",
            kind,
            { title: "English" },
            true
          );
          const answer = await frOnly("PATCH", `${doc.path}?locale=fr`, {
            title: "Nouveau",
            status: "published",
            _overwrite: true,
          });
          expect(answer.status).toBeGreaterThanOrEqual(400);
          // The one status every language keeps: English readers still find nothing live.
          expect(await englishSees(doc)).toBeNull();
        });

        it("the French-only caller may not take the document down from French", async () => {
          const doc = await documentOf("kept", kind, { title: "English" });
          const answer = await frOnly("PATCH", `${doc.path}?locale=fr`, {
            status: "draft",
            _overwrite: true,
          });
          expect(answer.status).toBeGreaterThanOrEqual(400);
          expect((await englishSees(doc))?.title).toBe("English");
        });

        it("the Direct API's save made for the French-only caller may not take the document down", async () => {
          const doc = await documentOf("kept", kind, { title: "English" });
          const data = { status: "draft", _overwrite: true };
          const asCaller = {
            locale: "fr",
            overrideAccess: false,
            user: { id: FR_ONLY, email: `${FR_ONLY}@example.test` },
          };
          await expect(
            kind === "collection"
              ? t.nextly.update({
                  collection: doc.slug as never,
                  id: doc.id,
                  data,
                  ...asCaller,
                } as never)
              : t.nextly.updateSingle({
                  slug: doc.slug as never,
                  data,
                  ...asCaller,
                } as never)
          ).rejects.toBeDefined();
          expect((await englishSees(doc))?.title).toBe("English");
        });

        if (kind === "collection") {
          it("a batch save by the English-only caller may not put the document live in every language", async () => {
            const doc = await documentOf(
              "kept",
              kind,
              { title: "English" },
              true
            );
            await enOnly(
              "POST",
              `collections/${doc.slug}/entries/bulk-update`,
              {
                ids: [doc.id],
                data: { status: "published", _overwrite: true },
              }
            );
            expect(await englishSees(doc)).toBeNull();
          });

          // A server-side save writes the default language: putting the document live there puts
          // it live in every language.
          it.each(serverCases)(
            "$way by $caller puts the document live only where every language allows it",
            async ({ way, caller }) => {
              const doc = await documentOf(
                "kept",
                kind,
                { title: "English" },
                true
              );
              await serverSave(way, caller, doc, {
                status: "published",
                _overwrite: true,
              });
              const live = await englishSees(doc);
              if (caller === EN_ONLY) expect(live).toBeNull();
              else expect(live?.title).toBe("English");
            }
          );

          it("the English-only caller may not publish every language at once", async () => {
            const doc = await documentOf(
              "kept",
              kind,
              { title: "English" },
              true
            );
            const answer = await enOnly(
              "POST",
              `collections/${doc.slug}/entries/${doc.id}/publish-all`,
              { _overwrite: true }
            );
            expect(answer.status).toBeGreaterThanOrEqual(400);
            expect(await englishSees(doc)).toBeNull();
          });
        } else {
          it("the English-only caller may not publish every language of the Single at once", async () => {
            const doc = await documentOf(
              "kept",
              kind,
              { title: "English" },
              true
            );
            const answer = await enOnly(
              "POST",
              `singles/${doc.slug}/publish-all`,
              { _overwrite: true }
            );
            expect(answer.status).toBeGreaterThanOrEqual(400);
            expect(await englishSees(doc)).toBeNull();
          });
        }

        it("control: one who may act in every language publishes from French", async () => {
          const doc = await documentOf("kept", kind, { title: "English" });
          const answer = await everywhere("PATCH", `${doc.path}?locale=fr`, {
            title: "Nouveau",
            status: "published",
            _overwrite: true,
          });
          expect(answer.status).toBe(200);
          expect(await englishSees(doc)).not.toBeNull();
        });
      });

      describe("translated, with no Draft/Published lifecycle", () => {
        it("the French-only caller may not change a shared value from French", async () => {
          const doc = await documentOf("bare", kind, {
            title: "English",
            code: "live-code",
          });
          const answer = await frOnly("PATCH", `${doc.path}?locale=fr`, {
            code: "changed-code",
            _overwrite: true,
          });
          expect(answer.status).toBeGreaterThanOrEqual(400);
          expect((await englishSees(doc))?.code).toBe("live-code");
        });

        it("control: the French-only caller changes the French title", async () => {
          const doc = await documentOf("bare", kind, {
            title: "English",
            code: "live-code",
          });
          const answer = await frOnly("PATCH", `${doc.path}?locale=fr`, {
            title: "Titre",
            _overwrite: true,
          });
          expect(answer.status).toBe(200);
          expect(await englishSees(doc)).toMatchObject({
            title: "English",
            code: "live-code",
          });
        });

        it("the Direct API's save made for the French-only caller may not change a shared value", async () => {
          const doc = await documentOf("bare", kind, {
            title: "English",
            code: "live-code",
          });
          const data = { code: "changed-code", _overwrite: true };
          const asCaller = {
            locale: "fr",
            overrideAccess: false,
            user: { id: FR_ONLY, email: `${FR_ONLY}@example.test` },
          };
          await expect(
            kind === "collection"
              ? t.nextly.update({
                  collection: doc.slug as never,
                  id: doc.id,
                  data,
                  ...asCaller,
                } as never)
              : t.nextly.updateSingle({
                  slug: doc.slug as never,
                  data,
                  ...asCaller,
                } as never)
          ).rejects.toBeDefined();
          expect((await englishSees(doc))?.code).toBe("live-code");
        });

        if (kind === "collection") {
          it("a batch save by the English-only caller may not change a shared value", async () => {
            const doc = await documentOf("bare", kind, {
              title: "English",
              code: "live-code",
            });
            await enOnly(
              "POST",
              `collections/${doc.slug}/entries/bulk-update`,
              {
                ids: [doc.id],
                data: { code: "changed-code", _overwrite: true },
              }
            );
            expect((await englishSees(doc))?.code).toBe("live-code");
          });

          it.each(serverCases)(
            "$way by $caller changes a shared value only where every language allows it",
            async ({ way, caller }) => {
              const doc = await documentOf("bare", kind, {
                title: "English",
                code: "live-code",
              });
              await serverSave(way, caller, doc, {
                code: "changed-code",
                _overwrite: true,
              });
              expect((await englishSees(doc))?.code).toBe(
                caller === EN_ONLY ? "live-code" : "changed-code"
              );
            }
          );
        }

        it("control: one who may act in every language changes a shared value from French", async () => {
          const doc = await documentOf("bare", kind, {
            title: "English",
            code: "live-code",
          });
          const answer = await everywhere("PATCH", `${doc.path}?locale=fr`, {
            code: "changed-code",
            _overwrite: true,
          });
          expect(answer.status).toBe(200);
          expect((await englishSees(doc))?.code).toBe("changed-code");
        });
      });
    });
  }
);
