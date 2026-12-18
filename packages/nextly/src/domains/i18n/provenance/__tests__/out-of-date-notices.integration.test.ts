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
import {
  defineCollection,
  defineSingle,
  number,
  repeater,
  select,
  text,
} from "../../../../config";
import { container } from "../../../../di/container";
import {
  createTestNextly,
  getConfiguredTestDialects,
  type TestDialect,
  type TestNextly,
} from "../../../../plugins/test-nextly";
import type { Principal } from "../../../../plugins/principals/types";
import { NOTICES_TABLE } from "../../../../schemas/notices/table-name";
import {
  SOURCE_FINGERPRINT_MOVED,
  TRANSLATION_PROVENANCE_TABLE,
} from "../../../../schemas/translation-provenance";
import type { CollectionsHandler } from "../../../../services/collections-handler";
import type { SingleEntryService } from "../../../../services/singles/single-entry-service";
import { invalidatePermissionCache } from "../../../../services/lib/permissions";
import type { EmailService } from "../../../email/services/email-service";
import { JobRegistry } from "../../../jobs/job-registry";
import { runJobNow } from "../../../jobs/jobs-runner";
import { JOBS_TABLE } from "../../../jobs/jobs-table";
import { createNoticeSummaryEmailJob } from "../../../notices/notice-summary-email";
import { NOTICE_SUMMARY_EMAIL_JOB } from "../../../notices/notice-summary-queue";
import type {
  NoticesDb,
  NoticesService,
} from "../../../notices/notices-service";
import { person } from "../../../workflows/__tests__/helpers/step-harness";
import { keepCurrent, sourceChange } from "../../pipeline/source-review";
import {
  TRANSLATION_OUT_OF_DATE_NOTICE,
  TRANSLATION_OUT_OF_DATE_OCCURRENCE,
} from "../../translation-out-of-date-notice";
import {
  settledForTests,
  settlementDeadlinesForTests,
  settlementsRunningForTests,
} from "../out-of-date-notices";

let current: TestNextly | undefined;

/**
 * What the `notes` collection's rules refuse, set by each case: the languages a person may not
 * read or update, and the one team whose notes alone a person may update (a rule's row filter).
 */
const refused = {
  read: new Map<string, readonly string[]>(),
  update: new Map<string, readonly string[]>(),
  teamOnly: new Map<string, string>(),
  /** People whose update rule never answers. */
  stalled: new Set<string>(),
};

/** Whether a rule lets `userId` act in `locale`: refused only a language named for them. */
function allowedIn(
  languages: ReadonlyMap<string, readonly string[]>,
  userId: string | undefined,
  locale: string | undefined
): boolean {
  if (userId === undefined || locale === undefined) return true;
  return !(languages.get(userId) ?? []).includes(locale);
}

afterEach(async () => {
  vi.useRealTimers();
  refused.read.clear();
  refused.update.clear();
  refused.teamOnly.clear();
  refused.stalled.clear();
  // Nothing a change left running outlives its site.
  await settledForTests();
  settlementDeadlinesForTests(undefined);
  await current?.destroy();
  current = undefined;
});

const app = (): TestNextly => {
  if (current === undefined) throw new Error("not booted");
  return current;
};

const KIND = "i18n.translation-out-of-date";

/** What reading and editing pages, articles and the masthead takes. */
const EDITS: ReadonlyArray<[string, string]> = [
  ["read", "pages"],
  ["update", "pages"],
  ["read", "articles"],
  ["update", "articles"],
  ["read", "masthead"],
  ["update", "masthead"],
  ["read", "notice"],
  ["update", "notice"],
  ["read", "guides"],
  ["update", "guides"],
  ["read", "notes"],
  ["update", "notes"],
  ["read", "tickets"],
  ["update", "tickets"],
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
      // Read and updated by language, and updated by row, as its rules say for each person.
      defineCollection({
        slug: "notes",
        localized: true,
        admin: { useAsTitle: "title" },
        access: {
          read: ({ user, locale }) => allowedIn(refused.read, user?.id, locale),
          update: ({ user, locale }) => {
            // A rule waiting on something that never answers.
            if (user !== null && refused.stalled.has(user.id)) {
              return new Promise<boolean>(() => undefined);
            }
            if (!allowedIn(refused.update, user?.id, locale)) return false;
            const team =
              user === null ? undefined : refused.teamOnly.get(user.id);
            return team === undefined ? true : { team: { equals: team } };
          },
        },
        fields: [
          text({ name: "title", localized: true }),
          text({ name: "body", localized: true }),
          // What a rule's filter is matched against, in the language it judges.
          text({ name: "team" }),
        ],
      }),
      // No Draft/Published: each save is its publish. Its own field named status says nothing of that.
      defineCollection({
        slug: "tickets",
        localized: true,
        admin: { useAsTitle: "title" },
        fields: [
          text({ name: "title", localized: true }),
          select({
            name: "status",
            options: [
              { label: "Open", value: "open" },
              { label: "Closed", value: "closed" },
            ],
          }),
        ],
      }),
      // Texts inside rows kept in one order in every language.
      defineCollection({
        slug: "guides",
        localized: true,
        admin: { useAsTitle: "title" },
        fields: [
          text({ name: "title", localized: true }),
          repeater({
            name: "steps",
            fields: [text({ name: "caption" }), number({ name: "rank" })],
          }),
        ],
      }),
    ],
    singles: [
      defineSingle({
        slug: "masthead",
        localized: true,
        fields: [text({ name: "tagline", localized: true })],
      }),
      // A Single with draft and published states, published only when asked.
      defineSingle({
        slug: "notice",
        localized: true,
        status: true,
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

/** A note titled `title`, of `team`, written in English. */
async function note(title = "Team notes", team = "open"): Promise<string> {
  const created = (await app().nextly.create({
    collection: "notes",
    locale: "en",
    data: { title, body: "We meet on Mondays.", team },
  })) as unknown as { item: { id: string } };
  return created.item.id;
}

/** A note's title as its translator's item names it, in the words the Inbox shows. */
const noteTitle = (document: string, language = "Urdu") =>
  `“${document}” needs ${language} updated after the English change`;

/** An API key of `ownerId`'s, as the keys table stores one. */
async function keyOf(ownerId: string): Promise<string> {
  const id = crypto.randomUUID();
  const now = new Date();
  await app().adapter.insert("api_keys", {
    id,
    name: `${ownerId}'s key`,
    keyHash: `hash-${id}`,
    keyPrefix: id.slice(0, 16),
    tokenType: "full-access",
    userId: ownerId,
    isActive: true,
    createdAt: now,
    updatedAt: now,
  });
  return id;
}

/**
 * The daily summary queued for `userId`, run once its day is over, through a sender that keeps
 * what it would send: the emails it sent, none where it sent nothing.
 */
async function dailySummaryOf(userId: string): Promise<string[]> {
  const jobs = await app().adapter.select<{
    id: unknown;
    input: unknown;
    runAt: unknown;
  }>(JOBS_TABLE, {
    columns: ["id", "input", "runAt"],
    where: {
      and: [{ column: "slug", op: "=", value: NOTICE_SUMMARY_EMAIL_JOB }],
    },
  });
  const job = jobs.find(row => {
    const input: unknown =
      typeof row.input === "string" ? JSON.parse(row.input) : row.input;
    return (
      typeof input === "object" &&
      input !== null &&
      (input as { userId?: unknown }).userId === userId
    );
  });
  if (job === undefined) throw new Error(`no summary queued for ${userId}`);
  const sent: string[] = [];
  const email: Pick<EmailService, "isConfigured" | "send"> = {
    isConfigured: async () => true,
    send: async message => {
      sent.push(`${message.subject}\n${message.plainText ?? ""}`);
      return { success: true };
    },
  };
  const registry = new JobRegistry();
  registry.register(
    createNoticeSummaryEmailJob(() => ({
      db: app().adapter as unknown as NoticesDb,
      email,
    }))
  );
  const after = new Date(new Date(String(job.runAt)).getTime() + 60_000);
  const ran = await runJobNow(app().adapter, registry, String(job.id), {
    now: () => after,
  });
  // The job ran to its end: a summary that sends nothing has judged, not been skipped.
  expect(ran.done, `${userId}'s summary job`).toBe(1);
  return sent;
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

/**
 * The person's one translation item, which must be there: an item gone or never recorded fails
 * here rather than passing an assertion about its state.
 */
async function onlyItemOf(userId: string) {
  const items = await itemsOf(userId);
  expect(items, `${userId}'s translation items`).toHaveLength(1);
  return items[0];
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

/** A guide's rows as one language holds them. */
async function stepsIn(
  id: string,
  locale: string
): Promise<
  Array<{ id: string; caption?: string | null; rank?: number | null }>
> {
  const read = await handler().getEntry({
    collectionName: "guides",
    entryId: id,
    locale,
    overrideAccess: true,
    fallbackLocale: false,
    status: "all",
  });
  return (read.data as { steps: Array<{ id: string }> }).steps;
}

const title = (language: string) =>
  `“About us” needs ${language} updated after the English change`;

/** A save of the masthead Single, or another, in `locale` by the person `userId`. */
async function saveMasthead(
  locale: string,
  data: Record<string, unknown>,
  userId: string,
  slug = "masthead"
): Promise<void> {
  const result = await container
    .get<SingleEntryService>("singleEntryService")
    .update(
      slug,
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
      // Pat wrote no translation here; the next case has the changer's own text left behind.
      expect(await itemsOf("pat")).toEqual([]);
    });

    it("tells nobody of their own change, nor of a save of another translation", async () => {
      await boot(dialect);
      await person(app(), "tara", EDITS);
      await person(app(), "pat", EDITS);
      const id = await aboutUs();
      await save(id, "ur", { title: "Hamare bare mein", body: "Hum" }, "tara");
      // Pat translated the French, so the English change below leaves Pat's own text behind.
      await save(id, "fr", { title: "À propos", body: "Nous" }, "pat");

      await save(id, "en", { body: "We make better things." }, "pat");

      // Pat made the change, so is not told of it; Tara still is.
      expect(await itemsOf("pat")).toEqual([]);
      expect((await onlyItemOf("tara")).title).toBe(title("Urdu"));

      // Saving the Urdu leaves Pat's French as behind as before, and the French was not made from
      // Urdu, so that save tells Pat nothing.
      await save(id, "ur", { body: "Hum behtar" }, "tara");
      expect(await itemsOf("pat")).toEqual([]);
    });

    it("tells nobody for a language nobody has written", async () => {
      await boot(dialect);
      await person(app(), "tara", EDITS);
      await person(app(), "pat", EDITS);
      const id = await aboutUs();
      await save(id, "ur", { title: "Hamare bare mein", body: "Hum" }, "tara");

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

    it("leaves a translator's item as it was when the source's rows are reordered and another text in them changes", async () => {
      await boot(dialect);
      await person(app(), "tara", EDITS);
      await person(app(), "pat", EDITS);
      const created = (await app().nextly.create({
        collection: "guides",
        locale: "en",
        data: {
          title: "About us",
          steps: [
            { caption: "one", rank: 1 },
            { caption: "two", rank: 2 },
            { caption: "three", rank: 3 },
          ],
        },
      })) as unknown as { item: { id: string } };
      const id = created.item.id;
      const [one, two, three] = await stepsIn(id, "en");
      await save(
        id,
        "ur",
        {
          // Tara translates the first two captions, not the third.
          steps: [
            { id: one.id, caption: "ek", rank: 1 },
            { id: two.id, caption: "do", rank: 2 },
            { id: three.id, rank: 3 },
          ],
        },
        "tara",
        "guides"
      );
      await save(
        id,
        "en",
        {
          steps: [
            { ...one, caption: "ONE" },
            { ...two, caption: "TWO" },
            three,
          ],
        },
        "pat",
        "guides"
      );
      const [told] = await itemsOf("tara");
      await notices().markRead({ userId: "tara", ids: [told.id] });

      // Tara brings the first caption up to date; the second is still behind.
      const urdu = await stepsIn(id, "ur");
      await save(
        id,
        "ur",
        {
          steps: urdu.map(row =>
            row.id === one.id ? { ...row, caption: "EK" } : row
          ),
        },
        "tara",
        "guides"
      );
      // The English rows reordered, and the third caption, which Tara never translated, changed:
      // neither text she is behind on.
      const english = await stepsIn(id, "en");
      await save(
        id,
        "en",
        {
          steps: [english[1], english[0], { ...english[2], caption: "THREE" }],
        },
        "pat",
        "guides"
      );

      const [still, ...more] = await itemsOf("tara");
      expect(more).toEqual([]);
      expect(still.readAt).not.toBeNull();
    });

    it("tells again when the source text a translation was copied from is cleared", async () => {
      await boot(dialect);
      await person(app(), "tara", EDITS);
      await person(app(), "finn", EDITS);
      const id = await aboutUs();
      await save(id, "fr", { title: "À propos" }, "finn");
      const french = await handler().getEntry({
        collectionName: "pages",
        entryId: id,
        locale: "fr",
        overrideAccess: true,
      });
      const copiedAt = (french.data as Record<string, unknown>)._rev;
      // The French moves on before Tara saves her copy of it, so her Urdu title is made from a
      // French title that no longer stands.
      await save(id, "fr", { title: "Qui sommes-nous" }, "finn");
      await save(
        id,
        "ur",
        {
          title: "À propos",
          _provenance: {
            title: {
              origin: "copy",
              sourceLocale: "fr",
              sourceRevision: copiedAt,
            },
          },
        },
        "tara"
      );
      await save(id, "fr", { title: "Qui sommes-nous ?" }, "finn");
      const told = await onlyItemOf("tara");
      expect(told.title).toContain(
        "needs Urdu updated after the French change"
      );
      await notices().markRead({ userId: "tara", ids: [told.id] });

      // The French title cleared: a change of the source her title is behind, which it still is.
      await save(id, "fr", { title: "" }, "finn");

      const again = await onlyItemOf("tara");
      expect(again.id).toBe(told.id);
      expect(again.readAt).toBeNull();
    });

    it("keeps what an item told of each source a translation is made from", async () => {
      await boot(dialect);
      await person(app(), "tara", EDITS);
      await person(app(), "finn", EDITS);
      await person(app(), "pat", EDITS);
      const id = await aboutUs();
      await save(id, "fr", { body: "Nous" }, "finn");
      const french = await handler().getEntry({
        collectionName: "pages",
        entryId: id,
        locale: "fr",
        overrideAccess: true,
      });
      // Tara's Urdu title is made from the English, her body copied from the French.
      await save(
        id,
        "ur",
        {
          title: "Hamare bare mein",
          body: "Nous",
          _provenance: {
            body: {
              origin: "copy",
              sourceLocale: "fr",
              sourceRevision: (french.data as Record<string, unknown>)._rev,
            },
          },
        },
        "tara"
      );
      await save(id, "en", { title: "About" }, "pat");
      const told = await onlyItemOf("tara");
      await notices().markRead({ userId: "tara", ids: [told.id] });
      await save(id, "fr", { body: "Nous faisons" }, "finn");
      const toldAgain = await onlyItemOf("tara");
      expect(toldAgain.readAt).toBeNull();
      await notices().markRead({ userId: "tara", ids: [toldAgain.id] });

      // The English saved again as it is: what her item told of it still stands.
      await save(id, "en", { title: "About" }, "pat");

      expect((await onlyItemOf("tara")).readAt).not.toBeNull();
    });

    it("tells again once a translation is made from another source that then changes", async () => {
      await boot(dialect);
      await person(app(), "tara", EDITS);
      await person(app(), "finn", EDITS);
      await person(app(), "pat", EDITS);
      const id = await aboutUs();
      await save(id, "ur", { title: "Hamare bare mein" }, "tara");
      await save(id, "en", { title: "About" }, "pat");
      const told = await onlyItemOf("tara");
      await notices().markRead({ userId: "tara", ids: [told.id] });

      // Tara's title copied from the French instead, as it stands.
      await save(id, "fr", { title: "À propos" }, "finn");
      const french = await handler().getEntry({
        collectionName: "pages",
        entryId: id,
        locale: "fr",
        overrideAccess: true,
      });
      await save(
        id,
        "ur",
        {
          title: "À propos",
          _provenance: {
            title: {
              origin: "copy",
              sourceLocale: "fr",
              sourceRevision: (french.data as Record<string, unknown>)._rev,
            },
          },
        },
        "tara"
      );
      // The French moves on: what her title is behind now is new to her item.
      await save(id, "fr", { title: "Qui sommes-nous" }, "finn");

      const again = await onlyItemOf("tara");
      expect(again.id).toBe(told.id);
      expect(again.readAt).toBeNull();
    });

    it("tells nobody of a language the site no longer has", async () => {
      await boot(dialect);
      await person(app(), "tara", EDITS);
      await person(app(), "pat", EDITS);
      const id = await aboutUs();
      // German, which the site has since removed: Settings keeps its content and records, and Tara
      // wrote it, made from English as it no longer stands.
      await app().adapter.insert(TRANSLATION_PROVENANCE_TABLE, {
        id: crypto.randomUUID(),
        scopeKind: "collection",
        scopeSlug: "pages",
        entryId: id,
        locale: "de",
        partState: "live",
        fieldPath: "body",
        valueFingerprint: "kept-german-body",
        origin: "person",
        actorKind: "user",
        actorId: "tara",
        sourceLocale: "en",
        sourceFingerprint: SOURCE_FINGERPRINT_MOVED,
        writtenAt: new Date(),
      });

      await save(id, "en", { body: "We make better things." }, "pat");

      expect(await stored()).toEqual([]);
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
      expect((await onlyItemOf("tara")).readAt).not.toBeNull();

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

    it("tells again once a source taken down and changed as a draft is published again", async () => {
      await boot(dialect);
      await person(app(), "tara", EDITS);
      await person(app(), "pat", EDITS);
      const created = (await app().nextly.create({
        collection: "articles",
        locale: "en",
        data: {
          title: "About us",
          body: "We make things.",
          status: "published",
        },
      })) as unknown as { item: { id: string } };
      const id = created.item.id;
      await save(id, "ur", { body: "Hum" }, "tara", "articles");
      await save(
        id,
        "en",
        { body: "We make better things." },
        "pat",
        "articles"
      );
      const told = await onlyItemOf("tara");
      await notices().markRead({ userId: "tara", ids: [told.id] });

      // The English taken down, and changed while it is a draft: nobody is told yet.
      await save(id, "en", { status: "draft" }, "pat", "articles");
      await save(
        id,
        "en",
        { body: "We make the best things." },
        "pat",
        "articles"
      );
      expect((await onlyItemOf("tara")).readAt).not.toBeNull();

      // Published again, with no text written: the English Tara is behind is new to her.
      await save(id, "en", { status: "published" }, "pat", "articles");
      const again = await onlyItemOf("tara");
      expect(again.id).toBe(told.id);
      expect(again.readAt).toBeNull();
    });

    it("tells a draft's translators once every language of it is published at once", async () => {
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
      await save(
        id,
        "en",
        { body: "We make better things." },
        "pat",
        "articles"
      );
      expect(await stored()).toEqual([]);

      // "Publish all languages": every status moves, and no text is written with it.
      const published = await handler().publishAllLocales({
        collectionName: "articles",
        entryId: id,
        overrideAccess: true,
        data: { _overwrite: true },
      });
      expect(published.success).toBe(true);

      expect(await itemsOf("tara")).toEqual([
        expect.objectContaining({
          title: title("Urdu"),
          subject: expect.objectContaining({
            link: `/admin/collections/articles/${id}?locale=ur`,
          }),
        }),
      ]);
    });

    it("tells a draft's translators once a save to every language publishes it", async () => {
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
      await save(
        id,
        "en",
        { body: "We make better things." },
        "pat",
        "articles"
      );
      expect(await stored()).toEqual([]);

      // A save to every language that moves its status alone: no text is written with it.
      await save(id, "*", { status: "published" }, "pat", "articles");

      expect((await onlyItemOf("tara")).title).toBe(title("Urdu"));
    });

    it("tells a draft Single's translators once a save to every language publishes it", async () => {
      await boot(dialect);
      await person(app(), "tara", EDITS);
      await person(app(), "pat", EDITS);
      await saveMasthead("en", { tagline: "Hello" }, "pat", "notice");
      await saveMasthead("ur", { tagline: "Salam" }, "tara", "notice");
      await saveMasthead("en", { tagline: "Hello there" }, "pat", "notice");
      expect(await stored()).toEqual([]);

      await saveMasthead("*", { status: "published" }, "pat", "notice");

      expect((await onlyItemOf("tara")).title).toBe(
        "“Notice” needs Urdu updated after the English change"
      );
    });

    it("tells a draft Single's translators once every language of it is published at once", async () => {
      await boot(dialect);
      await person(app(), "tara", EDITS);
      await person(app(), "pat", EDITS);
      await saveMasthead("en", { tagline: "Hello" }, "pat", "notice");
      await saveMasthead("ur", { tagline: "Salam" }, "tara", "notice");
      await saveMasthead("en", { tagline: "Hello there" }, "pat", "notice");
      expect(await stored()).toEqual([]);

      const published = await container
        .get<SingleEntryService>("singleEntryService")
        .publishAllLocales("notice", {
          overrideAccess: true,
          data: { _overwrite: true },
        });
      expect(published.success, JSON.stringify(published)).toBe(true);

      expect(await itemsOf("tara")).toEqual([
        expect.objectContaining({
          title: "“Notice” needs Urdu updated after the English change",
          subject: expect.objectContaining({
            link: "/admin/singles/notice?locale=ur",
          }),
        }),
      ]);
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
      expect((await onlyItemOf("tara")).readAt).not.toBeNull();
      expect((await onlyItemOf("uma")).readAt).not.toBeNull();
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

      expect((await onlyItemOf("tara")).readAt).not.toBeNull();
    });

    it("withholds the document's title from a translator who may no longer read it", async () => {
      await boot(dialect);
      await person(app(), "tara", EDITS);
      await person(app(), "pat", EDITS);
      const id = await aboutUs();
      await save(id, "ur", { body: "Hum" }, "tara");
      await save(id, "en", { body: "We make better things." }, "pat");
      expect((await onlyItemOf("tara")).title).toBe(title("Urdu"));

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
    it("tells nobody of a language saved while the document is taken down, and tells them once it is published again", async () => {
      await boot(dialect);
      await person(app(), "tara", EDITS);
      await person(app(), "finn", EDITS);
      await person(app(), "pat", EDITS);
      const created = (await app().nextly.create({
        collection: "articles",
        locale: "en",
        data: { title: "About us", body: "We make things.", status: "draft" },
      })) as unknown as { item: { id: string } };
      const id = created.item.id;
      const publishAll = async () => {
        const result = await handler().publishAllLocales({
          collectionName: "articles",
          entryId: id,
          overrideAccess: true,
          data: { _overwrite: true },
        });
        expect(result.success).toBe(true);
      };
      await save(id, "fr", { body: "Nous" }, "finn", "articles");
      const french = await handler().getEntry({
        collectionName: "articles",
        entryId: id,
        locale: "fr",
        overrideAccess: true,
      });
      // Tara's Urdu body is copied from the French.
      await save(
        id,
        "ur",
        {
          body: "Nous",
          _provenance: {
            body: {
              origin: "copy",
              sourceLocale: "fr",
              sourceRevision: (french.data as Record<string, unknown>)._rev,
            },
          },
        },
        "tara",
        "articles"
      );
      await publishAll();
      // The document taken down by its main row: the French, still marked published, is hidden.
      await save(id, "en", { status: "draft" }, "pat", "articles");

      await save(id, "fr", { body: "Nous faisons" }, "finn", "articles");

      // Nobody can read the French change yet, so nobody is told of it.
      expect(await itemsOf("tara")).toEqual([]);

      await publishAll();

      expect((await onlyItemOf("tara")).title).toBe(
        "“About us” needs Urdu updated after the French change"
      );
    });

    it("tells the translators of a document without Draft/Published, whatever its own field named status holds", async () => {
      await boot(dialect);
      await person(app(), "tara", EDITS);
      await person(app(), "pat", EDITS);
      const created = (await app().nextly.create({
        collection: "tickets",
        locale: "en",
        data: { title: "Printer jam", status: "closed" },
      })) as unknown as { item: { id: string } };
      const id = created.item.id;
      await save(id, "ur", { title: "Printer phans gaya" }, "tara", "tickets");

      await save(id, "en", { title: "Printer jam, again" }, "pat", "tickets");

      expect((await onlyItemOf("tara")).title).toBe(
        "“Printer jam, again” needs Urdu updated after the English change"
      );
    });

    describe("asks each translator's own access", () => {
      it("tells a translator only of the languages they may still update", async () => {
        await boot(dialect);
        await person(app(), "farah", EDITS);
        await person(app(), "pat", EDITS);
        const id = await note();
        await save(id, "ur", { title: "Hamare notes" }, "farah", "notes");
        await save(id, "fr", { title: "Nos notes" }, "farah", "notes");
        // French is hers to edit, Urdu no longer.
        refused.update.set("farah", ["ur"]);

        await save(id, "en", { title: "Our notes" }, "pat", "notes");

        expect(await stored()).toEqual([
          expect.objectContaining({
            userId: "farah",
            subjectId: `fr:collection:notes:${id}`,
          }),
        ]);
      });

      it("tells nobody of a note the update rule refuses them, and still of another", async () => {
        await boot(dialect);
        await person(app(), "rhea", EDITS);
        await person(app(), "pat", EDITS);
        const refusedNote = await note("Refused notes", "closed");
        const openNote = await note("Open notes", "open");
        await save(
          refusedNote,
          "ur",
          { title: "Mana", team: "closed" },
          "rhea",
          "notes"
        );
        await save(
          openNote,
          "ur",
          { title: "Khula", team: "open" },
          "rhea",
          "notes"
        );
        // Her rule's filter lets her update the open team's notes alone.
        refused.teamOnly.set("rhea", "open");

        await save(
          refusedNote,
          "en",
          { title: "Refused, again" },
          "pat",
          "notes"
        );
        await save(openNote, "en", { title: "Open, again" }, "pat", "notes");

        expect(await stored()).toEqual([
          expect.objectContaining({
            userId: "rhea",
            subjectId: `ur:collection:notes:${openNote}`,
          }),
        ]);
      });

      it("tells a deactivated account nothing, and an active one beside it", async () => {
        await boot(dialect);
        await person(app(), "dana", EDITS, { active: false });
        await person(app(), "tara", EDITS);
        await person(app(), "pat", EDITS);
        const id = await aboutUs();
        await save(id, "ur", { title: "Hamare bare mein" }, "dana");
        await save(id, "fr", { title: "À propos" }, "tara");

        await save(id, "en", { title: "About us, again" }, "pat");

        expect(await stored()).toEqual([
          expect.objectContaining({
            userId: "tara",
            subjectId: `fr:collection:pages:${id}`,
          }),
        ]);
      });

      it("leaves out of the daily summary an item its reader may no longer read", async () => {
        await boot(dialect);
        await person(app(), "uzma", EDITS);
        await person(app(), "finn", EDITS);
        await person(app(), "pat", EDITS);
        const id = await note();
        await save(id, "ur", { title: "Hamare notes" }, "uzma", "notes");
        await save(id, "fr", { title: "Nos notes" }, "finn", "notes");
        await save(id, "en", { title: "Our notes" }, "pat", "notes");
        expect(await itemsOf("uzma")).toHaveLength(1);
        // Told, then no longer let read the note in any language.
        refused.read.set("uzma", ["en", "ur", "fr"]);

        expect(await dailySummaryOf("uzma")).toEqual([]);
        // The summary itself goes: Finn, who may read the note, is told of it.
        const [finns, ...more] = await dailySummaryOf("finn");
        expect(more).toEqual([]);
        expect(finns).toContain(noteTitle("Our notes", "French"));
      });
    });

    describe("names the document as its translator may read it", () => {
      it("names it in their own language, with its link, to someone who may read only that", async () => {
        await boot(dialect);
        await person(app(), "uzma", EDITS);
        await person(app(), "pat", EDITS);
        const id = await note();
        await save(
          id,
          "ur",
          { title: "Hamare notes", body: "Hum" },
          "uzma",
          "notes"
        );
        refused.read.set("uzma", ["en", "fr"]);

        await save(id, "en", { body: "We meet on Tuesdays." }, "pat", "notes");

        const item = await onlyItemOf("uzma");
        expect(item.title).toBe(noteTitle("Hamare notes"));
        expect(item.subject?.link).toBe(
          `/admin/collections/notes/${id}?locale=ur`
        );
      });

      it("names it by the changed language's title to someone who may read both", async () => {
        await boot(dialect);
        await person(app(), "tara", EDITS);
        await person(app(), "pat", EDITS);
        const id = await note();
        // The Urdu has a title of its own, which the item does not use.
        await save(
          id,
          "ur",
          { title: "Hamare notes", body: "Hum" },
          "tara",
          "notes"
        );

        await save(
          id,
          "en",
          { title: "Our notes", body: "We meet on Tuesdays." },
          "pat",
          "notes"
        );

        expect((await onlyItemOf("tara")).title).toBe(noteTitle("Our notes"));
      });

      // Their own read of the language shows what the language's fallback fills in, here the
      // default language's title: the same read the rule let them make.
      it("names it as their own language's read shows it to someone who may read only that, where it has no title", async () => {
        await boot(dialect);
        await person(app(), "uzma", EDITS);
        await person(app(), "pat", EDITS);
        const id = await note();
        await save(id, "ur", { body: "Hum" }, "uzma", "notes");
        refused.read.set("uzma", ["en", "fr"]);

        await save(id, "en", { body: "We meet on Tuesdays." }, "pat", "notes");

        const item = await onlyItemOf("uzma");
        expect(item.title).toBe(noteTitle("Team notes"));
        expect(item.subject?.link).toBe(
          `/admin/collections/notes/${id}?locale=ur`
        );
      });

      it("names it to nobody who may read it in neither language", async () => {
        await boot(dialect);
        await person(app(), "uzma", EDITS);
        await person(app(), "pat", EDITS);
        const id = await note();
        await save(
          id,
          "ur",
          { title: "Hamare notes", body: "Hum" },
          "uzma",
          "notes"
        );
        await save(id, "en", { body: "We meet on Tuesdays." }, "pat", "notes");
        expect(await itemsOf("uzma")).toHaveLength(1);
        // Still let read French, but neither the language changed nor her own.
        refused.read.set("uzma", ["en", "ur"]);

        const [withheld, ...more] = await itemsOf("uzma");
        expect(more).toEqual([]);
        expect(withheld.title).not.toContain("notes");
        expect(withheld.subject?.link ?? null).toBeNull();
      });
    });

    it("tells nobody of a change made with their own API key", async () => {
      await boot(dialect);
      await person(app(), "tara", EDITS);
      await person(app(), "pat", EDITS);
      const id = await aboutUs();
      await save(id, "ur", { title: "Hamare bare mein" }, "tara");
      // Pat translated the French, then publishes the English with a key Pat made.
      await save(id, "fr", { title: "À propos" }, "pat");
      const key = await keyOf("pat");

      const result = await handler().updateEntry(
        {
          collectionName: "pages",
          entryId: id,
          overrideAccess: true,
          locale: "en",
          user: { id: "pat" },
          actor: { type: "apiKey", id: key },
        },
        { title: "About us, again", _overwrite: true }
      );
      expect(result.success).toBe(true);

      expect(await itemsOf("pat")).toEqual([]);
      expect((await onlyItemOf("tara")).title).toBe(
        "“About us, again” needs Urdu updated after the English change"
      );
    });
    describe("never waits on a check that does not answer", () => {
      it("skips a translator whose update rule never answers, and still tells the others", async () => {
        settlementDeadlinesForTests({ personMs: 200, waitMs: 5_000 });
        await boot(dialect);
        await person(app(), "sam", EDITS);
        await person(app(), "tara", EDITS);
        await person(app(), "pat", EDITS);
        const id = await note();
        await save(id, "ur", { title: "Hamare notes" }, "sam", "notes");
        await save(id, "fr", { title: "Nos notes" }, "tara", "notes");
        refused.stalled.add("sam");

        await save(id, "en", { title: "Our notes" }, "pat", "notes");

        expect(await itemsOf("sam")).toEqual([]);
        expect(await itemsOf("tara")).toHaveLength(1);
      }, 15_000);

      it("returns from the change before a long settlement ends, which still tells the others", async () => {
        settlementDeadlinesForTests({ personMs: 1_000, waitMs: 200 });
        await boot(dialect);
        await person(app(), "sam", EDITS);
        await person(app(), "sky", EDITS);
        await person(app(), "tara", EDITS);
        await person(app(), "pat", EDITS);
        const id = await note();
        await save(id, "ur", { title: "Hamare notes" }, "sam", "notes");
        await save(id, "ur", { body: "Hum" }, "sky", "notes");
        await save(id, "fr", { title: "Nos notes" }, "tara", "notes");
        refused.stalled.add("sam");
        refused.stalled.add("sky");

        await save(
          id,
          "en",
          { title: "Our notes", body: "We meet on Tuesdays." },
          "pat",
          "notes"
        );

        // The change has returned while its settlement, held by the checks that never answer,
        // is still under way.
        expect(settlementsRunningForTests()).toBeGreaterThan(0);
        await settledForTests();
        expect(await itemsOf("tara")).toHaveLength(1);
        expect(await itemsOf("sam")).toEqual([]);
      }, 20_000);
    });

    it("tells nobody of a change made with a key whose id is its owner's", async () => {
      await boot(dialect);
      await person(app(), "tara", EDITS);
      await person(app(), "pat", EDITS);
      const id = await aboutUs();
      await save(id, "ur", { title: "Hamare bare mein" }, "tara");
      await save(id, "fr", { title: "À propos" }, "pat");

      // A key whose own id was not resolved is named by its owner's user id.
      const result = await handler().updateEntry(
        {
          collectionName: "pages",
          entryId: id,
          overrideAccess: true,
          locale: "en",
          user: { id: "pat" },
          actor: { type: "apiKey", id: "pat" },
        },
        { title: "About us, again", _overwrite: true }
      );
      expect(result.success).toBe(true);

      expect(await itemsOf("pat")).toEqual([]);
      expect(await itemsOf("tara")).toHaveLength(1);
    });

    it("names nothing in an item for a language the site no longer has, which can still be read and done", async () => {
      await boot(dialect);
      await person(app(), "tara", EDITS);
      const id = await aboutUs();
      // An item for German, which the site has since removed.
      await notices().record({
        kind: TRANSLATION_OUT_OF_DATE_NOTICE,
        userId: "tara",
        subjectId: `de:collection:pages:${id}`,
        occurrence: TRANSLATION_OUT_OF_DATE_OCCURRENCE,
        data: { locale: "de", source: "en", behind: "kept" },
      });

      const item = await onlyItemOf("tara");
      expect(item.title).not.toContain("About us");
      expect(item.subject?.link ?? null).toBeNull();
      // Not said to be deleted: the document is there.
      expect(item.subject?.gone ?? false).toBe(false);

      await notices().markRead({ userId: "tara", ids: [item.id] });
      expect((await onlyItemOf("tara")).readAt).not.toBeNull();
      await notices().markDone({ userId: "tara", ids: [item.id] });
      expect(await itemsOf("tara")).toEqual([]);
    });
  }
);
