/**
 * A save asked to stay a draft leaves what visitors see as it was, or is refused with nothing
 * written: on an entry's and a Single's update and on both creates, whatever a hook sets last.
 *
 * Every refused save is made again without the condition, and then changes what visitors see. So a
 * row is red where the condition is not asked, and where the save would have failed anyway.
 */
process.env.NEXTLY_SECRET =
  process.env.NEXTLY_SECRET ??
  "test-secret-must-be-at-least-32-characters-long!!";

import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";

import { perLanguageStorageSuite } from "../../../__tests__/storage-layout";
import {
  defineCollection,
  defineFieldGroup,
  defineSingle,
  fieldGroup,
  number,
  password,
  text,
} from "../../../config";
import { describeEachDialect } from "../../../plugins/__tests__/helpers/dialect-matrix";
import {
  createTestNextly,
  type TestNextly,
} from "../../../plugins/test-nextly";
import type { CollectionsHandler } from "../../../services/collections-handler";
import type { CollectionEntryService } from "../../../services/collections/collection-entry-service";
import { seedLiveAuthor } from "../../releases/__tests__/helpers/live-author";
import {
  ANY_EDITABLE_STATE,
  scheduleAsItStands,
} from "../../releases/__tests__/helpers/release-writes";
import { ReleasesRepository } from "../../releases/releases-repository";
import { stayingDraft } from "../stays-draft";

perLanguageStorageSuite();

const DRAFTS = "sad_drafts";
const STATES = "sad_states";
const PLAIN = "sad_plain";
const LOCKED = "sad_locked";
const WORDS = "sad_words";
const HOME = "sad_home";
const FRESH = "sad_fresh";
const ALWAYS = "sad_always";
/** Singles with a text and a status of each language's own. */
const VERSE = "sad_verse";
const PLANNED = "sad_planned";
const CARD = "sad_card";
const BANNER = "sad_banner";

type Doc = Record<string, unknown>;
type Outcome = "saved" | { status: number; message: string };

const trusted = { overrideAccess: true } as const;
const drafts = { status: true, versions: { drafts: true } } as const;
/** Read by visitors, so a test can ask what they see. */
const open = { access: { read: () => true } };

/** The status the last hook of a save sets, where a test asks for one. */
let hookSets: string | undefined;
/** The key it sets it under. */
let hookKey = "status";
const hooks = {
  beforeChange: [
    ({ data }: { data?: Doc }) =>
      hookSets === undefined ? data : { ...data, [hookKey]: hookSets },
  ],
};

describeEachDialect("a save that stays a draft", dialect => {
  let t: TestNextly;

  beforeAll(async () => {
    const fields = () => [
      text({ name: "title" }),
      fieldGroup({ name: "card", component: CARD }),
    ];
    t = await createTestNextly({
      dialect,
      seedPublic: true,
      localization: { locales: ["en", "de"], defaultLocale: "en" },
      fieldGroups: [
        defineFieldGroup({ slug: CARD, fields: [text({ name: "note" })] }),
        // Its text is each language's own.
        defineFieldGroup({
          slug: BANNER,
          localized: true,
          fields: [text({ name: "note" })],
        }),
      ],
      collections: [
        defineCollection({
          slug: DRAFTS,
          ...drafts,
          ...open,
          hooks,
          fields: fields(),
        }),
        defineCollection({
          slug: STATES,
          status: true,
          ...open,
          hooks,
          fields: fields(),
        }),
        // Its own field goes by the name of the lifecycle's.
        defineCollection({
          slug: PLAIN,
          fields: [text({ name: "title" }), text({ name: "status" })],
        }),
        // A password in reach keeps an entry from holding a draft.
        defineCollection({
          slug: LOCKED,
          ...drafts,
          ...open,
          fields: [text({ name: "title" }), password({ name: "pin" })],
        }),
        defineCollection({
          slug: WORDS,
          localized: true,
          status: true,
          ...open,
          hooks,
          fields: [
            text({ name: "title", localized: true }),
            number({ name: "price" }),
            fieldGroup({ name: "banner", component: BANNER }),
          ],
        }),
      ],
      singles: [
        defineSingle({ slug: HOME, ...drafts, hooks, fields: fields() }),
        defineSingle({ slug: FRESH, ...drafts, fields: fields() }),
        defineSingle({ slug: ALWAYS, fields: [text({ name: "title" })] }),
        ...[VERSE, PLANNED].map(slug =>
          defineSingle({
            slug,
            localized: true,
            status: true,
            fields: [text({ name: "title", localized: true })],
          })
        ),
      ],
    });
    expect(t.adapter.dialect).toBe(dialect);
  }, 300_000);
  afterEach(() => {
    hookSets = undefined;
    hookKey = "status";
  });
  afterAll(async () => {
    await t?.destroy();
  });

  const entries = () =>
    (
      t.getService("collectionsHandler") as CollectionsHandler
    ).getEntryService() as CollectionEntryService;

  const outcomeOf = async (work: () => Promise<unknown>): Promise<Outcome> => {
    try {
      await work();
      return "saved";
    } catch (error) {
      const e = error as { statusCode?: number; publicMessage?: string };
      if (e.statusCode === undefined) throw error;
      return { status: e.statusCode, message: String(e.publicMessage) };
    }
  };
  /** What `read` answers, or null where there is nothing to read. */
  const foundBy = async <T>(read: () => Promise<T>): Promise<T | null> => {
    try {
      return await read();
    } catch (error) {
      if ((error as { statusCode?: number }).statusCode === 404) return null;
      throw error;
    }
  };
  /** Everything a save could leave: each row, its languages, field groups, versions and history. */
  const everything = async (): Promise<string> => {
    const kept: Doc = {};
    for (const table of [
      ...[DRAFTS, STATES, PLAIN, LOCKED, WORDS].flatMap(slug => [
        `dc_${slug}`,
        `dc_${slug}_locales`,
      ]),
      ...[HOME, FRESH, ALWAYS, VERSE, PLANNED].flatMap(slug => [
        `single_${slug}`,
        `single_${slug}_locales`,
      ]),
      `fg_${CARD}`,
      `fg_${CARD}_locales`,
      `fg_${BANNER}`,
      `fg_${BANNER}_locales`,
      "nextly_versions",
      "nextly_content_events",
    ]) {
      if (!(await t.adapter.tableExists(table))) continue;
      kept[table] = (await t.adapter.select<Doc>(table, {}))
        .map(row => JSON.stringify(row))
        .sort();
    }
    expect(Object.keys(kept)).toEqual(
      expect.arrayContaining(["nextly_versions", `fg_${BANNER}_locales`])
    );
    return JSON.stringify(kept);
  };

  /** One save, asked to stay a draft or not. */
  type Save = (ask: <T extends object>(args: T) => T) => Promise<unknown>;
  const plainly = <T extends object>(args: T): T => args;

  const REFUSED = {
    status: 409,
    message:
      "This would change what visitors see, and only a draft can be saved here. Nothing was saved.",
  };
  const NO_DRAFTS = {
    status: 409,
    message:
      "Nothing can be saved here as a draft: Draft/Published is off, so visitors would see the change at once. Nothing was saved.",
  };
  /** Refused with nothing written, and made without the condition. */
  const isRefused = async (save: Save, refusal: Outcome = REFUSED) => {
    const before = await everything();
    expect(await outcomeOf(() => save(stayingDraft))).toEqual(refusal);
    expect(await everything()).toBe(before);
    expect(await outcomeOf(() => save(plainly))).toBe("saved");
    expect(await everything()).not.toBe(before);
  };

  const make = async (collection: string, data: Doc): Promise<string> => {
    const { item } = await t.nextly.create({ collection, data, ...trusted });
    return String((item as Doc).id);
  };
  const update =
    (collection: string, id: string, data: Doc, locale?: string): Save =>
    ask =>
      t.nextly.update(
        ask({
          collection,
          id,
          data: { ...data, _overwrite: true },
          ...(locale === undefined ? {} : { locale }),
          ...trusted,
        })
      );
  const updateSingle =
    (slug: string, data: Doc, locale?: string): Save =>
    ask =>
      t.nextly.updateSingle(
        ask({
          slug,
          data: { ...data, _overwrite: true },
          ...(locale === undefined ? {} : { locale }),
          ...trusted,
        })
      );
  let planner: string | undefined;
  /** Plans a release of a whole document whose time has come, and that no run has made yet. */
  const releaseDue = async (
    scopeKind: "collection" | "single",
    scopeSlug: string,
    entryId: string
  ) => {
    const repo = new ReleasesRepository(t.adapter);
    // The site's first account, its super-admin: a release whose planner may
    // not publish stops.
    planner ??= await seedLiveAuthor(t);
    const createdBy = planner;
    const release = await repo.createRelease({ title: "Launch", createdBy });
    await repo.addMember(
      {
        releaseId: release.id,
        scopeKind,
        scopeSlug,
        entryId,
        locale: null,
        action: "publish",
        createdBy,
      },
      ANY_EDITABLE_STATE
    );
    const past = new Date("2020-01-01T00:00:00.000Z");
    await scheduleAsItStands(repo, release.id, past, "UTC");
  };
  /** The title a visitor reads, or null where they are shown none. */
  const shown = async (
    collection: string,
    id: string,
    locale = "en"
  ): Promise<unknown> => {
    const { items } = await t.nextly.find({
      collection,
      where: { id: { equals: id } },
      locale,
      fallbackLocale: false,
      overrideAccess: false,
    } as never);
    return (items[0] as Doc | undefined)?.title ?? null;
  };

  const card = { note: "new" };

  describe("an entry's update", () => {
    it("is held beside the live entry, or kept on one nobody sees", async () => {
      const live = await make(DRAFTS, { title: "Live", status: "published" });
      await update(DRAFTS, live, { title: "Next", card })(stayingDraft);
      expect(await shown(DRAFTS, live)).toBe("Live");

      const waiting = await make(STATES, { title: "Draft" });
      await update(STATES, waiting, { title: "Next", card })(stayingDraft);
      expect(await shown(STATES, waiting)).toBeNull();
      expect(
        await t.nextly.findByID({
          collection: STATES,
          id: waiting,
          status: "all",
          ...trusted,
        } as never)
      ).toMatchObject({ title: "Next" });
    });

    it.each([
      ["whose collection keeps no waiting draft", STATES],
      ["whose fields allow no waiting draft", LOCKED],
    ])("is refused over a live entry %s", async (_, collection) => {
      const id = await make(collection, { title: "Live", status: "published" });
      await isRefused(update(collection, id, { title: "Next" }));
      expect(await shown(collection, id)).toBe("Next");
    });

    it.each([DRAFTS, STATES])(
      "is refused where a hook publishes it, in %s",
      async collection => {
        const id = await make(collection, { title: "Draft" });
        hookSets = "published";
        await isRefused(update(collection, id, { title: "Next", card }));
        expect(await shown(collection, id)).toBe("Next");
      }
    );

    it.each(["Status", "_status"])(
      "is refused where a hook publishes it as %s, in the default language and another",
      async key => {
        const id = await make(STATES, { title: "Draft" });
        const translated = await make(WORDS, { title: "Draft", price: 1 });
        hookKey = key;
        hookSets = "published";
        await isRefused(update(STATES, id, { title: "Next" }));
        expect(await shown(STATES, id)).toBe("Next");
        // In another language such a key puts nothing live, and is refused all the same: what the
        // hook asks for is judged, not what becomes of it.
        const german = update(WORDS, translated, { title: "Neu" }, "de");
        const before = await everything();
        expect(await outcomeOf(() => german(stayingDraft))).toEqual(REFUSED);
        expect(await everything()).toBe(before);
        await german(plainly);
        expect(await shown(WORDS, translated, "de")).toBeNull();
        expect(await shown(WORDS, translated)).toBeNull();
      }
    );

    it("is refused where it takes a live entry back to draft, sent so or by a hook", async () => {
      const sent = await make(DRAFTS, { title: "Live", status: "published" });
      await isRefused(update(DRAFTS, sent, { title: "N", status: "draft" }));
      expect(await shown(DRAFTS, sent)).toBeNull();

      const hooked = await make(DRAFTS, { title: "Live", status: "published" });
      hookSets = "draft";
      await isRefused(update(DRAFTS, hooked, { title: "Next" }));
      expect(await shown(DRAFTS, hooked)).toBeNull();
    });

    it("is refused without Draft/Published, whatever a field called status holds", async () => {
      const id = await make(PLAIN, { title: "Live", status: "draft" });
      await isRefused(update(PLAIN, id, { title: "Next" }), NO_DRAFTS);
    });

    it("may begin a language beside a live one, and not change what the live one shows", async () => {
      const id = await make(WORDS, {
        title: "Live",
        price: 1,
        status: "published",
      });
      await update(WORDS, id, { title: "Neu" }, "de")(stayingDraft);
      expect(await shown(WORDS, id)).toBe("Live");
      expect(await shown(WORDS, id, "de")).toBeNull();

      await isRefused(update(WORDS, id, { price: 2 }, "de"));
      await isRefused(update(WORDS, id, { title: "Next" }));
    });

    it("shows no visitor a field group's text in a language that isn't live, and writes none where it is", async () => {
      const id = await make(WORDS, {
        title: "Live",
        banner: { note: "Live note" },
        status: "published",
      });
      const german = (data: Doc) => update(WORDS, id, data, "de");
      const note = async (locale: string, over: Doc = {}) => {
        const { items } = await t.nextly.find({
          collection: WORDS,
          where: { id: { equals: id } },
          locale,
          overrideAccess: false,
          ...over,
        } as never);
        return ((items[0] as Doc | undefined)?.banner as Doc | null)?.note;
      };

      const begun = { title: "Neu", banner: { note: "Neue Notiz" } };
      await german(begun)(stayingDraft);
      expect(await note("de")).toBeUndefined();
      expect(await note("de", { ...trusted, status: "all" })).toBe(
        "Neue Notiz"
      );

      await german({ status: "published" })(plainly);
      expect(await note("de")).toBe("Neue Notiz");
      await isRefused(german({ banner: { note: "Andere Notiz" } }));
      expect(await note("de")).toBe("Andere Notiz");
      expect(await note("en")).toBe("Live note");
    });

    it("is refused over a draft that a due release shows already", async () => {
      const id = await make(STATES, { title: "Draft" });
      await releaseDue("collection", STATES, id);
      expect(await shown(STATES, id)).toBe("Draft");
      await isRefused(update(STATES, id, { title: "Next" }));
      expect(await shown(STATES, id)).toBe("Next");
    });

    it("is not made by a query, which can't carry the condition", async () => {
      const id = await make(STATES, { title: "Draft" });
      const before = await everything();
      expect(
        await outcomeOf(() =>
          t.nextly.update(
            stayingDraft({
              collection: STATES,
              where: { id: { equals: id } },
              data: { title: "Next", _overwrite: true },
              ...trusted,
            })
          )
        )
      ).toMatchObject({ status: 500 });
      expect(await everything()).toBe(before);
    });
  });

  describe("a create", () => {
    const direct =
      (collection: string, data: Doc): Save =>
      ask =>
        t.nextly.create(ask({ collection, data, ...trusted }));
    /** The create in a caller's transaction, which takes the condition as core hands it on. */
    const inTransaction =
      (collection: string, data: Doc): Save =>
      async ask => {
        const staysDraft = ask === (stayingDraft as typeof ask);
        const answer = await t.adapter.transaction(tx =>
          entries().createEntryInTransaction(
            tx,
            { collectionName: collection, ...trusted, staysDraft },
            data
          )
        );
        if (answer.success) return;
        throw Object.assign(new Error("refused"), {
          statusCode: answer.statusCode,
          publicMessage: answer.message,
        });
      };

    it.each([
      ["on its own", direct],
      ["in a caller's transaction", inTransaction],
    ])("%s makes a draft, and nothing live", async (_, create) => {
      await create(DRAFTS, { title: "Kept", card })(stayingDraft);
      await isRefused(create(DRAFTS, { title: "Sent", status: "published" }));
      await isRefused(create(PLAIN, { title: "Plain" }), NO_DRAFTS);
      hookSets = "published";
      await isRefused(create(DRAFTS, { title: "Hooked", card }));
    });
  });

  describe("a Single's update", () => {
    it("is kept as a draft on a Single nobody opened yet", async () => {
      await updateSingle(FRESH, { title: "First", card })(stayingDraft);
      expect(
        await t.nextly.findSingle({
          slug: FRESH,
          status: "all",
          ...trusted,
        } as never)
      ).toMatchObject({ title: "First", status: "draft" });
    });

    it("is refused where a hook publishes it or takes it down, and held otherwise", async () => {
      hookSets = "published";
      await isRefused(updateSingle(HOME, { title: "Live", card }));

      hookSets = undefined;
      await updateSingle(HOME, { title: "Next" })(stayingDraft);
      expect(
        await t.nextly.findSingle({
          slug: HOME,
          status: "published",
          ...trusted,
        } as never)
      ).toMatchObject({ title: "Live" });

      hookSets = "draft";
      await isRefused(updateSingle(HOME, { title: "Down" }));
    });

    it("is refused without Draft/Published", async () => {
      await isRefused(updateSingle(ALWAYS, { title: "Next" }), NO_DRAFTS);
    });

    /** The title visitors read of a Single in `locale`, or null where they are shown none. */
    const shownOf = async (slug: string, locale: string): Promise<unknown> => {
      const found = await foundBy(() =>
        t.nextly.findSingle({
          slug,
          locale,
          fallbackLocale: false,
          status: "published",
          createIfMissing: false,
          ...trusted,
        } as never)
      );
      return (found as Doc | null)?.title ?? null;
    };

    it("may begin a language beside a live one, and not change what a live one shows", async () => {
      await updateSingle(VERSE, { title: "Live", status: "published" })(
        plainly
      );
      await updateSingle(VERSE, { title: "Neu" }, "de")(stayingDraft);
      expect(await shownOf(VERSE, "en")).toBe("Live");
      expect(await shownOf(VERSE, "de")).toBeNull();

      await isRefused(updateSingle(VERSE, { title: "Next" }));
      await updateSingle(VERSE, { status: "published" }, "de")(plainly);
      await isRefused(updateSingle(VERSE, { title: "Neuer" }, "de"));
      expect(await shownOf(VERSE, "de")).toBe("Neuer");
    });

    it("is refused over a draft that a due release shows already, in each language", async () => {
      await updateSingle(PLANNED, { title: "Draft" })(plainly);
      await updateSingle(PLANNED, { title: "Entwurf" }, "de")(plainly);
      // The control: until a release holds it, both stay drafts.
      await updateSingle(PLANNED, { title: "Draft 2" })(stayingDraft);
      await updateSingle(PLANNED, { title: "Entwurf 2" }, "de")(stayingDraft);
      const found = await t.nextly.findSingle({
        slug: PLANNED,
        status: "all",
        ...trusted,
      } as never);
      await releaseDue("single", PLANNED, String((found as Doc).id));
      await isRefused(updateSingle(PLANNED, { title: "Next" }));
      await isRefused(updateSingle(PLANNED, { title: "Weiter" }, "de"));
    });
  });
});
