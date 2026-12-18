/**
 * A change of several languages of one document settles its translators in one pass, on every
 * dialect, and only for what committed.
 *
 * First, the gathering itself on the real adapter: changes settled inside `settleTogether` are told
 * once, together, after every part that made them has committed, and a change whose part rolled
 * back (a savepoint, the whole transaction) is never told. The out-of-date records are given here,
 * one translator per changed language, so who is told says which changes were kept.
 *
 * Then the publishes that change every language, through their real calls, with five languages:
 * the records, the changed languages' source values and the translation overview are each read
 * once for telling (and the overview once more for marking read), however many languages there
 * are, with and without pending edits the publish promotes, for a collection and a Single.
 */
process.env.NEXTLY_SECRET =
  process.env.NEXTLY_SECRET ??
  "test-secret-must-be-at-least-32-characters-long!!";

import { afterEach, describe, expect, it, vi } from "vitest";

import { defineCollection, defineSingle, text } from "../../../../config";
import { container } from "../../../../di/container";
import {
  createTestNextly,
  getConfiguredTestDialects,
  type TestDialect,
  type TestNextly,
} from "../../../../plugins/test-nextly";
import { NOTICES_TABLE } from "../../../../schemas/notices/table-name";
import { TRANSLATION_PROVENANCE_TABLE } from "../../../../schemas/translation-provenance";
import type { CollectionsHandler } from "../../../../services/collections-handler";
import type { SingleEntryService } from "../../../../services/singles/single-entry-service";
import { person } from "../../../workflows/__tests__/helpers/step-harness";
import type { OutOfDateRecord } from "../field-status";
import {
  settleTogether,
  settleTranslationNoticesAfterCommit,
} from "../out-of-date-notices";

/** How often a settlement read what it reads, and the records it is given, where a case gives them. */
const reads = vi.hoisted(() => ({
  records: 0,
  overviews: 0,
  given: null as OutOfDateRecord[] | null,
}));

/**
 * A registration with the adapter's after-commit queue a case holds back, to run when it says: the
 * next `holdNext` registrations are kept here instead, so a case decides when the change they wait
 * for commits. Every other registration goes to the adapter as it is.
 */
const gate = vi.hoisted(() => ({
  holdNext: 0,
  held: [] as Array<() => unknown>,
}));

vi.mock("../../../../shared/lib/run-adapter-transaction", async original => {
  const real =
    await original<
      typeof import("../../../../shared/lib/run-adapter-transaction")
    >();
  return {
    ...real,
    afterCommit: (
      adapter: Parameters<typeof real.afterCommit>[0],
      effect: () => unknown
    ) => {
      if (gate.holdNext === 0) return real.afterCommit(adapter, effect);
      gate.holdNext -= 1;
      gate.held.push(effect);
      return Promise.resolve();
    },
  };
});

vi.mock("../field-status", async original => {
  const real = await original<typeof import("../field-status")>();
  return {
    ...real,
    outOfDateRecordsOf: async (
      ...args: Parameters<typeof real.outOfDateRecordsOf>
    ) => {
      reads.records += 1;
      return reads.given ?? real.outOfDateRecordsOf(...args);
    },
  };
});

vi.mock("../../pipeline/document-access", async original => {
  const real =
    await original<typeof import("../../pipeline/document-access")>();
  return {
    ...real,
    readDocumentIn: async (...args: Parameters<typeof real.readDocumentIn>) => {
      // The overview: the read of every language at once, which only settling asks for here.
      if (args[3]?.everyLanguage === true) reads.overviews += 1;
      return real.readDocumentIn(...args);
    },
  };
});

let current: TestNextly | undefined;

afterEach(async () => {
  gate.holdNext = 0;
  gate.held.length = 0;
  reads.records = 0;
  reads.overviews = 0;
  reads.given = null;
  vi.restoreAllMocks();
  await current?.destroy();
  current = undefined;
});

const app = (): TestNextly => {
  if (current === undefined) throw new Error("not booted");
  return current;
};

const EDITS: ReadonlyArray<[string, string]> = [
  ["read", "pages"],
  ["update", "pages"],
  ["read", "articles"],
  ["update", "articles"],
  ["read", "notice"],
  ["update", "notice"],
];

/** The translators of each language but English, the default. */
const TRANSLATORS = { ur: "tara", fr: "finn", de: "dora", es: "esra" };

async function boot(dialect: TestDialect): Promise<TestNextly> {
  current = await createTestNextly({
    dialect,
    localization: {
      locales: [
        { code: "en", label: "English" },
        { code: "ur", label: "Urdu" },
        { code: "fr", label: "French" },
        { code: "de", label: "German" },
        { code: "es", label: "Spanish" },
      ],
      defaultLocale: "en",
    },
    collections: [
      defineCollection({
        slug: "pages",
        localized: true,
        fields: [
          text({ name: "title", localized: true }),
          text({ name: "body", localized: true }),
        ],
      }),
      defineCollection({
        slug: "articles",
        localized: true,
        status: true,
        // Edits of a published entry are held as pending edits until it is published again.
        versions: { drafts: true },
        fields: [
          text({ name: "title", localized: true }),
          text({ name: "body", localized: true }),
        ],
      }),
    ],
    singles: [
      defineSingle({
        slug: "notice",
        localized: true,
        status: true,
        versions: { drafts: true },
        fields: [
          text({ name: "tagline", localized: true }),
          text({ name: "body", localized: true }),
        ],
      }),
    ],
  });
  expect(current.adapter.getCapabilities().dialect).toBe(dialect);
  await person(current, "pat", EDITS);
  for (const userId of Object.values(TRANSLATORS)) {
    await person(current, userId, EDITS);
  }
  return current;
}

const handler = () => container.get<CollectionsHandler>("collectionsHandler");
const singles = () => container.get<SingleEntryService>("singleEntryService");

/** A save of `data` in `locale` by `userId`, as their editor saves it. */
async function save(
  collectionName: string,
  id: string,
  locale: string,
  data: Record<string, unknown>,
  userId: string
): Promise<void> {
  const result = await handler().updateEntry(
    {
      collectionName,
      entryId: id,
      overrideAccess: true,
      locale,
      user: { id: userId },
    },
    { ...data, _overwrite: true }
  );
  if (!result.success) {
    throw new Error(`save refused: ${result.statusCode} ${result.message}`);
  }
}

/** A save of the notice Single in `locale` by `userId`. */
async function saveNotice(
  locale: string,
  data: Record<string, unknown>,
  userId: string
): Promise<void> {
  const result = await singles().update(
    "notice",
    { ...data, _overwrite: true },
    { overrideAccess: true, locale, user: { id: userId } }
  );
  if (!result.success) {
    throw new Error(`save refused: ${result.statusCode} ${result.message}`);
  }
}

/** Every language of the article published at once, by Pat. */
async function publishArticle(id: string): Promise<void> {
  const result = await handler().publishAllLocales({
    collectionName: "articles",
    entryId: id,
    overrideAccess: true,
    user: { id: "pat" },
    data: { _overwrite: true },
  });
  if (!result.success) throw new Error(`publish refused: ${result.message}`);
}

/** Every language of the notice Single published at once, by Pat. */
async function publishNotice(): Promise<void> {
  const result = await singles().publishAllLocales("notice", {
    overrideAccess: true,
    user: { id: "pat" },
    data: { _overwrite: true },
  });
  if (!result.success) throw new Error(`publish refused: ${result.message}`);
}

/** A field of the article as readers read it in `locale`: its live value, no pending edit. */
async function liveArticle(
  id: string,
  locale: string,
  field: string
): Promise<unknown> {
  const read = await handler().getEntry({
    collectionName: "articles",
    entryId: id,
    locale,
    overrideAccess: true,
    fallbackLocale: false,
  });
  return (read.data as Record<string, unknown> | undefined)?.[field];
}

/** A field of the notice Single as readers read it in `locale`: its live value, no pending edit. */
async function liveNotice(locale: string, field: string): Promise<unknown> {
  const read = await singles().get("notice", {
    overrideAccess: true,
    locale,
    fallbackLocale: false,
  });
  return (read.data as Record<string, unknown> | undefined)?.[field];
}

/** Everyone who holds a translation item, once each. */
async function told(): Promise<string[]> {
  const rows = await app().adapter.select<{ userId: string }>(NOTICES_TABLE, {
    columns: ["userId"],
    where: {
      and: [{ column: "kind", op: "=", value: "i18n.translation-out-of-date" }],
    },
  });
  return [...new Set(rows.map(row => row.userId))].sort();
}

/** The changed language each stored translation item names, in its stored snapshot. */
async function sourcesTold(): Promise<string[]> {
  const rows = await app().adapter.select<{ data: unknown }>(NOTICES_TABLE, {
    columns: ["data"],
    where: {
      and: [{ column: "kind", op: "=", value: "i18n.translation-out-of-date" }],
    },
  });
  return rows.map(row => {
    const data: unknown =
      typeof row.data === "string" ? JSON.parse(row.data) : row.data;
    return typeof data === "object" && data !== null && "source" in data
      ? String(data.source)
      : "";
  });
}

/** Counts each read of the changed languages' source values from here on. */
function countSourceReads(): () => number {
  const select = vi.spyOn(app().adapter, "select");
  return () =>
    select.mock.calls.filter(
      ([table, options]) =>
        table === TRANSLATION_PROVENANCE_TABLE &&
        JSON.stringify(options?.columns) ===
          JSON.stringify([
            "locale",
            "fieldPath",
            "valueFingerprint",
            "writtenAt",
          ])
    ).length;
}

describe.each(getConfiguredTestDialects())(
  "a change of several languages settles its translators once (%s)",
  dialect => {
    describe("gathered on the real adapter, settled after what committed", () => {
      let document: {
        scopeKind: "collection";
        scopeSlug: string;
        entryId: string;
      };

      /** A page whose Urdu Tara made from English and Finn from French, as the records say. */
      async function page(): Promise<void> {
        // The records are given only once the page exists: its own creation settles too.
        reads.given = null;
        await current?.destroy();
        current = undefined;
        await boot(dialect);
        const created = (await app().nextly.create({
          collection: "pages",
          locale: "en",
          data: { title: "About us", body: "We make things." },
        })) as unknown as { item: { id: string } };
        document = {
          scopeKind: "collection",
          scopeSlug: "pages",
          entryId: created.item.id,
        };
        reads.given = [
          {
            locale: "ur",
            fieldPath: "title",
            sourceLocale: "en",
            actorKind: "user",
            actorId: "tara",
          },
          {
            locale: "ur",
            fieldPath: "body",
            sourceLocale: "fr",
            actorKind: "user",
            actorId: "finn",
          },
        ];
        reads.records = 0;
      }

      const settle = (locale: string) =>
        settleTranslationNoticesAfterCommit({
          document,
          locale,
          changedBy: { type: "user", id: "pat" },
        });

      it("settles a change made alone at once", async () => {
        await page();
        await settle("en");
        expect(await told()).toEqual(["tara"]);
        expect(reads.records).toBe(1);
      });

      it("settles the changes gathered outside any transaction in one pass", async () => {
        await page();
        await settleTogether(async () => {
          await settle("en");
          await settle("fr");
        });
        expect(await told()).toEqual(["finn", "tara"]);
        expect(reads.records).toBe(1);
      });

      it("settles the changes of one transaction in one pass once it commits", async () => {
        await page();
        await settleTogether(() =>
          app().adapter.transaction(async () => {
            await settle("en");
            await settle("fr");
            // Nothing is settled while the transaction is open.
            expect(reads.records).toBe(0);
          })
        );
        expect(await told()).toEqual(["finn", "tara"]);
        expect(reads.records).toBe(1);
      });

      it("leaves out a change whose savepoint rolled back, and keeps one whose savepoint committed", async () => {
        await page();
        // Where the dialect has no savepoints (MySQL), a nested part joins its transaction flat,
        // and its failure dooms the whole: nothing of it commits, so nobody is told.
        const savepoints = app().adapter.getCapabilities().supportsSavepoints;
        const gathered = settleTogether(() =>
          app().adapter.transaction(async () => {
            await settle("en");
            await app()
              .adapter.transaction(async () => {
                await settle("fr");
                throw new Error("the French part is undone");
              })
              .catch(() => undefined);
          })
        );
        if (savepoints) {
          await gathered;
          expect(await told()).toEqual(["tara"]);
          expect(reads.records).toBe(1);
        } else {
          await expect(gathered).rejects.toThrow("the French part is undone");
          expect(await told()).toEqual([]);
          expect(reads.records).toBe(0);
        }

        await page();
        await settleTogether(() =>
          app().adapter.transaction(async () => {
            await settle("en");
            await app().adapter.transaction(async () => {
              await settle("fr");
            });
          })
        );
        expect(await told()).toEqual(["finn", "tara"]);
        expect(reads.records).toBe(1);
      });

      it("tells nobody when the transaction around the changes rolls back", async () => {
        await page();
        const undone = new Error("the whole change is undone");
        await expect(
          settleTogether(() =>
            app().adapter.transaction(async () => {
              await settle("en");
              await settle("fr");
              throw undone;
            })
          )
        ).rejects.toThrow(undone.message);
        expect(await told()).toEqual([]);
        expect(reads.records).toBe(0);
      });

      it("gathers inside a transaction, settling once the transaction commits and never when it rolls back", async () => {
        await page();
        await app().adapter.transaction(() =>
          settleTogether(async () => {
            await settle("en");
            await settle("fr");
          })
        );
        expect(await told()).toEqual(["finn", "tara"]);
        expect(reads.records).toBe(1);

        await page();
        await app()
          .adapter.transaction(async () => {
            await settleTogether(async () => {
              await settle("en");
              await settle("fr");
            });
            throw new Error("undone after the gathering");
          })
          .catch(() => undefined);
        expect(await told()).toEqual([]);
        expect(reads.records).toBe(0);
      });

      it("settles what committed though the work fails afterwards, and hands its error back unchanged", async () => {
        await page();
        const afterHook = new Error("an after-hook failed");
        await expect(
          settleTogether(async () => {
            await app().adapter.transaction(async () => {
              await settle("en");
            });
            throw afterHook;
          })
        ).rejects.toBe(afterHook);
        expect(await told()).toEqual(["tara"]);
      });

      it("settles a change that joined in time but committed after the gathering settled, once it commits", async () => {
        await page();
        let frenchCommits: (() => unknown) | undefined;
        await settleTogether(async () => {
          await settle("en");
          // The French joins the gathering now, and its commit is held back past the pass.
          gate.holdNext = 1;
          await settle("fr");
          frenchCommits = gate.held.pop();
        });
        // The gathering's pass has run, with only the English committed.
        expect(await told()).toEqual(["tara"]);
        expect(reads.records).toBe(1);

        await frenchCommits?.();

        // The French, committed now, is settled on its own pass.
        expect(await told()).toEqual(["finn", "tara"]);
        expect(reads.records).toBe(2);
      });

      it("names the changed language that is news to a translator, not one they were told of before", async () => {
        await page();
        // Tara's Urdu title is made from the English, her body from the French.
        reads.given = [
          {
            locale: "ur",
            fieldPath: "title",
            sourceLocale: "en",
            actorKind: "user",
            actorId: "tara",
          },
          {
            locale: "ur",
            fieldPath: "body",
            sourceLocale: "fr",
            actorKind: "user",
            actorId: "tara",
          },
        ];
        // Told of the English first.
        await settleTogether(async () => {
          await settle("en");
        });
        expect(await sourcesTold()).toEqual(["en"]);

        // Then both languages settle together: the English says nothing new to her, the French
        // does, so her item names the French though the English comes first in the site's order.
        await settleTogether(async () => {
          await settle("en");
          await settle("fr");
        });
        expect(await sourcesTold()).toEqual(["fr"]);
      });

      it("settles a change made after the gathering closed on its own, not with the gathering", async () => {
        await page();
        let startFrench: (() => void) | undefined;
        const frenchStarts = new Promise<void>(resolve => {
          startFrench = resolve;
        });
        let later: Promise<void> | undefined;
        await settleTogether(async () => {
          await settle("en");
          // Started by the change and not waited for: it makes its change only once told to.
          later = (async () => {
            await frenchStarts;
            await settle("fr");
          })();
          // The gathering's own pass is held back, so it is still pending when the French comes.
          gate.holdNext = 1;
        });
        const gatheringPass = gate.held.pop();

        startFrench?.();
        await later;

        // The French did not join the closed gathering: it was settled on its own, at once.
        expect(await told()).toEqual(["finn"]);
        await gatheringPass?.();
        expect(await told()).toEqual(["finn", "tara"]);
      });
    });

    describe("through the publishes of every language", () => {
      /** Each translator writes their language of the document, from the English as it is. */
      async function translate(
        write: (
          locale: string,
          data: Record<string, unknown>,
          userId: string
        ) => Promise<void>,
        field: string
      ): Promise<void> {
        for (const [locale, userId] of Object.entries(TRANSLATORS)) {
          await write(locale, { [field]: `${field} in ${locale}` }, userId);
        }
      }

      /** The reads one settlement made, counted from now until `publish` has returned. */
      async function readsOf(publish: () => Promise<unknown>) {
        reads.records = 0;
        reads.overviews = 0;
        const sources = countSourceReads();
        await publish();
        return {
          records: reads.records,
          overviews: reads.overviews,
          sources: sources(),
        };
      }

      /**
       * One pass: the records and the source values read once, and the overview once for telling
       * and at most once more for marking read, whatever the number of languages.
       */
      function expectOnePass(counted: {
        records: number;
        overviews: number;
        sources: number;
      }): void {
        expect(counted.records).toBe(1);
        expect(counted.sources).toBe(1);
        expect(counted.overviews).toBeGreaterThanOrEqual(1);
        expect(counted.overviews).toBeLessThanOrEqual(2);
      }

      it("reads once for a collection entry published in every language for the first time", async () => {
        await boot(dialect);
        const created = (await app().nextly.create({
          collection: "articles",
          locale: "en",
          data: { title: "About us", body: "We make things.", status: "draft" },
        })) as unknown as { item: { id: string } };
        const id = created.item.id;
        const write = (
          locale: string,
          data: Record<string, unknown>,
          userId: string
        ) => save("articles", id, locale, data, userId);
        await translate(write, "title");
        await write("en", { title: "About us, again" }, "pat");

        const counted = await readsOf(() => publishArticle(id));

        expect(await told()).toEqual(Object.values(TRANSLATORS).sort());
        expectOnePass(counted);
      });

      it("reads once for a collection entry whose pending edits in every language the publish promotes", async () => {
        await boot(dialect);
        const created = (await app().nextly.create({
          collection: "articles",
          locale: "en",
          data: { title: "About us", body: "We make things.", status: "draft" },
        })) as unknown as { item: { id: string } };
        const id = created.item.id;
        const write = (
          locale: string,
          data: Record<string, unknown>,
          userId: string
        ) => save("articles", id, locale, data, userId);
        await translate(write, "title");
        await publishArticle(id);
        // Status-less saves of a published entry, each held as a pending edit of its language.
        await translate(write, "body");
        await write(
          "en",
          { title: "About us, again", body: "We make better things." },
          "pat"
        );
        // Held, not live: every language still reads as published before.
        expect(await liveArticle(id, "en", "body")).toBe("We make things.");
        for (const locale of Object.keys(TRANSLATORS)) {
          expect(await liveArticle(id, locale, "body")).not.toBe(
            `body in ${locale}`
          );
        }

        const counted = await readsOf(() => publishArticle(id));

        // Promoted: live now.
        expect(await liveArticle(id, "en", "body")).toBe(
          "We make better things."
        );
        for (const locale of Object.keys(TRANSLATORS)) {
          expect(await liveArticle(id, locale, "body")).toBe(
            `body in ${locale}`
          );
        }
        expect(await told()).toEqual(Object.values(TRANSLATORS).sort());
        expectOnePass(counted);
      });

      it("reads once for a Single published in every language for the first time", async () => {
        await boot(dialect);
        await saveNotice("en", { tagline: "Hello", body: "Welcome." }, "pat");
        await translate(saveNotice, "tagline");
        await saveNotice("en", { tagline: "Hello there" }, "pat");

        const counted = await readsOf(() => publishNotice());

        expect(await told()).toEqual(Object.values(TRANSLATORS).sort());
        expectOnePass(counted);
      });

      it("reads once for a Single whose pending edits in every language the publish promotes", async () => {
        await boot(dialect);
        await saveNotice("en", { tagline: "Hello", body: "Welcome." }, "pat");
        await translate(saveNotice, "tagline");
        await publishNotice();
        await translate(saveNotice, "body");
        await saveNotice(
          "en",
          { tagline: "Hello there", body: "Welcome again." },
          "pat"
        );
        // Held, not live: every language still reads as published before.
        expect(await liveNotice("en", "body")).toBe("Welcome.");
        for (const locale of Object.keys(TRANSLATORS)) {
          expect(await liveNotice(locale, "body")).not.toBe(
            `body in ${locale}`
          );
        }

        const counted = await readsOf(() => publishNotice());

        // Promoted: live now.
        expect(await liveNotice("en", "body")).toBe("Welcome again.");
        for (const locale of Object.keys(TRANSLATORS)) {
          expect(await liveNotice(locale, "body")).toBe(`body in ${locale}`);
        }
        expect(await told()).toEqual(Object.values(TRANSLATORS).sort());
        expectOnePass(counted);
      });
    });
  }
);
