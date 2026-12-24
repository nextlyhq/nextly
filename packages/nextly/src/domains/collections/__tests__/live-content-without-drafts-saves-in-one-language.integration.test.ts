/**
 * What a save of a published document does where it can hold no working draft, by how many
 * languages the site has, for entries and Singles, on every configured dialect.
 *
 * In one language nobody else is shown a value the languages share, so whoever may update the
 * document changes its live content, whatever kind of field the save sets, with or without naming
 * its status, through every way of saving. In several languages the same save is refused unless it
 * is a publish by someone who may publish, and where drafts are kept it waits as a draft: both are
 * controls here, as a check that skipped the question for everyone would pass the first part.
 *
 * Content is kept per language, as every installation keeps it. What a save did is read as a
 * visitor sees it, not only from its answer.
 */
process.env.NEXTLY_SECRET =
  process.env.NEXTLY_SECRET ??
  "test-secret-must-be-at-least-32-characters-long!!";

import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import {
  grantTo,
  userWhoMay,
} from "../../../__tests__/fixtures/permission-holders";
import { perLanguageStorageSuite } from "../../../__tests__/storage-layout";
import { buildClaims } from "../../../auth/jwt/claims";
import { signAccessToken } from "../../../auth/jwt/sign";
import {
  date,
  defineCollection,
  defineFieldGroup,
  defineSingle,
  fieldGroup,
  number,
  password,
  relationship,
  text,
} from "../../../config";
import { clearServices } from "../../../di/register";
import {
  createTestNextly,
  getConfiguredTestDialects,
  type TestDialect,
  type TestNextly,
} from "../../../plugins/test-nextly";
import { createDynamicHandlers } from "../../../routeHandler";
import type { LanguageRegistry } from "../../i18n/language-registry";
import type { LanguageSettingsService } from "../../i18n/services/language-settings-service";
import { defineWorkflow } from "../../workflows/define-workflow";
import { WITHOUT_REVIEW_KEY } from "../services/save-door-gate";

type Doc = Record<string, unknown>;

perLanguageStorageSuite();

const PEOPLE = "ld_people";
/** Draft/Published and no drafts: a save has nowhere to wait. */
const LIVE = "ld_live";
/** Drafts asked for, but no working draft can hold a password, so none is kept. */
const SEALED = "ld_sealed";
/** Drafts kept: an edit of a published entry waits for a publish. */
const DRAFTED = "ld_drafted";
/** Drafts kept, and a review to pass before anything goes live. */
const REVIEWED = "ld_reviewed";
/** Marked translated, with Draft/Published and no drafts. */
const TRANSLATED = "ld_translated";
const HOME = "ld_home";
const DRAFTED_HOME = "ld_drafted_home";

/** May read and update, and not publish. */
const EDITOR = "ld-editor";
/** May read, update and publish. */
const PUBLISHER = "ld-publisher";
/** May read alone. */
const READER = "ld-reader";

const sharedFields = () => [
  text({ name: "title" }),
  number({ name: "price" }),
  date({ name: "day" }),
  relationship({ name: "author", relationTo: PEOPLE }),
  fieldGroup({ name: "card", component: "ld-card" }),
  text({ name: "code", localized: false }),
];

/** What each document starts with, live. */
const START = {
  title: "Title",
  price: 10,
  day: "2026-01-01T00:00:00.000Z",
  code: "A",
  card: { heading: "h", size: 1 },
} as const;

const review = defineWorkflow({
  slug: "ld-review",
  label: "Review",
  stages: [
    { name: "draft", label: "Draft" },
    { name: "approved", label: "Approved", allowsPublish: true },
  ],
  steps: [
    {
      name: "approve",
      label: "Approve",
      kind: "approve",
      from: "draft",
      to: "approved",
      permission: "ld-sign-off",
      primary: true,
    },
  ],
});

interface Site {
  t: TestNextly;
  person: string;
  send: (
    who: string,
    path: string,
    body: Doc,
    method?: "PATCH" | "POST"
  ) => Promise<{ status: number; json: Doc }>;
}

async function siteIn(
  dialect: TestDialect,
  languages: readonly string[] | undefined,
  /** The database of an earlier start, for a later one over the same content. */
  adapter?: TestNextly["adapter"]
): Promise<Site> {
  const t = await createTestNextly({
    dialect,
    ...(adapter ? { adapter } : {}),
    seedPublic: true,
    ...(languages
      ? {
          localization: {
            locales: [...languages],
            defaultLocale: languages[0] ?? "en",
          },
        }
      : {}),
    fieldGroups: [
      defineFieldGroup({
        slug: "ld-card",
        fields: [text({ name: "heading" }), number({ name: "size" })],
      }),
    ],
    collections: [
      defineCollection({ slug: PEOPLE, fields: [text({ name: "name" })] }),
      defineCollection({
        slug: LIVE,
        status: true,
        access: { read: () => true },
        fields: sharedFields(),
      }),
      defineCollection({
        slug: SEALED,
        status: true,
        versions: { drafts: true },
        access: { read: () => true },
        fields: [...sharedFields(), password({ name: "pin" })],
      }),
      defineCollection({
        slug: DRAFTED,
        status: true,
        versions: { drafts: true },
        access: { read: () => true },
        fields: sharedFields(),
      }),
      defineCollection({
        slug: REVIEWED,
        status: true,
        versions: { drafts: true },
        workflow: review,
        access: { read: () => true },
        fields: sharedFields(),
      }),
      ...(languages
        ? [
            defineCollection({
              slug: TRANSLATED,
              status: true,
              localized: true,
              access: { read: () => true },
              fields: sharedFields(),
            }),
          ]
        : []),
    ],
    singles: [
      defineSingle({
        slug: HOME,
        status: true,
        access: { read: () => true },
        fields: sharedFields(),
      }),
      defineSingle({
        slug: DRAFTED_HOME,
        status: true,
        versions: { drafts: true },
        access: { read: () => true },
        fields: sharedFields(),
      }),
    ],
  });
  // A PostgreSQL or MySQL leg that silently booted SQLite would prove nothing about it.
  expect(t.adapter.dialect).toBe(dialect);
  const slugs = [
    PEOPLE,
    LIVE,
    SEALED,
    DRAFTED,
    REVIEWED,
    ...(languages ? [TRANSLATED] : []),
    HOME,
    DRAFTED_HOME,
  ];
  // A later start finds the people the first one was given.
  if (adapter === undefined) {
    for (const who of [EDITOR, PUBLISHER, READER]) {
      await userWhoMay(t, who, "read", slugs);
    }
    for (const who of [EDITOR, PUBLISHER]) {
      await grantTo(t, who, "update", slugs);
    }
    await grantTo(t, PUBLISHER, "publish", slugs);
  }
  const person = await t.nextly.create({
    collection: PEOPLE as never,
    data: { name: "Ada" },
  } as never);
  const handlers = createDynamicHandlers();
  // As the admin's session sends it.
  const cookieOf = async (who: string) =>
    `nextly_session=${await signAccessToken(
      buildClaims({
        userId: who,
        email: `${who}@example.test`,
        name: who,
        image: null,
        roleIds: [],
        sessionEpoch: 0,
      }),
      process.env.NEXTLY_SECRET ?? ""
    )}`;
  return {
    t,
    person: String((person as unknown as { item: Doc }).item.id),
    send: async (who, path, body, method = "PATCH") => {
      const response = await handlers[method](
        new Request(`http://localhost/api/${path}`, {
          method,
          headers: {
            origin: "http://localhost",
            "content-type": "application/json",
            cookie: await cookieOf(who),
          },
          body: JSON.stringify(body),
        }),
        {
          params: Promise.resolve({ params: path.split("?")[0].split("/") }),
        }
      );
      return {
        status: response.status,
        json: (await response.json()) as Doc,
      };
    },
  };
}

/** A published entry, or a draft where `status` says so, written by trusted code. */
async function entryOf(
  { t }: Site,
  collection: string,
  data: Doc = {}
): Promise<string> {
  const created = await t.nextly.create({
    collection: collection as never,
    data: { ...START, status: "published", ...data },
  } as never);
  return String((created as unknown as { item: Doc }).item.id);
}

/** Puts a Single live as every case starts it. */
async function liveSingle({ t }: Site, slug: string): Promise<void> {
  await t.nextly.updateSingle({
    slug: slug as never,
    data: { ...START, status: "published", _overwrite: true },
  } as never);
}

/** What a visitor reads of an entry, in `locale` where one is named. */
async function visitorSees(
  { t }: Site,
  collection: string,
  id: string,
  locale?: string
): Promise<Doc> {
  return (await t.nextly.findByID({
    collection: collection as never,
    id,
    depth: 0,
    overrideAccess: false,
    ...(locale ? { locale } : {}),
  } as never)) as unknown as Doc;
}

/** What a visitor reads of a Single. */
async function visitorSeesSingle({ t }: Site, slug: string): Promise<Doc> {
  return (await t.nextly.findSingle({
    slug: slug as never,
    depth: 0,
    overrideAccess: false,
  } as never)) as unknown as Doc;
}

const entryPath = (collection: string, id: string) =>
  `collections/${collection}/entries/${id}`;

/** Each kind of value the languages share: what a save sends, and what a visitor then reads. */
const SHARED_CHANGES: readonly {
  what: string;
  change: (site: Site) => Doc;
  from?: Doc;
  shows: (doc: Doc, site: Site) => unknown;
  now: (site: Site) => unknown;
}[] = [
  {
    what: "a number",
    change: () => ({ price: 20 }),
    shows: doc => doc.price,
    now: () => 20,
  },
  {
    what: "a date",
    change: () => ({ day: "2026-02-02T00:00:00.000Z" }),
    shows: doc => new Date(String(doc.day)).toISOString(),
    now: () => "2026-02-02T00:00:00.000Z",
  },
  {
    what: "a relation",
    change: site => ({ author: site.person }),
    shows: doc =>
      typeof doc.author === "object" && doc.author !== null
        ? (doc.author as Doc).id
        : doc.author,
    now: site => site.person,
  },
  {
    what: "a field group's number",
    change: () => ({ card: { heading: "h", size: 9 } }),
    shows: doc => (doc.card as Doc | null)?.size,
    now: () => 9,
  },
  {
    what: "a field group's first instance",
    from: { card: null },
    change: () => ({ card: { heading: "x", size: 3 } }),
    shows: doc => (doc.card as Doc | null)?.size,
    now: () => 3,
  },
  {
    what: "a text kept once for every language",
    change: () => ({ code: "B" }),
    shows: doc => doc.code,
    now: () => "B",
  },
  {
    what: "a text and a number",
    change: () => ({ title: "New", price: 21 }),
    shows: doc => [doc.title, doc.price],
    now: () => ["New", 21],
  },
];

const STATUSES = [
  { naming: "naming no status", status: {} },
  { naming: "naming published", status: { status: "published" } },
] as const;

const errorCode = (answer: { json: Doc }): unknown =>
  (answer.json.error as Doc | undefined)?.code;

/** A refusal's code, then the code of each problem it lists; nothing for a save. */
const refusalCodes = (answer: { json: Doc }): unknown[] => {
  const error = answer.json.error as
    | { code?: unknown; data?: { errors?: { code?: unknown }[] } }
    | undefined;
  if (error === undefined) return [];
  return [error.code, ...(error.data?.errors ?? []).map(({ code }) => code)];
};

describe.each(getConfiguredTestDialects())(
  "a save of live content that can hold no draft (%s)",
  dialect => {
    describe.each([
      { site: "no language declared", languages: undefined },
      { site: "one language", languages: ["en"] },
    ])("$site: whoever may update changes it", ({ languages }) => {
      let site: Site;
      beforeAll(async () => {
        site = await siteIn(dialect, languages);
      }, 120_000);
      afterAll(async () => {
        await site?.t.destroy();
      });

      describe.each(STATUSES)("$naming", ({ status }) => {
        it.each(SHARED_CHANGES)("$what of an entry", async shared => {
          const id = await entryOf(site, LIVE, shared.from);

          const answer = await site.send(EDITOR, entryPath(LIVE, id), {
            ...shared.change(site),
            ...status,
            _overwrite: true,
          });

          expect(answer.status, JSON.stringify(answer.json)).toBe(200);
          const seen = await visitorSees(site, LIVE, id);
          expect(shared.shows(seen, site)).toEqual(shared.now(site));
        });

        it.each(SHARED_CHANGES.filter(({ from }) => from === undefined))(
          "$what of a Single",
          async shared => {
            await liveSingle(site, HOME);

            const answer = await site.send(EDITOR, `singles/${HOME}`, {
              ...shared.change(site),
              ...status,
              _overwrite: true,
            });

            expect(answer.status, JSON.stringify(answer.json)).toBe(200);
            const seen = await visitorSeesSingle(site, HOME);
            expect(shared.shows(seen, site)).toEqual(shared.now(site));
          }
        );

        it("a number of an entry whose collection asks for drafts but can keep none", async () => {
          const id = await entryOf(site, SEALED, { pin: "1234" });

          const answer = await site.send(EDITOR, entryPath(SEALED, id), {
            price: 20,
            ...status,
            _overwrite: true,
          });

          expect(answer.status, JSON.stringify(answer.json)).toBe(200);
          expect((await visitorSees(site, SEALED, id)).price).toBe(20);
        });

        it.runIf(languages !== undefined)(
          "a number of an entry of a translated collection",
          async () => {
            const id = await entryOf(site, TRANSLATED);

            const answer = await site.send(EDITOR, entryPath(TRANSLATED, id), {
              price: 20,
              ...status,
              _overwrite: true,
            });

            expect(answer.status, JSON.stringify(answer.json)).toBe(200);
            expect((await visitorSees(site, TRANSLATED, id)).price).toBe(20);
          }
        );

        it("a number, in a batch save and on a transaction the caller holds", async () => {
          const [first, second] = [
            await entryOf(site, LIVE),
            await entryOf(site, LIVE),
          ];
          const service = site.t.getService("collectionService");
          const context = {
            user: { id: EDITOR, email: `${EDITOR}@example.test` },
          } as never;
          const data = { price: 20, ...status, _overwrite: true };

          const batch = await service.updateMany(
            LIVE,
            [{ id: first, data }],
            context
          );
          await service.withTransaction(tx =>
            service.updateEntryInTransaction(tx, LIVE, second, data, context)
          );

          expect(batch, JSON.stringify(batch)).toMatchObject({
            successful: 1,
            failed: 0,
          });
          expect((await visitorSees(site, LIVE, first)).price).toBe(20);
          expect((await visitorSees(site, LIVE, second)).price).toBe(20);
        });
      });

      it("the admin's Save: the whole document it read, with its version and status", async () => {
        const id = await entryOf(site, LIVE);
        await liveSingle(site, HOME);
        const formOf = (doc: Doc): Doc => ({
          title: doc.title,
          slug: doc.slug,
          price: 20,
          day: doc.day,
          author: doc.author,
          card: doc.card,
          code: doc.code,
          status: "published",
          _rev: doc._rev,
        });

        const entry = await site.send(
          EDITOR,
          entryPath(LIVE, id),
          formOf(await visitorSees(site, LIVE, id))
        );
        const single = await site.send(
          EDITOR,
          `singles/${HOME}`,
          formOf(await visitorSeesSingle(site, HOME))
        );

        expect(entry.status, JSON.stringify(entry.json)).toBe(200);
        expect(single.status, JSON.stringify(single.json)).toBe(200);
        expect((await visitorSees(site, LIVE, id)).price).toBe(20);
        expect((await visitorSeesSingle(site, HOME)).price).toBe(20);
      });

      it("is recorded as a save of its text is: the same versions, events and activity", async () => {
        const tables = ["nextly_versions", "nextly_events", "activity_log"];
        const counts = () =>
          Promise.all(
            tables.map(
              async table => (await site.t.adapter.select<Doc>(table)).length
            )
          );
        /** How many rows of each record a save of `data` leaves. */
        const recordedBy = async (data: Doc) => {
          const id = await entryOf(site, LIVE);
          const before = await counts();
          const answer = await site.send(EDITOR, entryPath(LIVE, id), {
            ...data,
            _overwrite: true,
          });
          expect(answer.status, JSON.stringify(answer.json)).toBe(200);
          const after = await counts();
          return after.map((count, at) => count - (before[at] ?? 0));
        };

        const text = await recordedBy({ title: "New" });

        // The save of its text is recorded at all, so nothing written for either is no match.
        expect(text.some(added => added > 0)).toBe(true);
        expect(await recordedBy({ price: 20 })).toEqual(text);
      });

      describe("controls", () => {
        it("someone who may not update is refused, and nothing changes", async () => {
          const id = await entryOf(site, LIVE);

          const answer = await site.send(READER, entryPath(LIVE, id), {
            price: 20,
            _overwrite: true,
          });

          expect(answer.status).toBe(403);
          expect((await visitorSees(site, LIVE, id)).price).toBe(10);
        });

        it("putting a draft live still asks for publish", async () => {
          const id = await entryOf(site, LIVE, { status: "draft" });
          const body = { price: 20, status: "published", _overwrite: true };

          const refused = await site.send(EDITOR, entryPath(LIVE, id), body);
          const published = await site.send(
            PUBLISHER,
            entryPath(LIVE, id),
            body
          );

          expect(refused.status).toBe(403);
          expect(published.status, JSON.stringify(published.json)).toBe(200);
        });

        it("under a workflow, a number meets the review a text does", async () => {
          const id = await entryOf(site, REVIEWED, {
            [WITHOUT_REVIEW_KEY]: { reason: "Set up as published" },
          });
          /** What each way of saving `data` answers: who saves, and the status it names. */
          const answersTo = async (data: Doc) => {
            const answers: unknown[] = [];
            for (const who of [EDITOR, PUBLISHER]) {
              for (const { status } of STATUSES) {
                const answer = await site.send(who, entryPath(REVIEWED, id), {
                  ...data,
                  ...status,
                  _overwrite: true,
                });
                answers.push([answer.status, ...refusalCodes(answer)]);
              }
            }
            return answers;
          };

          const text = await answersTo({ title: "New" });
          const shared = await answersTo({ price: 20 });

          // Held with no status named; refused with "published", for one who may not publish and,
          // for want of an approval, for one who may.
          expect(text).toEqual([
            [200],
            [403, "FORBIDDEN"],
            [200],
            [400, "VALIDATION_ERROR", "NOT_APPROVED"],
          ]);
          expect(shared).toEqual(text);
          const seen = await visitorSees(site, REVIEWED, id);
          expect([seen.title, seen.price]).toEqual(["Title", 10]);
        });

        it("where drafts are kept, the change waits, and publishing it asks for publish", async () => {
          const id = await entryOf(site, DRAFTED);
          await liveSingle(site, DRAFTED_HOME);
          const held = { price: 20, _overwrite: true };
          const named = { ...held, status: "published" };

          const saves = [
            await site.send(EDITOR, entryPath(DRAFTED, id), held),
            await site.send(EDITOR, `singles/${DRAFTED_HOME}`, held),
          ];
          const publishes = [
            await site.send(EDITOR, entryPath(DRAFTED, id), named),
            await site.send(EDITOR, `singles/${DRAFTED_HOME}`, named),
          ];

          expect(saves.map(({ status }) => status)).toEqual([200, 200]);
          expect(publishes.map(({ status }) => status)).toEqual([403, 403]);
          expect((await visitorSees(site, DRAFTED, id)).price).toBe(10);
          expect((await visitorSeesSingle(site, DRAFTED_HOME)).price).toBe(10);
        });
      });
    });

    describe.each([
      { site: "two languages", languages: ["en", "fr"] },
      { site: "three languages", languages: ["en", "fr", "de"] },
    ])("$site: a shared change is a publish", ({ languages }) => {
      let site: Site;
      beforeAll(async () => {
        site = await siteIn(dialect, languages);
      }, 120_000);
      afterAll(async () => {
        await site?.t.destroy();
      });

      it.each(SHARED_CHANGES)(
        "$what of an entry: refused with no status, and by one who may not publish",
        async shared => {
          const id = await entryOf(site, LIVE, shared.from);
          const before = shared.shows(await visitorSees(site, LIVE, id), site);
          const change = { ...shared.change(site), _overwrite: true };
          const publish = { ...change, status: "published" };

          const unnamed = await site.send(
            PUBLISHER,
            entryPath(LIVE, id),
            change
          );
          const notAllowed = await site.send(
            EDITOR,
            entryPath(LIVE, id),
            publish
          );

          expect([unnamed.status, errorCode(unnamed)]).toEqual([
            409,
            "CONFLICT",
          ]);
          expect(notAllowed.status).toBe(403);
          for (const locale of languages) {
            expect(
              shared.shows(await visitorSees(site, LIVE, id, locale), site)
            ).toEqual(before);
          }

          const allowed = await site.send(
            PUBLISHER,
            entryPath(LIVE, id),
            publish
          );
          expect(allowed.status, JSON.stringify(allowed.json)).toBe(200);
          expect(shared.shows(await visitorSees(site, LIVE, id), site)).toEqual(
            shared.now(site)
          );
        }
      );

      it("a number of a Single, and in a batch save and on a held transaction", async () => {
        await liveSingle(site, HOME);
        const id = await entryOf(site, LIVE);
        const held = { price: 20, _overwrite: true };
        const named = { ...held, status: "published" };
        const service = site.t.getService("collectionService");
        const context = {
          user: { id: EDITOR, email: `${EDITOR}@example.test` },
        } as never;

        const single = [
          await site.send(EDITOR, `singles/${HOME}`, held),
          await site.send(EDITOR, `singles/${HOME}`, named),
        ];
        for (const data of [held, named]) {
          const batch = await service.updateMany(LIVE, [{ id, data }], context);
          expect(batch).toMatchObject({ successful: 0, failed: 1 });
          await expect(
            service.withTransaction(tx =>
              service.updateEntryInTransaction(tx, LIVE, id, data, context)
            )
          ).rejects.toThrow();
        }

        expect(single.map(({ status }) => status)).toEqual([409, 403]);
        expect((await visitorSeesSingle(site, HOME)).price).toBe(10);
        expect((await visitorSees(site, LIVE, id)).price).toBe(10);
      });

      it("a number of an entry of a translated collection, live in every language", async () => {
        const id = await entryOf(site, TRANSLATED);
        for (const locale of languages.slice(1)) {
          await site.t.nextly.update({
            collection: TRANSLATED as never,
            id,
            locale,
            data: { title: locale, status: "published", _overwrite: true },
          } as never);
        }
        const held = { price: 20, _overwrite: true };

        const answers = [
          await site.send(EDITOR, entryPath(TRANSLATED, id), held),
          await site.send(EDITOR, entryPath(TRANSLATED, id), {
            ...held,
            status: "published",
          }),
        ];

        expect(answers.map(({ status }) => status)).toEqual([409, 403]);
        for (const locale of languages) {
          expect((await visitorSees(site, TRANSLATED, id, locale)).price).toBe(
            10
          );
        }
      });

      it("control: a text of the written language alone saves", async () => {
        const id = await entryOf(site, LIVE);

        const answer = await site.send(EDITOR, entryPath(LIVE, id), {
          title: "New",
          _overwrite: true,
        });

        expect(answer.status, JSON.stringify(answer.json)).toBe(200);
        expect((await visitorSees(site, LIVE, id)).title).toBe("New");
      });
    });

    describe("languages managed in Settings", () => {
      let site: Site;
      beforeAll(async () => {
        site = await siteIn(dialect, undefined);
      }, 120_000);
      afterAll(async () => {
        await site?.t.destroy();
      });

      it("follows the list as it is now: a second language, then one again, then two", async () => {
        const settings = site.t.getService(
          "languageSettingsService"
        ) as LanguageSettingsService;
        const id = await entryOf(site, LIVE);
        const save = (price: number) =>
          site.send(EDITOR, entryPath(LIVE, id), { price, _overwrite: true });

        const alone = await save(11);
        await settings.change({ kind: "add", code: "fr", label: "French" });
        await site.t.nextly.update({
          collection: LIVE as never,
          id,
          locale: "fr",
          data: { title: "Titre", _overwrite: true },
        } as never);
        const frenchBefore = await visitorSees(site, LIVE, id, "fr");
        const withFrench = await save(12);
        await settings.change({ kind: "remove", code: "fr" });
        const aloneAgain = await save(13);
        const frenchRemoved = await visitorSees(site, LIVE, id, "fr");
        await settings.change({ kind: "add", code: "fr", label: "French" });
        const backAgain = await save(14);
        const frenchBack = await visitorSees(site, LIVE, id, "fr");

        expect(
          [alone, withFrench, aloneAgain, backAgain].map(({ status }) => status)
        ).toEqual([200, 409, 200, 409]);
        // Its own text shows while it is a language of the site. Removed, it is served to nobody:
        // a visitor asking for it reads the language that is left. Brought back, it shows its text
        // again, and the shared value as it is now.
        expect(
          [frenchBefore, frenchRemoved, frenchBack].map(doc => [
            doc.title,
            doc.price,
          ])
        ).toEqual([
          ["Titre", 11],
          ["Title", 13],
          ["Titre", 13],
        ]);
      });
    });

    // The three ways a site can come to have no list of its own: never set up, started again over a
    // database that stores none, and one that can't be read, which is no list of one language.
    describe("a site whose languages were never set up", () => {
      const listOf = (t: TestNextly) =>
        (t.getService("languageRegistry") as LanguageRegistry)
          .current()
          ?.locales.map(({ code }) => code);

      it("has one language, on its first start and on a later one, and saves", async () => {
        const first = await siteIn(dialect, undefined);
        // A start over a database handed to it takes its dialect from here.
        vi.stubEnv("DB_DIALECT", dialect);
        try {
          expect(await first.t.adapter.select("nextly_languages")).toEqual([]);
          expect(listOf(first.t)).toEqual(["en"]);

          clearServices();
          const later = await siteIn(dialect, undefined, first.t.adapter);
          expect(await later.t.adapter.select("nextly_languages")).toEqual([]);
          expect(listOf(later.t)).toEqual(["en"]);

          const id = await entryOf(later, LIVE);
          const answer = await later.send(EDITOR, entryPath(LIVE, id), {
            price: 20,
            _overwrite: true,
          });
          expect(answer.status, JSON.stringify(answer.json)).toBe(200);
          expect((await visitorSees(later, LIVE, id)).price).toBe(20);
        } finally {
          vi.unstubAllEnvs();
          // The first start made the database, so ending it removes it.
          await first.t.destroy();
        }
      });

      it("saves nothing while its languages can't be read, and does not start", async () => {
        const site = await siteIn(dialect, undefined);
        const quote = dialect === "mysql" ? "`" : '"';
        const column = (from: string, to: string) =>
          (
            site.t.adapter as unknown as {
              executeQuery(sql: string): Promise<unknown>;
            }
          ).executeQuery(
            `ALTER TABLE ${quote}nextly_languages${quote} RENAME COLUMN ${quote}${from}${quote} TO ${quote}${to}${quote}`
          );
        try {
          const id = await entryOf(site, LIVE);
          await column("revision", "revision_away");
          // Past the interval a list already read is trusted for.
          await new Promise(resolve => setTimeout(resolve, 1100));

          // The request ends on the failed read, before any save.
          await expect(
            site.send(EDITOR, entryPath(LIVE, id), {
              price: 20,
              _overwrite: true,
            })
          ).rejects.toThrow("nextly_languages");
          const [row] = await site.t.adapter.select<Doc>(`dc_${LIVE}`, {
            where: { and: [{ column: "id", op: "=", value: id }] },
          });
          expect(Number(row?.price)).toBe(10);

          clearServices();
          await expect(
            siteIn(dialect, undefined, site.t.adapter)
          ).rejects.toThrow("nextly_languages");
        } finally {
          await site.t.destroy();
        }
      });
    });
  }
);
