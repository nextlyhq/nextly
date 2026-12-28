/**
 * A write that changes more than one language asks its rule once in each
 * language it changes, and goes ahead only where every answer allows it.
 *
 * A delete removes every language an entry holds, so its delete rule is asked
 * in each of them: a rule refusing German refuses deleting an entry with
 * German content, and still lets an entry with none be deleted. A rule
 * answering a filter in each language deletes only an entry each of those
 * filters matches. An update by query writes the default language, so its
 * update rule is asked in that language. Asked the same way through the
 * Direct API, the entry services and REST.
 *
 * @module domains/collections/__tests__/every-language-writes-ask-each-language.integration.test
 */
process.env.NEXTLY_SECRET =
  process.env.NEXTLY_SECRET ??
  "test-secret-must-be-at-least-32-characters-long!!";

import { afterEach, describe, expect, it, vi } from "vitest";

import {
  grantTo,
  userWhoMay,
} from "../../../__tests__/fixtures/permission-holders";
import { clearRuleFilterReports } from "../../../auth/access/rule-answer";
import { apiKeyScope } from "../../../auth/authenticated-scope";
import { runWithCallerScope } from "../../../auth/caller-scope";
import { buildClaims } from "../../../auth/jwt/claims";
import { signAccessToken } from "../../../auth/jwt/sign";
import { resetSessionStandingForTests } from "../../../auth/session/session-standing";
import { defineCollection, text } from "../../../config";
import { forgetCompanionReadiness } from "../../i18n/runtime/companion-readiness";
import { NextlyError } from "../../../errors/nextly-error";
import {
  createTestNextly,
  getConfiguredTestDialects,
  type TestDialect,
  type TestNextly,
} from "../../../plugins/test-nextly";
import { createDynamicHandlers } from "../../../routeHandler";
import type { CollectionEntryService } from "../../../services/collections/collection-entry-service";
import type { AccessControlContext } from "../../../shared/types/access";
import { grantsNamed } from "../../../auth/__tests__/helpers/grants-named";

// Integration files share fixed system-table names, so this file keeps its
// own slugs.
// Delete and update rules refusing German.
const NOT_GERMAN = "eachlang_not_german";
// Delete and update rules refusing English, the default language.
const NOT_ENGLISH = "eachlang_not_english";
// Rules allowing every language: the control.
const ANY_LANGUAGE = "eachlang_any_language";
// A delete rule answering "only the caller's own" in each language, over a
// translated `owner`.
const OWN = "eachlang_own";
// Refusing German, on a collection whose edits are held as working drafts.
const DRAFTED = "eachlang_drafted";
// The same, refusing French, a language the site no longer configures.
const DRAFTED_NOT_FRENCH = "eachlang_drafted_not_french";
// Refusing German, on entries only their owner may read.
const HIDDEN = "eachlang_hidden";
// A delete rule that reads the whole set of languages it is told.
const BOTH_TOLD = "eachlang_both_told";

const AUTHOR = "eachlang-author";
const OTHER = "eachlang-other";
const LANGUAGES = { locales: ["en", "de"], defaultLocale: "en" };
const SLUGS = [
  NOT_GERMAN,
  NOT_ENGLISH,
  ANY_LANGUAGE,
  OWN,
  DRAFTED,
  DRAFTED_NOT_FRENCH,
  HIDDEN,
  BOTH_TOLD,
];

let current: TestNextly | undefined;
afterEach(async () => {
  resetSessionStandingForTests();
  await current?.destroy();
  current = undefined;
  clearRuleFilterReports();
});

const notIn =
  (refused: string) =>
  (context: AccessControlContext): boolean =>
    context.locale !== refused;

async function boot(dialect: TestDialect): Promise<TestNextly> {
  // `owner` is translated, so an entry can be the author's in one language
  // and another's in the other.
  const fields = [text({ name: "title" }), text({ name: "owner" })];
  const collection = (
    slug: string,
    rule: (context: AccessControlContext) => boolean
  ) =>
    defineCollection({
      slug,
      localized: true,
      access: { read: () => true, update: rule, delete: rule },
      fields,
    });
  current = await createTestNextly({
    dialect,
    localization: LANGUAGES,
    collections: [
      collection(NOT_GERMAN, notIn("de")),
      collection(NOT_ENGLISH, notIn("en")),
      collection(ANY_LANGUAGE, () => true),
      collection(
        BOTH_TOLD,
        (context: AccessControlContext) => (context.locales ?? []).length === 2
      ),
      defineCollection({
        slug: DRAFTED,
        localized: true,
        status: true,
        versions: { drafts: true },
        access: {
          read: () => true,
          update: () => true,
          delete: notIn("de"),
        },
        fields,
      }),
      defineCollection({
        slug: DRAFTED_NOT_FRENCH,
        localized: true,
        status: true,
        versions: { drafts: true },
        access: {
          read: () => true,
          update: () => true,
          delete: notIn("fr"),
        },
        fields,
      }),
      defineCollection({
        slug: HIDDEN,
        localized: true,
        access: {
          read: ({ user }) => ({ owner: { equals: user?.id ?? "" } }),
          update: () => true,
          delete: notIn("de"),
        },
        fields,
      }),
      defineCollection({
        slug: OWN,
        localized: true,
        access: {
          read: () => true,
          update: ({ user }) => ({ owner: { equals: user?.id ?? "" } }),
          delete: ({ user }) => ({ owner: { equals: user?.id ?? "" } }),
        },
        fields,
      }),
    ],
  });
  await userWhoMay(current, AUTHOR, "read", SLUGS);
  await grantTo(current, AUTHOR, "update", SLUGS);
  await grantTo(current, AUTHOR, "delete", SLUGS);
  return current;
}

/**
 * An entry of `collection` with an English row and, where `german` names its
 * owner, a German one; its id.
 */
async function entryIn(
  t: TestNextly,
  collection: string,
  title: string,
  german?: { owner: string }
): Promise<string> {
  const made = await t.nextly.create({
    collection,
    data: { title, owner: AUTHOR },
  });
  const id = String(made.item.id);
  if (german) {
    await t.nextly.update({
      collection,
      id,
      locale: "de",
      data: { title: `${title} de`, owner: german.owner, _overwrite: true },
    } as never);
  }
  return id;
}

/** An entry with German content, and one with English alone. */
async function seed(t: TestNextly, collection: string) {
  return {
    withGerman: await entryIn(t, collection, "both", { owner: AUTHOR }),
    englishOnly: await entryIn(t, collection, "english"),
  };
}

const asAuthor = { overrideAccess: false, user: { id: AUTHOR } } as const;

const entriesOf = (t: TestNextly) =>
  t
    .getService("collectionsHandler")
    .getEntryService() as CollectionEntryService;

async function stillThere(
  t: TestNextly,
  collection: string,
  id: string
): Promise<boolean> {
  const found = await t.nextly.find({
    collection,
    where: { id: { equals: id } },
  });
  return found.items.length === 1;
}

/** Each of `ids` still stored, in order. */
const remaining = (t: TestNextly, collection: string, ids: string[]) =>
  Promise.all(ids.map(id => stillThere(t, collection, id)));

/**
 * Whether a Direct API call was refused as a caller who may read the entry
 * is refused (403), as opposed to succeeding. Any other failure is thrown,
 * so a write that broke is never read as one refused.
 */
async function refused(call: () => Promise<unknown>): Promise<boolean> {
  try {
    await call();
    return false;
  } catch (error) {
    if (NextlyError.is(error) && error.statusCode === 403) return true;
    throw error;
  }
}

/** The status of a REST request the author signs. */
async function rest(
  method: "PATCH" | "POST" | "DELETE",
  path: string[],
  body?: unknown
): Promise<number> {
  const token = await signAccessToken(
    buildClaims({
      userId: AUTHOR,
      email: `${AUTHOR}@example.test`,
      name: AUTHOR,
      image: null,
      roleIds: [],
      sessionEpoch: 0,
    }),
    process.env.NEXTLY_SECRET!
  );
  const handlers = createDynamicHandlers() as unknown as Record<
    string,
    (request: Request, context: unknown) => Promise<Response>
  >;
  const res = await handlers[method]!(
    new Request(`http://localhost/api/${path.join("/")}`, {
      method,
      headers: {
        cookie: `nextly_session=${token}`,
        origin: "http://localhost",
        "content-type": "application/json",
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    }),
    { params: Promise.resolve({ params: path }) }
  );
  return res.status;
}

const entries = (collection: string) => ["collections", collection, "entries"];

// Each language's rule is asked, and each filter matched, in SQL on each
// database this run reaches.
describe.each(getConfiguredTestDialects())(
  "a write changing every language, asked in each (%s)",
  (dialect: TestDialect) => {
    describe("a delete by id", () => {
      it("refuses deleting an entry with German content under a rule refusing German, and deletes one with none", async () => {
        const t = await boot(dialect);
        const { withGerman, englishOnly } = await seed(t, NOT_GERMAN);

        expect(
          await refused(() =>
            t.nextly.delete({
              collection: NOT_GERMAN,
              id: withGerman,
              ...asAuthor,
            })
          )
        ).toBe(true);
        expect(
          await refused(() =>
            t.nextly.delete({
              collection: NOT_GERMAN,
              id: englishOnly,
              ...asAuthor,
            })
          )
        ).toBe(false);
        expect(
          await remaining(t, NOT_GERMAN, [withGerman, englishOnly])
        ).toEqual([true, false]);
      });

      it("deletes an entry with German content under a rule allowing every language", async () => {
        const t = await boot(dialect);
        const { withGerman } = await seed(t, ANY_LANGUAGE);

        await t.nextly.delete({
          collection: ANY_LANGUAGE,
          id: withGerman,
          ...asAuthor,
        });

        expect(await stillThere(t, ANY_LANGUAGE, withGerman)).toBe(false);
      });

      it("deletes only an entry each language's filter matches", async () => {
        const t = await boot(dialect);
        const ownInBoth = await entryIn(t, OWN, "both", { owner: AUTHOR });
        const ownInEnglishOnly = await entryIn(t, OWN, "mixed", {
          owner: OTHER,
        });

        expect(
          await refused(() =>
            t.nextly.delete({
              collection: OWN,
              id: ownInEnglishOnly,
              ...asAuthor,
            })
          )
        ).toBe(true);
        await t.nextly.delete({ collection: OWN, id: ownInBoth, ...asAuthor });

        expect(await remaining(t, OWN, [ownInBoth, ownInEnglishOnly])).toEqual([
          false,
          true,
        ]);
      });

      it("answers a REST delete as the rule does in each language", async () => {
        const t = await boot(dialect);
        const { withGerman, englishOnly } = await seed(t, NOT_GERMAN);

        expect(await rest("DELETE", [...entries(NOT_GERMAN), withGerman])).toBe(
          403
        );
        expect(
          await rest("DELETE", [...entries(NOT_GERMAN), englishOnly])
        ).toBe(200);
        expect(
          await remaining(t, NOT_GERMAN, [withGerman, englishOnly])
        ).toEqual([true, false]);
      });
    });

    describe("a caller who may not delete", () => {
      /** Makes the pending rows unreadable, so a read of them before the gate fails the delete. */
      function versionsUnreadable(t: TestNextly): void {
        const select = t.adapter.select.bind(t.adapter);
        vi.spyOn(t.adapter, "select").mockImplementation(((
          table: string,
          ...rest: unknown[]
        ) =>
          table === "nextly_versions"
            ? Promise.reject(new Error("versions unreadable"))
            : (select as (...args: unknown[]) => unknown)(
                table,
                ...rest
              )) as never);
      }

      /** The status a refused Direct API call answers, the error's own. */
      async function statusOf(call: () => Promise<unknown>): Promise<number> {
        try {
          await call();
          return 200;
        } catch (error) {
          if (NextlyError.is(error)) return error.statusCode;
          throw error;
        }
      }

      it("is refused by a key's own scope before the entry's languages are read", async () => {
        const t = await boot(dialect);
        const { withGerman } = await seed(t, ANY_LANGUAGE);
        versionsUnreadable(t);

        // The author holds delete; the key they made holds read alone.
        const status = await statusOf(() =>
          entriesOf(t)
            .deleteEntry({
              collectionName: ANY_LANGUAGE,
              entryId: withGerman,
              user: { id: AUTHOR },
              overrideAccess: false,
              authenticatedScope: {
                actorType: "apiKey",
                permissions: [`read-${ANY_LANGUAGE}`],
                grants: grantsNamed([`read-${ANY_LANGUAGE}`]),
              },
            } as never)
            .then(result => {
              const { statusCode } = result as { statusCode?: number };
              if (statusCode && statusCode >= 400) {
                throw new NextlyError({
                  code: "FORBIDDEN",
                  statusCode,
                  publicMessage: "refused",
                } as never);
              }
            })
        );

        expect(status).toBe(403);
        vi.restoreAllMocks();
        expect(await stillThere(t, ANY_LANGUAGE, withGerman)).toBe(true);
      });

      it("is refused by the key its request authenticated before its row is locked", async () => {
        const t = await boot(dialect);
        const { withGerman } = await seed(t, ANY_LANGUAGE);
        // The author holds delete; the key the request authenticated holds
        // read alone, and the gate judges the key.
        const readKey = apiKeyScope([
          {
            slug: `read-${ANY_LANGUAGE}`,
            action: "read",
            resource: ANY_LANGUAGE,
          },
        ]);
        const touched = { locks: 0, pendingReads: 0 };

        const status = await runWithCallerScope(readKey, () =>
          t.adapter.transaction(async tx => {
            const lockRow = tx.lockRow.bind(tx);
            tx.lockRow = async (...args: Parameters<typeof lockRow>) => {
              touched.locks++;
              return lockRow(...args);
            };
            const select = tx.select.bind(tx);
            tx.select = ((table: string, ...rest: unknown[]) => {
              if (table === "nextly_versions") touched.pendingReads++;
              return (select as (...args: unknown[]) => unknown)(
                table,
                ...rest
              );
            }) as typeof tx.select;
            const result = await entriesOf(t).deleteEntryInTransaction(tx, {
              collectionName: ANY_LANGUAGE,
              entryId: withGerman,
              user: { id: AUTHOR },
              overrideAccess: false,
            } as never);
            return (result as { statusCode?: number }).statusCode;
          })
        );

        expect(status).toBe(403);
        expect(touched).toEqual({ locks: 0, pendingReads: 0 });
        expect(await stillThere(t, ANY_LANGUAGE, withGerman)).toBe(true);
      });

      it("is refused by the key it names before its row is locked", async () => {
        const t = await boot(dialect);
        const { withGerman } = await seed(t, ANY_LANGUAGE);
        const readKey = apiKeyScope([
          {
            slug: `read-${ANY_LANGUAGE}`,
            action: "read",
            resource: ANY_LANGUAGE,
          },
        ]);
        let locks = 0;

        const status = await t.adapter.transaction(async tx => {
          const lockRow = tx.lockRow.bind(tx);
          tx.lockRow = async (...args: Parameters<typeof lockRow>) => {
            locks++;
            return lockRow(...args);
          };
          const result = await entriesOf(t).deleteEntryInTransaction(tx, {
            collectionName: ANY_LANGUAGE,
            entryId: withGerman,
            user: { id: AUTHOR },
            overrideAccess: false,
            authenticatedScope: readKey,
          } as never);
          return (result as { statusCode?: number }).statusCode;
        });

        expect(status).toBe(403);
        expect(locks).toBe(0);
        expect(await stillThere(t, ANY_LANGUAGE, withGerman)).toBe(true);
      });

      it("is refused by the Public role's grants before the entry's languages are read", async () => {
        const t = await boot(dialect);
        const { withGerman } = await seed(t, ANY_LANGUAGE);
        versionsUnreadable(t);

        const status = await statusOf(() =>
          t.nextly.delete({
            collection: ANY_LANGUAGE,
            id: withGerman,
            overrideAccess: false,
          })
        );

        expect([401, 403]).toContain(status);
        vi.restoreAllMocks();
        expect(await stillThere(t, ANY_LANGUAGE, withGerman)).toBe(true);
      });

      it("is refused before anything about the entry's languages is read", async () => {
        const t = await boot(dialect);
        const { withGerman } = await seed(t, ANY_LANGUAGE);
        const READER = "eachlang-reader";
        await userWhoMay(t, READER, "read", [ANY_LANGUAGE]);
        // The pending rows cannot be read: a delete that read them before its
        // gate would answer this failure rather than the refusal.
        const select = t.adapter.select.bind(t.adapter);
        vi.spyOn(t.adapter, "select").mockImplementation(((
          table: string,
          ...rest: unknown[]
        ) =>
          table === "nextly_versions"
            ? Promise.reject(new Error("versions unreadable"))
            : (select as (...args: unknown[]) => unknown)(
                table,
                ...rest
              )) as never);
        const reader = { overrideAccess: false, user: { id: READER } } as const;

        expect(
          await refused(() =>
            t.nextly.delete({
              collection: ANY_LANGUAGE,
              id: withGerman,
              ...reader,
            })
          )
        ).toBe(true);
        const batch = await entriesOf(t).deleteEntries(
          { collectionName: ANY_LANGUAGE, user: { id: READER } } as never,
          [withGerman]
        );
        expect(batch.failed).toBe(1);
        expect(JSON.stringify(batch.errors)).not.toContain(
          "versions unreadable"
        );
        vi.restoreAllMocks();
        expect(await stillThere(t, ANY_LANGUAGE, withGerman)).toBe(true);
      });

      it("is refused in a transaction by its grant, not by a translation table not yet known", async () => {
        const t = await boot(dialect);
        const { withGerman } = await seed(t, ANY_LANGUAGE);
        const READER = "eachlang-reader";
        await userWhoMay(t, READER, "read", [ANY_LANGUAGE]);
        forgetCompanionReadiness(t.adapter);

        const status = await t.adapter.transaction(tx =>
          entriesOf(t)
            .deleteEntryInTransaction(tx, {
              collectionName: ANY_LANGUAGE,
              entryId: withGerman,
              user: { id: READER },
              overrideAccess: false,
            } as never)
            .then((result: { statusCode?: number }) => result.statusCode)
        );

        expect(status).toBe(403);
        expect(await stillThere(t, ANY_LANGUAGE, withGerman)).toBe(true);
      });
    });

    describe("a rule reading the whole set of languages", () => {
      it("deletes an entry holding both languages where the rule wants both told together", async () => {
        const t = await boot(dialect);
        const { withGerman } = await seed(t, BOTH_TOLD);

        expect(
          await refused(() =>
            t.nextly.delete({
              collection: BOTH_TOLD,
              id: withGerman,
              ...asAuthor,
            })
          )
        ).toBe(false);
        expect(await stillThere(t, BOTH_TOLD, withGerman)).toBe(false);
      });
    });

    describe("what a delete removes beyond its rows, and what it tells", () => {
      it("refuses deleting an entry whose German edit is held, with no German row of its own", async () => {
        const t = await boot(dialect);
        const made = await t.nextly.create({
          collection: DRAFTED,
          data: { title: "live", owner: AUTHOR, status: "published" },
        });
        const id = String(made.item.id);
        // Held as a working draft in German: the delete would remove it.
        await t.nextly.update({
          collection: DRAFTED,
          id,
          locale: "de",
          data: { title: "entwurf", _overwrite: true },
        } as never);

        expect(
          await refused(() =>
            t.nextly.delete({ collection: DRAFTED, id, ...asAuthor })
          )
        ).toBe(true);
        expect(await stillThere(t, DRAFTED, id)).toBe(true);
      });

      it("refuses deleting an entry whose held edit is in a language the site no longer configures", async () => {
        const t = await boot(dialect);
        const made = await t.nextly.create({
          collection: DRAFTED_NOT_FRENCH,
          data: { title: "live", owner: AUTHOR, status: "published" },
        });
        const id = String(made.item.id);
        await t.nextly.update({
          collection: DRAFTED_NOT_FRENCH,
          id,
          locale: "de",
          data: { title: "entwurf", _overwrite: true },
        } as never);
        // The German held edit relabelled to a language since removed, as
        // one left behind when a locale is taken out of the config.
        await t.adapter.update(
          "nextly_versions",
          { locale: "fr" },
          {
            and: [
              { column: "scopeSlug", op: "=", value: DRAFTED_NOT_FRENCH },
              { column: "entryId", op: "=", value: id },
              { column: "locale", op: "=", value: "de" },
            ],
          }
        );

        expect(
          await refused(() =>
            t.nextly.delete({
              collection: DRAFTED_NOT_FRENCH,
              id,
              ...asAuthor,
            })
          )
        ).toBe(true);
        expect(await stillThere(t, DRAFTED_NOT_FRENCH, id)).toBe(true);
      });

      it("refuses deleting an entry with English rows alone whose recovery point is in German", async () => {
        const t = await boot(dialect);
        const id = await entryIn(t, NOT_GERMAN, "english");
        // An author's autosave of the German edit, never saved: the delete
        // would remove it with the entry.
        await t.getService("versionsService").autosave({
          ref: { scopeKind: "collection", scopeSlug: NOT_GERMAN, entryId: id },
          status: "draft",
          snapshot: { title: "entwurf" },
          locale: "de",
          createdBy: AUTHOR,
        });

        expect(
          await refused(() =>
            t.nextly.delete({ collection: NOT_GERMAN, id, ...asAuthor })
          )
        ).toBe(true);
        expect(await stillThere(t, NOT_GERMAN, id)).toBe(true);
      });

      it("answers a batch's refused entry the caller may not read as it answers a missing one", async () => {
        const t = await boot(dialect);
        const made = await t.nextly.create({
          collection: HIDDEN,
          data: { title: "theirs", owner: OTHER },
        });
        const hidden = String(made.item.id);
        await t.nextly.update({
          collection: HIDDEN,
          id: hidden,
          locale: "de",
          data: { title: "ihres", owner: OTHER, _overwrite: true },
        } as never);
        const missing = "00000000-0000-4000-8000-000000000000";

        const result = await entriesOf(t).deleteEntries(
          { collectionName: HIDDEN, user: { id: AUTHOR } } as never,
          [hidden, missing]
        );

        expect(result.failed).toBe(2);
        const [first, second] = result.errors.map(({ error }) =>
          error.replaceAll(hidden, "<id>").replaceAll(missing, "<id>")
        );
        expect(first).toBe(second);
        expect(await stillThere(t, HIDDEN, hidden)).toBe(true);
      });
    });

    describe("a delete of several entries", () => {
      it("deletes by ids only the entries no language refuses", async () => {
        const t = await boot(dialect);
        const { withGerman, englishOnly } = await seed(t, NOT_GERMAN);

        await entriesOf(t).bulkDeleteEntries({
          collectionName: NOT_GERMAN,
          ids: [withGerman, englishOnly],
          ...asAuthor,
        } as never);

        expect(
          await remaining(t, NOT_GERMAN, [withGerman, englishOnly])
        ).toEqual([true, false]);
      });

      it("deletes by ids over REST only the entries no language refuses", async () => {
        const t = await boot(dialect);
        const { withGerman, englishOnly } = await seed(t, NOT_GERMAN);

        await rest("POST", [...entries(NOT_GERMAN), "bulk-delete"], {
          ids: [withGerman, englishOnly],
        });

        expect(
          await remaining(t, NOT_GERMAN, [withGerman, englishOnly])
        ).toEqual([true, false]);
      });

      it("deletes by query only the entries no language refuses", async () => {
        const t = await boot(dialect);
        const { withGerman, englishOnly } = await seed(t, NOT_GERMAN);

        await entriesOf(t).bulkDeleteByQuery({
          collectionName: NOT_GERMAN,
          where: { title: { in: ["both", "english"] } },
          ...asAuthor,
        } as never);

        expect(
          await remaining(t, NOT_GERMAN, [withGerman, englishOnly])
        ).toEqual([true, false]);
      });

      it("deletes in a batch only the entries no language refuses", async () => {
        const t = await boot(dialect);
        const { withGerman, englishOnly } = await seed(t, NOT_GERMAN);

        await entriesOf(t).deleteEntries(
          { collectionName: NOT_GERMAN, user: { id: AUTHOR } } as never,
          [withGerman, englishOnly]
        );

        expect(
          await remaining(t, NOT_GERMAN, [withGerman, englishOnly])
        ).toEqual([true, false]);
      });

      it("deletes by query every entry under a rule allowing every language", async () => {
        const t = await boot(dialect);
        const { withGerman, englishOnly } = await seed(t, ANY_LANGUAGE);

        await entriesOf(t).bulkDeleteByQuery({
          collectionName: ANY_LANGUAGE,
          where: { title: { in: ["both", "english"] } },
          ...asAuthor,
        } as never);

        expect(
          await remaining(t, ANY_LANGUAGE, [withGerman, englishOnly])
        ).toEqual([false, false]);
      });
    });

    describe("an update by query, which writes the default language", () => {
      const where = { title: { in: ["both", "english"] } };
      const titleOf = async (t: TestNextly, collection: string, id: string) =>
        (
          (await t.nextly.findByID({ collection, id } as never)) as {
            title?: string;
          }
        ).title;

      it("is refused under a rule refusing English", async () => {
        const t = await boot(dialect);
        const { withGerman, englishOnly } = await seed(t, NOT_ENGLISH);

        expect(
          await refused(() =>
            entriesOf(t).bulkUpdateByQuery({
              collectionName: NOT_ENGLISH,
              where,
              // Refused for the rule, not for want of a version.
              data: { title: "renamed", _overwrite: true },
              ...asAuthor,
            } as never)
          )
        ).toBe(true);
        expect(await titleOf(t, NOT_ENGLISH, withGerman)).toBe("both");
        expect(await titleOf(t, NOT_ENGLISH, englishOnly)).toBe("english");
      });

      it("is refused over REST under a rule refusing English", async () => {
        const t = await boot(dialect);
        const { withGerman } = await seed(t, NOT_ENGLISH);

        await rest("PATCH", entries(NOT_ENGLISH), {
          where,
          data: { title: "renamed" },
        });

        expect(await titleOf(t, NOT_ENGLISH, withGerman)).toBe("both");
      });

      it("writes every matching entry under a rule refusing only German", async () => {
        const t = await boot(dialect);
        const { withGerman, englishOnly } = await seed(t, NOT_GERMAN);

        const result = await entriesOf(t).bulkUpdateByQuery({
          collectionName: NOT_GERMAN,
          where,
          // The language rules are under test, not versions.
          data: { title: "renamed", _overwrite: true },
          ...asAuthor,
        } as never);

        expect(result.successCount).toBe(2);
        expect(await titleOf(t, NOT_GERMAN, withGerman)).toBe("renamed");
        expect(await titleOf(t, NOT_GERMAN, englishOnly)).toBe("renamed");
      });
    });
  }
);
