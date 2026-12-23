/**
 * A review of a translation that writes no text of it is recorded: a
 * suggestion dismissed, and a translation kept as it is after its source
 * changed. Accepting a suggestion is a save of the text, recorded as one.
 *
 * Each through the route a person uses, as the admin sends it. Each writes
 * one row on the document, in the language reviewed, in the review's own
 * transaction: who reviewed it, the field by NAME and which review it was,
 * never a text. The row is the document's, so it is shown to a reader of the
 * document and not to a reader of the log alone. The probe that holds every
 * operation to its row runs both, judging each by the tables it changed.
 */
// Set before the harness boots (env validation reads it once).
process.env.NEXTLY_SECRET =
  process.env.NEXTLY_SECRET ??
  "test-secret-must-be-at-least-32-characters-long!!";

import { afterEach, describe, expect, it, vi } from "vitest";

import { userWhoMay } from "../../../../__tests__/fixtures/permission-holders";
import { probeOperations } from "../../../../__tests__/helpers/operation-records-probe";
import { defineCollection, text } from "../../../../config";
import {
  createTestNextly,
  getConfiguredTestDialects,
  type TestDialect,
  type TestNextly,
} from "../../../../plugins/test-nextly";
import { createDynamicHandlers } from "../../../../routeHandler";
import { TRANSLATION_SUGGESTIONS_TABLE } from "../../../../schemas/translation-suggestions";
import type { CollectionsHandler } from "../../../../services/collections-handler";
import {
  readerOf,
  session,
} from "../../../audit/__tests__/activity-log-viewers";
import {
  makeUser,
  sessionCookie,
} from "../../../audit/__tests__/security-rows-fixture";
import {
  resolveActivityViewer,
  visibleActivityRows,
  type ActivityLogRow,
} from "../../../audit/activity-log-access";
import { activityRowKindReading } from "../../../audit/kind-readings";
import { valueFingerprint } from "../../provenance/value-fingerprint";
import type { DocumentCaller, TranslatedDocument } from "../document-access";
import { submitSuggestion } from "../suggestions";
import { fieldUnit } from "../unit-address";

// Each test boots its own site, which on MySQL alone takes most of the default 30 seconds.
vi.setConfig({ testTimeout: 90_000, hookTimeout: 90_000 });

let t: TestNextly | undefined;
afterEach(async () => {
  await t?.destroy();
  t = undefined;
});

const POSTS = "posts";
const TRUSTED: DocumentCaller = { overrideAccess: true };
/**
 * What no row may hold: a text suggested or translated. A phrase with a space
 * in it, which no id, hash or token a row carries can hold: a marker of hex
 * digits alone ("6d1f") was found inside a person's random id, and failed the
 * test for a row that held no text at all.
 */
const MARKER = /texto privado/;

async function boot(dialect: TestDialect): Promise<{
  t: TestNextly;
  admin: string;
  post: TranslatedDocument & { kind: "collection" };
}> {
  t = await createTestNextly({
    ...(dialect === "sqlite" ? {} : { dialect }),
    localization: { locales: ["en", "es"], defaultLocale: "en" },
    collections: [
      defineCollection({
        slug: POSTS,
        localized: true,
        fields: [text({ name: "title", localized: true })],
      }),
    ],
  });
  const admin = await makeUser(t, "admin@example.com");
  const created = (await t.nextly.create({
    collection: POSTS,
    locale: "en",
    data: { title: "Hi" },
  } as never)) as unknown as { item: { id: string } };
  const post = {
    kind: "collection" as const,
    slug: POSTS,
    id: created.item.id,
  };
  await save(post, "es", { title: "Hola texto privado" });
  return { t, admin, post };
}

/** A save of the document in `locale` by trusted code, recorded as nobody's. */
async function save(
  document: TranslatedDocument & { kind: "collection" },
  locale: string,
  data: Record<string, unknown>
): Promise<void> {
  const result = await (
    t!.getService("collectionsHandler") as unknown as CollectionsHandler
  ).updateEntry(
    {
      collectionName: document.slug,
      entryId: document.id,
      overrideAccess: true,
      locale,
    },
    { ...data, _overwrite: true }
  );
  if (!result.success) throw new Error(`save refused: ${result.message}`);
}

/** A Spanish title suggested by a machine, made from the English `from`. */
function suggest(document: TranslatedDocument, from: string): Promise<string> {
  return submitSuggestion(document, TRUSTED, {
    locale: "es",
    address: fieldUnit("title"),
    value: "Buenas texto privado",
    origin: "machine",
    engine: "e1",
    sourceLocale: "en",
    sourceFingerprint: valueFingerprint(from),
  });
}

/** A POST to the document's route, as `userId`'s session sends it; its status. */
async function postAnswering(
  userId: string,
  path: string[],
  body: unknown
): Promise<number> {
  const response = await createDynamicHandlers().POST(
    new Request(`http://localhost/api/${path.join("/")}`, {
      method: "POST",
      headers: {
        cookie: await sessionCookie(userId),
        origin: "http://localhost",
        "content-type": "application/json",
      },
      body: JSON.stringify(body),
    }),
    { params: Promise.resolve({ params: path }) }
  );
  await response.text();
  return response.status;
}

/** A POST to the document's route, which must answer 200. */
async function post(
  userId: string,
  path: string[],
  body: unknown
): Promise<void> {
  expect(await postAnswering(userId, path, body)).toBe(200);
}

const entryPath = (document: TranslatedDocument & { kind: "collection" }) => [
  "collections",
  document.slug,
  "entries",
  document.id,
];

/** The review rows of `document`, decoded. */
async function reviewRows(
  document: TranslatedDocument & { kind: "collection" }
): Promise<Array<Record<string, unknown>>> {
  const rows = await t!.adapter.select<Record<string, unknown>>(
    "activity_log",
    {
      where: {
        and: [
          { column: "collection", op: "=", value: document.slug },
          { column: "entryId", op: "=", value: document.id },
        ],
      },
    }
  );
  return rows
    .map(row => ({
      ...row,
      metadata:
        typeof row.metadata === "string"
          ? (JSON.parse(row.metadata) as Record<string, unknown>)
          : row.metadata,
    }))
    .filter(
      row =>
        typeof (row.metadata as { translation?: unknown } | null)
          ?.translation === "string"
    );
}

describe.each(getConfiguredTestDialects())(
  "a translation's review is recorded (%s)",
  dialect => {
    it("records a suggestion dismissed and a translation kept as it is, by field name, in the language reviewed", async () => {
      const { t: site, admin, post: document } = await boot(dialect);
      const suggestion = await suggest(document, "Hi");
      await post(
        admin,
        [...entryPath(document), "suggestions", suggestion, "dismiss"],
        { locale: "es" }
      );
      // The source moves on; the Spanish is kept as it is.
      await save(document, "en", { title: "Hello" });
      await post(admin, [...entryPath(document), "keep-current"], {
        locale: "es",
        field: "title",
        valueFingerprint: valueFingerprint("Hola texto privado"),
        sourceFingerprint: valueFingerprint("Hello"),
      });

      const rows = await reviewRows(document);
      expect(
        rows
          .map(row => [
            row.action,
            row.userId,
            row.subjectKind,
            row.locale,
            row.metadata,
          ])
          .sort((a, b) => JSON.stringify(a).localeCompare(JSON.stringify(b)))
      ).toEqual([
        [
          "update",
          admin,
          "collection",
          "es",
          { changedFields: ["title"], translation: "kept-as-is" },
        ],
        [
          "update",
          admin,
          "collection",
          "es",
          { changedFields: ["title"], translation: "suggestion-dismissed" },
        ],
      ]);
      expect(JSON.stringify(rows)).not.toMatch(MARKER);
      for (const row of rows) {
        expect(activityRowKindReading(row as never).type).toBe("content");
      }

      // Shown to a reader of the posts, as the document's other rows are.
      const reviews: ActivityLogRow[] = rows.map(row => ({
        source: "activity",
        row,
      }));
      const shownTo = async (userId: string) =>
        (
          await visibleActivityRows(
            reviews,
            await resolveActivityViewer(session(userId), readerOf(userId))
          )
        ).rows.length;
      const postsReader = await userWhoMay(site, "posts-reader", "read", [
        "activity-log",
        POSTS,
      ]);
      const logOnly = await userWhoMay(site, "log-reader", "read", [
        "activity-log",
      ]);
      expect(await shownTo(postsReader)).toBe(2);
      expect(await shownTo(logOnly)).toBe(0);
    });

    // A review commits with its row or not at all: a row the database
    // refuses fails the review, and the suggestion stays to be reviewed.
    it("fails a review whose row the database refuses, keeping the suggestion", async () => {
      const { t: site, admin, post: document } = await boot(dialect);
      const suggestion = await suggest(document, "Hi");
      const before = await site.adapter.select(TRANSLATION_SUGGESTIONS_TABLE);
      await site.adapter.executeQuery(
        "ALTER TABLE activity_log RENAME TO activity_log_away"
      );
      let status: number;
      try {
        status = await postAnswering(
          admin,
          [...entryPath(document), "suggestions", suggestion, "dismiss"],
          { locale: "es" }
        );
      } finally {
        await site.adapter.executeQuery(
          "ALTER TABLE activity_log_away RENAME TO activity_log"
        );
      }
      expect(status).toBe(500);
      expect(await site.adapter.select(TRANSLATION_SUGGESTIONS_TABLE)).toEqual(
        before
      );
    });

    // Through the Direct API as through REST: a call naming a user is that
    // person's review.
    it("records a suggestion dismissed through the Direct API as the user the call names", async () => {
      const { t: site, admin, post: document } = await boot(dialect);
      const suggestion = await suggest(document, "Hi");
      await (
        site.nextly as unknown as {
          translations: { dismissSuggestion(args: unknown): Promise<unknown> };
        }
      ).translations.dismissSuggestion({
        collection: POSTS,
        id: document.id,
        suggestionId: suggestion,
        locale: "es",
        user: { id: admin },
      });
      const rows = await reviewRows(document);
      expect(rows.map(row => [row.userId, row.metadata])).toEqual([
        [
          admin,
          { changedFields: ["title"], translation: "suggestion-dismissed" },
        ],
      ]);
    });

    it("holds both reviews to a row by the tables they change, through the probe", async () => {
      const { t: site, admin, post: document } = await boot(dialect);
      let suggestion = "";
      const { observations, findings } = await probeOperations(site, [
        {
          name: "collections.dismissEntrySuggestion",
          declared: {
            records: [POSTS],
            withFacts: { translation: "suggestion-dismissed" },
          },
          prepare: async () => {
            suggestion = await suggest(document, "Hi");
          },
          run: () =>
            post(
              admin,
              [...entryPath(document), "suggestions", suggestion, "dismiss"],
              { locale: "es" }
            ),
        },
        {
          name: "collections.keepEntryTranslation",
          declared: {
            records: [POSTS],
            withFacts: { translation: "kept-as-is" },
          },
          prepare: () => save(document, "en", { title: "Hello" }),
          run: () =>
            post(admin, [...entryPath(document), "keep-current"], {
              locale: "es",
              field: "title",
              valueFingerprint: valueFingerprint("Hola texto privado"),
              sourceFingerprint: valueFingerprint("Hello"),
            }),
        },
      ]);
      // Each changed a table, so each was judged, and each wrote its row.
      for (const seen of observations) {
        expect(seen.changedTables.length, seen.name).toBeGreaterThan(0);
      }
      expect(findings).toEqual([]);
    });
  }
);
