/**
 * A change that leaves a translation out of date tells the people who wrote it, on every dialect:
 * one For-you item per person, document and language, linked to the document in that language,
 * naming the document as the reader may read it and both languages by the site's names for them.
 *
 * Told: each person whose live values in a language the change left behind, while they may still
 * update that language. Not told: the person who made the change, a writer who may no longer
 * update the document, and anyone for a language nobody has written. A later change replaces the
 * item (back on top, unread), the same change again changes nothing, and once the language has
 * nothing out of date its item is read for everyone who has it.
 *
 * Items are read back through the notices service's own list, the one the Inbox reads, so an item
 * recorded under the wrong person, kind or subject reads as missing here as it would in the admin.
 */
process.env.NEXTLY_SECRET =
  process.env.NEXTLY_SECRET ??
  "test-secret-must-be-at-least-32-characters-long!!";

import { afterEach, describe, expect, it, vi } from "vitest";

import { runAsPrincipal } from "../../../../auth/principal-scope";
import { defineCollection, defineSingle, text } from "../../../../config";
import { container } from "../../../../di/container";
import {
  createTestNextly,
  getConfiguredTestDialects,
  type TestDialect,
  type TestNextly,
} from "../../../../plugins/test-nextly";
import type { Principal } from "../../../../plugins/principals/types";
import { NOTICES_TABLE } from "../../../../schemas/notices/table-name";
import type { CollectionsHandler } from "../../../../services/collections-handler";
import type { SingleEntryService } from "../../../../services/singles/single-entry-service";
import { invalidatePermissionCache } from "../../../../services/lib/permissions";
import type { NoticesService } from "../../../notices/notices-service";
import { person } from "../../../workflows/__tests__/helpers/step-harness";
import { keepCurrent, sourceChange } from "../../pipeline/source-review";

let current: TestNextly | undefined;

afterEach(async () => {
  vi.useRealTimers();
  await current?.destroy();
  current = undefined;
});

const app = (): TestNextly => {
  if (current === undefined) throw new Error("not booted");
  return current;
};

const KIND = "translations.out-of-date";

/** What reading and editing pages, articles and the masthead takes. */
const EDITS: ReadonlyArray<[string, string]> = [
  ["read", "pages"],
  ["update", "pages"],
  ["read", "articles"],
  ["update", "articles"],
  ["read", "masthead"],
  ["update", "masthead"],
];

async function boot(dialect: TestDialect): Promise<TestNextly> {
  current = await createTestNextly({
    dialect,
    localization: {
      locales: [
        { code: "en", label: "English" },
        { code: "ur", label: "Urdu" },
        { code: "fr", label: "French" },
      ],
      defaultLocale: "en",
    },
    collections: [
      defineCollection({
        slug: "pages",
        localized: true,
        admin: { useAsTitle: "title" },
        fields: [
          text({ name: "title", localized: true }),
          text({ name: "body", localized: true }),
        ],
      }),
      // Each language with its own draft or published state.
      defineCollection({
        slug: "articles",
        localized: true,
        status: true,
        admin: { useAsTitle: "title" },
        fields: [
          text({ name: "title", localized: true }),
          text({ name: "body", localized: true }),
        ],
      }),
    ],
    singles: [
      defineSingle({
        slug: "masthead",
        localized: true,
        fields: [text({ name: "tagline", localized: true })],
      }),
    ],
  });
  expect(current.adapter.getCapabilities().dialect).toBe(dialect);
  return current;
}

const handler = () => container.get<CollectionsHandler>("collectionsHandler");
const notices = () => container.get<NoticesService>("noticesService");

/** A save of `data` in `locale` by the person `userId`, as their editor saves it. */
async function save(
  id: string,
  locale: string,
  data: Record<string, unknown>,
  userId: string,
  collectionName = "pages"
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

/** "About us", written in English. */
async function aboutUs(): Promise<string> {
  const created = (await app().nextly.create({
    collection: "pages",
    locale: "en",
    data: { title: "About us", body: "We make things." },
  })) as unknown as { item: { id: string } };
  return created.item.id;
}

/** The person's translation items, as their Inbox lists them. */
async function itemsOf(userId: string) {
  return (await notices().find({ userId })).rows.filter(
    row => row.kind === KIND
  );
}

/** Every translation item stored, for anyone: who has it, about what, and whether it is read. */
async function stored(): Promise<
  Array<{ userId: string; subjectId: string; readAt: unknown }>
> {
  const rows = await app().adapter.select<{
    userId: string;
    subjectId: string;
    readAt: unknown;
  }>(NOTICES_TABLE, {
    columns: ["userId", "subjectId", "readAt"],
    where: { and: [{ column: "kind", op: "=", value: KIND }] },
  });
  return rows.sort((a, b) =>
    `${a.userId}${a.subjectId}` < `${b.userId}${b.subjectId}` ? -1 : 1
  );
}

const title = (language: string) =>
  `“About us” needs ${language} updated after the English change`;

/** A save of the masthead Single in `locale` by the person `userId`. */
async function saveMasthead(
  locale: string,
  data: Record<string, unknown>,
  userId: string
): Promise<void> {
  const result = await container
    .get<SingleEntryService>("singleEntryService")
    .update(
      "masthead",
      { ...data, _overwrite: true },
      { overrideAccess: true, locale, user: { id: userId } }
    );
  if (!result.success) {
    throw new Error(`save refused: ${result.statusCode} ${result.message}`);
  }
}

describe.each(getConfiguredTestDialects())(
  "translators told their language is out of date (%s)",
  dialect => {
    it("tells each translator of a language the change left behind, linked to it in that language", async () => {
      await boot(dialect);
      await person(app(), "tara", EDITS);
      await person(app(), "finn", EDITS);
      await person(app(), "pat", EDITS);
      const id = await aboutUs();
      await save(id, "ur", { title: "Hamare bare mein", body: "Hum" }, "tara");
      await save(id, "fr", { title: "À propos", body: "Nous" }, "finn");

      await save(id, "en", { body: "We make better things." }, "pat");

      const [urdu, ...moreUrdu] = await itemsOf("tara");
      expect(moreUrdu).toEqual([]);
      expect(urdu).toMatchObject({
        kind: KIND,
        intent: "activity",
        title: title("Urdu"),
        subject: {
          link: `/admin/collections/pages/${id}?locale=ur`,
          gone: false,
        },
      });
      expect(urdu.readAt).toBeNull();
      const [french, ...moreFrench] = await itemsOf("finn");
      expect(moreFrench).toEqual([]);
      expect(french).toMatchObject({
        title: title("French"),
        subject: { link: `/admin/collections/pages/${id}?locale=fr` },
      });
      // The person who made the change is not told of it.
      expect(await itemsOf("pat")).toEqual([]);
    });

    it("tells nobody for a language nobody has written, and a draft-free save of a translation tells nobody else", async () => {
      await boot(dialect);
      await person(app(), "tara", EDITS);
      await person(app(), "pat", EDITS);
      const id = await aboutUs();
      await save(id, "ur", { title: "Hamare bare mein", body: "Hum" }, "tara");
      // Saving a translation leaves no other language behind.
      expect(await stored()).toEqual([]);

      await save(id, "en", { body: "We make better things." }, "pat");

      // French was never written, so nobody hears of it.
      expect(await stored()).toEqual([
        expect.objectContaining({
          userId: "tara",
          subjectId: `ur:collection:pages:${id}`,
        }),
      ]);
    });

    it("tells a translator who may no longer update the document nothing", async () => {
      await boot(dialect);
      // Tara wrote the Urdu while she could, and may only read pages now.
      await person(app(), "tara", [["read", "pages"]]);
      await person(app(), "pat", EDITS);
      const id = await aboutUs();
      await save(id, "ur", { title: "Hamare bare mein", body: "Hum" }, "tara");

      await save(id, "en", { body: "We make better things." }, "pat");

      expect(await stored()).toEqual([]);
    });

    it("replaces the item on a further change, back unread, and changes nothing on the same change again", async () => {
      await boot(dialect);
      await person(app(), "tara", EDITS);
      await person(app(), "pat", EDITS);
      const id = await aboutUs();
      await save(id, "ur", { title: "Hamare bare mein", body: "Hum" }, "tara");
      await save(id, "en", { body: "We make better things." }, "pat");
      const [first] = await itemsOf("tara");
      await notices().markRead({ userId: "tara", ids: [first.id] });

      // The same English again: the language is behind the same values, so nothing changes.
      await save(id, "en", { body: "We make better things." }, "pat");
      const [unchanged, ...noMore] = await itemsOf("tara");
      expect(noMore).toEqual([]);
      expect(unchanged.readAt).not.toBeNull();

      await save(id, "en", { body: "We make the best things." }, "pat");
      const [replaced, ...stillOne] = await itemsOf("tara");
      expect(stillOne).toEqual([]);
      expect(replaced.id).toBe(first.id);
      expect(replaced.readAt).toBeNull();
      expect(replaced.title).toBe(title("Urdu"));
    });

    it("leaves a translator's item as it was when a change leaves only someone else's text behind", async () => {
      await boot(dialect);
      await person(app(), "tara", EDITS);
      await person(app(), "uma", EDITS);
      await person(app(), "pat", EDITS);
      const id = await aboutUs();
      // Two translators of one language, each the writer of one field.
      await save(id, "ur", { title: "Hamare bare mein" }, "tara");
      await save(id, "ur", { body: "Hum" }, "uma");

      await save(id, "en", { body: "We make better things." }, "pat");
      // Only Uma's text is behind.
      expect(await itemsOf("tara")).toEqual([]);
      const [umas] = await itemsOf("uma");
      await notices().markRead({ userId: "uma", ids: [umas.id] });

      await save(id, "en", { title: "About" }, "pat");
      // Tara's text is behind now, and she is told; Uma's body is behind the same English as
      // before, so her item stays as she left it.
      expect((await itemsOf("tara")).map(item => item.readAt)).toEqual([null]);
      const [stillRead, ...more] = await itemsOf("uma");
      expect(more).toEqual([]);
      expect(stillRead.readAt).not.toBeNull();
    });

    it("tells nothing more after part of a translation is brought up to date and the source is saved unchanged", async () => {
      await boot(dialect);
      await person(app(), "tara", EDITS);
      await person(app(), "pat", EDITS);
      const id = await aboutUs();
      await save(id, "ur", { title: "Hamare bare mein", body: "Hum" }, "tara");
      await save(
        id,
        "en",
        { title: "About", body: "We make better things." },
        "pat"
      );
      const [told] = await itemsOf("tara");
      await notices().markRead({ userId: "tara", ids: [told.id] });

      // Tara brings her title up to date; her body is still behind.
      await save(id, "ur", { title: "Hamare baare" }, "tara");
      // The English saved again as it is: nothing she is behind changed.
      await save(id, "en", { body: "We make better things." }, "pat");

      const [still, ...more] = await itemsOf("tara");
      expect(more).toEqual([]);
      expect(still.readAt).not.toBeNull();
    });

    it("judges each translator on their own access when the change is made as a plugin's person", async () => {
      await boot(dialect);
      await person(app(), "tara", EDITS);
      await person(app(), "pat", EDITS);
      const id = await aboutUs();
      await save(id, "ur", { body: "Hum" }, "tara");

      // A plugin-defined person of a kind no grant names, around the change.
      const member: Principal = {
        type: "principal",
        kind: "acme:member",
        id: "m1",
        attributes: {},
      };
      await runAsPrincipal(member, () =>
        save(id, "en", { body: "We make better things." }, "pat")
      );

      expect((await itemsOf("tara")).map(item => item.title)).toEqual([
        title("Urdu"),
      ]);
    });

    it("tells again when a change undone is made again", async () => {
      await boot(dialect);
      await person(app(), "tara", EDITS);
      await person(app(), "pat", EDITS);
      const id = await aboutUs();
      await save(id, "ur", { body: "Hum" }, "tara");
      // A minute between the changes, as people make them: a write's time is kept to the
      // second on some databases.
      vi.useFakeTimers({ toFake: ["Date"] });
      vi.setSystemTime(new Date("2026-12-14T10:00:00.000Z"));
      await save(id, "en", { body: "We make better things." }, "pat");
      // Undone: the Urdu matches its source again, so its item is read.
      vi.setSystemTime(new Date("2026-12-14T10:01:00.000Z"));
      await save(id, "en", { body: "We make things." }, "pat");
      expect((await itemsOf("tara"))[0]?.readAt).not.toBeNull();

      // The same change made again leaves the Urdu behind again: back unread.
      vi.setSystemTime(new Date("2026-12-14T10:02:00.000Z"));
      await save(id, "en", { body: "We make better things." }, "pat");
      const [again, ...more] = await itemsOf("tara");
      expect(more).toEqual([]);
      expect(again.readAt).toBeNull();
    });

    it("tells nobody while the document is a draft, and tells its translators once it is published", async () => {
      await boot(dialect);
      await person(app(), "tara", EDITS);
      await person(app(), "pat", EDITS);
      const created = (await app().nextly.create({
        collection: "articles",
        locale: "en",
        data: { title: "About us", body: "We make things.", status: "draft" },
      })) as unknown as { item: { id: string } };
      const id = created.item.id;
      await save(id, "ur", { body: "Hum" }, "tara", "articles");

      // A draft's change is no publish: the Urdu is behind it, but nobody is told.
      await save(
        id,
        "en",
        { body: "We make better things." },
        "pat",
        "articles"
      );
      expect(await stored()).toEqual([]);

      await save(id, "en", { status: "published" }, "pat", "articles");
      const [told, ...more] = await itemsOf("tara");
      expect(more).toEqual([]);
      expect(told).toMatchObject({
        title: title("Urdu"),
        subject: { link: `/admin/collections/articles/${id}?locale=ur` },
      });
    });

    it("tells a Single's translator, linked to the Single in their language", async () => {
      await boot(dialect);
      await person(app(), "tara", EDITS);
      await person(app(), "pat", EDITS);
      await saveMasthead("en", { tagline: "Hello" }, "pat");
      await saveMasthead("ur", { tagline: "Salam" }, "tara");

      await saveMasthead("en", { tagline: "Hello there" }, "pat");

      const [told, ...more] = await itemsOf("tara");
      expect(more).toEqual([]);
      expect(told).toMatchObject({
        title: "“Masthead” needs Urdu updated after the English change",
        subject: { link: "/admin/singles/masthead?locale=ur" },
      });
    });

    it("marks the item read for everyone who has it once the language is up to date", async () => {
      await boot(dialect);
      await person(app(), "tara", EDITS);
      await person(app(), "uma", EDITS);
      await person(app(), "pat", EDITS);
      const id = await aboutUs();
      // Two translators of one language, each the writer of one field.
      await save(id, "ur", { title: "Hamare bare mein" }, "tara");
      await save(id, "ur", { body: "Hum" }, "uma");
      await save(
        id,
        "en",
        { title: "About", body: "We make better things." },
        "pat"
      );
      expect((await itemsOf("tara")).map(item => item.readAt)).toEqual([null]);
      expect((await itemsOf("uma")).map(item => item.readAt)).toEqual([null]);

      // One field brought up to date: the language is still behind, so both stay unread.
      await save(id, "ur", { title: "Hamare baare" }, "tara");
      expect((await itemsOf("tara")).map(item => item.readAt)).toEqual([null]);
      expect((await itemsOf("uma")).map(item => item.readAt)).toEqual([null]);

      await save(id, "ur", { body: "Hum behtar" }, "uma");
      expect((await itemsOf("tara"))[0]?.readAt).not.toBeNull();
      expect((await itemsOf("uma"))[0]?.readAt).not.toBeNull();
    });

    it("marks the item read once the translation is kept as it is, against the source as it is now", async () => {
      await boot(dialect);
      await person(app(), "tara", EDITS);
      await person(app(), "pat", EDITS);
      const id = await aboutUs();
      await save(id, "ur", { body: "Hum" }, "tara");
      await save(id, "en", { body: "We make better things." }, "pat");
      expect((await itemsOf("tara")).map(item => item.readAt)).toEqual([null]);

      const document = { kind: "collection" as const, slug: "pages", id };
      const tara = {
        user: { id: "tara", email: "tara@example.test", roles: [] },
      };
      const shown = await sourceChange(document, tara, {
        locale: "ur",
        field: "body",
      });
      await keepCurrent(document, tara, {
        locale: "ur",
        field: "body",
        valueFingerprint: shown.valueFingerprint ?? "",
        sourceFingerprint: shown.sourceFingerprint ?? "",
      });

      expect((await itemsOf("tara"))[0]?.readAt).not.toBeNull();
    });

    it("withholds the document's title from a translator who may no longer read it", async () => {
      await boot(dialect);
      await person(app(), "tara", EDITS);
      await person(app(), "pat", EDITS);
      const id = await aboutUs();
      await save(id, "ur", { body: "Hum" }, "tara");
      await save(id, "en", { body: "We make better things." }, "pat");
      expect((await itemsOf("tara"))[0]?.title).toBe(title("Urdu"));

      // Her access to pages taken away after she was told.
      await app().adapter.delete("user_roles", {
        and: [{ column: "userId", op: "=", value: "tara" }],
      });
      await invalidatePermissionCache({ userId: "tara" });

      const [withheld, ...more] = await itemsOf("tara");
      expect(more).toEqual([]);
      expect(withheld.title).not.toContain("About us");
      expect(withheld.subject?.link ?? null).toBeNull();
    });
  }
);
