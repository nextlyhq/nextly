/**
 * A restore made on an earlier release could leave one language's text in the part every language
 * shares, for a field holding one of several field groups, at the top of the document or inside
 * another field group. Nothing there says whose text it is.
 *
 * So it is shown to no language and put live in none. A publish that meets it, while a language's
 * waiting change holds no text of its own for the field, is refused and says so: passed over, the
 * publish would answer that everything is live while the restored text is not. The broken readings
 * these cases separate show one language another's text, put it live there, or drop it unsaid; and
 * a refusal that outlives its way out would leave the document unpublishable.
 *
 * Each case makes the restore as it is made today, then stores the waiting change the way the
 * earlier release stored it.
 */
// Set before the harness boots: signing API keys reads it once.
process.env.NEXTLY_SECRET =
  process.env.NEXTLY_SECRET ??
  "test-secret-must-be-at-least-32-characters-long!!";

import { afterEach, describe, expect, it } from "vitest";

import {
  grantTo,
  userWhoMay,
} from "../../../__tests__/fixtures/permission-holders";
import { perLanguageStorageSuite } from "../../../__tests__/storage-layout";
import type { AuthenticatedScope } from "../../../auth/authenticated-scope";
import {
  defineCollection,
  defineFieldGroup,
  defineSingle,
  fieldGroup,
  number,
  text,
} from "../../../config";
import { definePlugin, type PluginContext } from "../../../plugins";
import { describeEachDialect } from "../../../plugins/__tests__/helpers/dialect-matrix";
import {
  createTestNextly,
  type TestNextly,
} from "../../../plugins/test-nextly";
import type { AccessRuleContext } from "../../../shared/types/access";

import { documentRequests, one, type Doc } from "./helpers/document-requests";
import { grantsNamed } from "../../../auth/__tests__/helpers/grants-named";

// The shared part and each language's own are held apart in this layout alone.
perLanguageStorageSuite();

const VERSIONS = "nextly_versions";
const published = { status: "published" };
const EARLIER = "first en";
/** An instance of its own, never stored before. */
const OTHER_ID = "8d0f7b9e-5a43-4c4e-9a52-2f3c1b6e7d10";
/** The one grant of a key that holds less than its owner. */
const NARROW = "read-narrow";

interface StoredVersion {
  id: string;
  locale: string | null;
  versionNo: number | null;
  isAutosave: unknown;
  snapshot: unknown;
}

/** Where the field sits: how it is declared, read, sent, and held in a waiting change. */
interface Place {
  /** The document's own field, which a refusal names. */
  field:
    | { name: string; component: string }
    | { name: string; components: string[] };
  leadIn: (doc: Doc) => Doc | undefined;
  /** What a save sends to put `value` where `doc` holds its instance. */
  sends: (doc: Doc, value: unknown) => Doc;
  /** A language's waiting share without the instance: what is left of it, if anything. */
  without: (share: Doc) => Doc;
}

/** How a discard made in code says who it is for. */
interface Caller {
  user?: { id: string };
  overrideAccess?: boolean;
  routeAuthorized?: boolean;
  authenticatedScope?: AuthenticatedScope;
}

const lead = { name: "lead", components: ["hero", "quote"] };
const AT_THE_TOP: Place = {
  field: lead,
  leadIn: doc => one(doc.lead),
  sends: (_doc, value) => ({ lead: value }),
  without: ({ lead: _lead, ...others }) => others,
};
const INSIDE: Place = {
  field: { name: "panel", component: "card" },
  leadIn: doc => one(one(doc.panel)?.lead),
  sends: (doc, value) => ({ panel: { ...one(doc.panel), lead: value } }),
  without: ({ panel, ...others }) => {
    if (panel === undefined) return others;
    const drop = ({ lead: _lead, ...rest }: Doc): Doc => rest;
    const share = one(panel) ?? {};
    // A language's share of a group holding one instance is kept by the instance's id: the
    // instance is taken out of each one it holds.
    const byInstance =
      !Object.hasOwn(share, "lead") &&
      Object.values(share).every(
        entry => typeof entry === "object" && entry !== null
      );
    return {
      ...others,
      panel: byInstance
        ? Object.fromEntries(
            Object.entries(share).map(([id, entry]) => [id, drop(entry as Doc)])
          )
        : drop(share),
    };
  },
};

const hero = (heading: string | null, size: number, id?: unknown): Doc => ({
  ...(id ? { id } : {}),
  _componentType: "hero",
  heading,
  size,
});
const parsed = (snapshot: unknown): Doc =>
  (typeof snapshot === "string" ? JSON.parse(snapshot) : snapshot) as Doc;

describeEachDialect("text a restore left in the shared part", dialect => {
  let t: TestNextly | undefined;
  let pluginVersions: PluginContext["services"]["versions"];

  afterEach(async () => {
    await t?.destroy();
    t = undefined;
  });

  /**
   * English live with "second en", its first version restored and waiting, its text in the shared
   * part. German is live with its own text, or with none.
   */
  async function restoredEarlier(
    kind: string,
    german: { text: string | null; title?: string },
    { field, leadIn, sends, without }: Place = AT_THE_TOP,
    /** Whether the document itself is translated; its field groups are, either way. */
    localized = true
  ) {
    const options = {
      localized,
      status: true,
      versions: { drafts: true },
      // "translator" may change German alone.
      access: {
        update: ({ user, locale }: AccessRuleContext) =>
          user?.id !== "translator" || locale === "de",
      },
      fields: [
        text({ name: "title" }),
        text({ name: "locked", localized: false }),
        // "reader" may not read this field. "helper", a visitor and a narrowed key may not change it,
        // nor "sibling" while the document is locked.
        fieldGroup({
          ...field,
          access: {
            read: ({ req }: AccessRuleContext) => req.user?.id !== "reader",
            update: ({ req, permissions, data }: AccessRuleContext) =>
              Boolean(req.user) &&
              req.user?.id !== "helper" &&
              !(req.user?.id === "sibling" && data?.locked === "yes") &&
              !permissions.includes(NARROW),
          },
        }),
      ],
    };
    t = await createTestNextly({
      dialect,
      plugins: [
        definePlugin({
          name: "@acme/history",
          version: "1.0.0",
          nextly: ">=0.0.1",
          init: ctx => {
            pluginVersions = ctx.services.versions;
          },
        }),
      ],
      fieldGroups: [
        defineFieldGroup({
          slug: "hero",
          localized: true,
          fields: [
            // "inner" may change the field holding the instance, but not this text inside it.
            text({
              name: "heading",
              access: {
                update: ({ req }: AccessRuleContext) =>
                  req.user?.id !== "inner",
              },
            }),
            number({ name: "size", localized: false }),
          ],
        }),
        defineFieldGroup({
          slug: "quote",
          localized: true,
          fields: [text({ name: "words" })],
        }),
        defineFieldGroup({
          slug: "card",
          localized: true,
          fields: [text({ name: "note" }), fieldGroup(lead)],
        }),
      ],
      collections: [defineCollection({ slug: "pages", ...options })],
      singles: [defineSingle({ slug: "home", ...options })],
      localization: { locales: ["en", "de"], defaultLocale: "en" },
    });
    const adapter = t.adapter;
    const requests = await documentRequests(t);
    const { send, ok, read, save, restore } = requests;

    const content = (
      heading: string | null,
      size: number,
      id?: unknown,
      doc: Doc = {}
    ) => ({
      title: "title",
      locked: "yes",
      ...sends(doc, hero(heading, size, id)),
      ...published,
    });
    let path = "singles/home";
    if (kind === "entry") {
      const { id } = await ok(
        send("POST", "collections/pages/entries", content(EARLIER, 1))
      );
      path = `collections/pages/entries/${String(id)}`;
    } else {
      await ok(save(path, "en", content(EARLIER, 1)));
    }
    const first = await read(path, "en");
    const stored = leadIn(first);
    await ok(save(path, "de", content(german.text, 1, stored?.id, first)));
    await ok(save(path, "en", content("second en", 2, stored?.id, first)));
    if (german.title) {
      await ok(save(path, "de", { title: german.title }));
    }
    const back = () =>
      restore(path, "en", version => leadIn(version)?.heading === EARLIER);
    await ok(back());

    const versions = async () =>
      (await adapter.select<StoredVersion>(VERSIONS, {})).filter(
        v => !v.isAutosave
      );
    const store = (id: string, values: Doc) =>
      adapter.update(VERSIONS, values, {
        and: [{ column: "id", op: "=", value: id }],
      });
    // The earlier release kept the whole instance, its text included and in a list, in the shared
    // part, and named the field in no language's.
    const waiting = (await versions()).filter(v => v.versionNo === null);
    const shared = waiting.find(v => v.locale === null);
    expect(shared, "the restore changed the shared part").toBeDefined();
    expect(waiting.map(v => v.locale)).toContain("en");
    for (const draft of waiting) {
      const snapshot = parsed(draft.snapshot);
      const left = [hero(EARLIER, 1, stored?.id)];
      const held =
        draft === shared
          ? { ...snapshot, ...sends(snapshot, left) }
          : without(snapshot);
      await store(draft.id, { snapshot: JSON.stringify(held) });
    }

    /** Whether any waiting change still holds the text the restore left. */
    const leftOver = async () =>
      (await versions()).some(
        v =>
          v.versionNo === null && JSON.stringify(v.snapshot).includes(EARLIER)
      );
    const heading = async (locale: string, more = "") =>
      leadIn(await read(path, locale, more))?.heading ?? null;
    const waitingText = (locale: string) => heading(locale, "&draft=1");
    const live = async () => ({
      en: await heading("en"),
      de: await heading("de"),
    });
    return {
      ...requests,
      path,
      field: field.name,
      leadIn,
      sends,
      live,
      waitingText,
      leftOver,
      back,
    };
  }

  type Site = Awaited<ReturnType<typeof restoredEarlier>>;

  /** The same document, read and changed by `id`, who may do no more than its rules let them. */
  const as = async (id: string, site: Site): Promise<Site> => {
    const on = ["pages", "home"];
    await userWhoMay(t!, id, "read", on);
    for (const action of ["update", "publish"]) {
      await grantTo(t!, id, action, on);
    }
    return { ...site, ...(await documentRequests(t!, id)) };
  };

  /** An earlier release's discard took English's change and left the shared part behind. */
  const discardedEarlier = async (site: Site) => {
    await t!.adapter.delete(VERSIONS, {
      and: [
        { column: "locale", op: "=", value: "en" },
        { column: "versionNo", op: "IS NULL" },
      ],
    });
    expect(await site.leftOver()).toBe(true);
  };
  const own = { text: "own de" };
  const unchanged = { en: "second en", de: "own de" };

  /** Every way the waiting change can be published, as each is asked for. */
  const WAYS: [string, (site: Site) => ReturnType<Site["send"]>][] = [
    [
      "the form, sending what it shows",
      async ({ read, save, sends, leadIn, path }) => {
        const shown = await read(path, "en", "&draft=1");
        const { title } = shown;
        const lead = sends(shown, leadIn(shown));
        return save(path, "en", { title, ...lead, ...published });
      },
    ],
    ["its status alone", ({ save, path }) => save(path, "en", published)],
    [
      "its language and the shared fields",
      ({ publish, path }) => publish(path, { locales: ["en"], shared: true }),
    ],
    [
      "its language alone",
      ({ publish, path }) => publish(path, { locales: ["en"], shared: false }),
    ],
    [
      "the shared fields alone",
      ({ publish, path }) => publish(path, { locales: [], shared: true }),
    ],
    [
      "every language",
      ({ publish, path }) => publish(path, { locales: "all" }),
    ],
  ];
  const everyLanguage = WAYS[WAYS.length - 1][1];

  const refused = async (answer: ReturnType<Site["send"]>) => {
    const { status, json } = await answer;
    const said = JSON.stringify(json);
    expect(status, said).toBe(409);
    return said;
  };

  // Its field groups keep their texts per language, so a restore could leave one there too.
  it.each([
    ["at the top", AT_THE_TOP],
    ["inside another field group", INSIDE],
  ])(
    "refuses the publish of a Single without translations: %s",
    async (_where, place) => {
      const site = await restoredEarlier("Single", own, place, false);

      const said = await refused(site.save(site.path, "en", published));

      expect(said).toContain(`"${site.field}"`);
      expect(said).toMatch(/restore/i);
      expect(await site.live()).toEqual(unchanged);
      expect(await site.leftOver()).toBe(true);
    }
  );

  describe.each([
    ["an entry", "entry", AT_THE_TOP],
    ["a Single", "Single", AT_THE_TOP],
    ["an entry, inside another field group", "entry", INSIDE],
    ["a Single, inside another field group", "Single", INSIDE],
  ])("of %s", (_where, kind, place) => {
    const restored = (german: Parameters<typeof restoredEarlier>[1] = own) =>
      restoredEarlier(kind, german, place);

    it("is shown to no language", async () => {
      const { waitingText } = await restored();
      expect(await waitingText("en")).toBe("second en");
      expect(await waitingText("de")).toBe("own de");
    });

    it.each(WAYS)(
      "refuses its publish by %s, and says why",
      async (_by, go) => {
        const site = await restored();
        const said = await refused(go(site));
        expect(said).toContain(`"${site.field}"`);
        expect(said).toContain('"en"');
        expect(said).toMatch(/restore/i);
        expect(await site.live()).toEqual(unchanged);
      }
    );

    it("never goes live in a language without a text of its own", async () => {
      const site = await restored({ text: null, title: "neu" });
      expect(await site.waitingText("de")).toBeNull();
      const german = { locales: ["de"], shared: true };
      expect(await refused(site.publish(site.path, german))).toContain('"de"');
      await refused(everyLanguage(site));
      expect(await site.live()).toEqual({ en: "second en", de: null });
    });

    // Another language's save rewrites the shared part. The restore is still not live after it.
    it("still refuses after another language saved", async () => {
      const site = await restored();
      const { ok, read, save, sends, leadIn, path } = site;
      const shown = await read(path, "de", "&draft=1");
      const lead = sends(shown, leadIn(shown));
      await ok(save(path, "de", { title: "neu", ...lead }));
      expect(await site.waitingText("de")).toBe("own de");
      await refused(everyLanguage(site));
      expect(await site.live()).toEqual(unchanged);
    });

    it.each([
      ["restored again", (site: Site) => site.back(), EARLIER],
      [
        "typed in and saved",
        async ({ read, save, sends, leadIn, path }: Site) => {
          const shown = await read(path, "en", "&draft=1");
          const lead = { ...leadIn(shown), heading: "typed" };
          return save(path, "en", sends(shown, lead));
        },
        "typed",
      ],
      [
        "discarded",
        ({ discard, path }: Site) => discard(path, "en"),
        "second en",
      ],
    ])("can be published once it is %s", async (_way, act, en) => {
      const site = await restored();
      await site.ok(act(site));
      expect(await site.leftOver()).toBe(en === EARLIER);
      await site.ok(everyLanguage(site));
      expect(await site.live()).toEqual({ en, de: "own de" });
    });

    // Text of a group that isn't there any more belongs to nothing: a refusal over it would name a
    // group no one can open.
    it.each([
      ["another kind is chosen", { _componentType: "quote", words: "neu" }],
      [
        "another of its kind is put in its place",
        { _componentType: "hero", id: OTHER_ID, heading: null, size: 1 },
      ],
      ["it is taken out", null],
    ])(
      "goes with the group when %s, while another language still waits",
      async (_what, lead) => {
        const site = await restored();
        const shown = await site.read(site.path, "de", "&draft=1");
        const sent = { title: "neu", ...site.sends(shown, lead) };
        await site.ok(site.save(site.path, "de", sent));
        expect(await site.leftOver()).toBe(false);
        await site.ok(everyLanguage(site));
        for (const locale of ["en", "de"]) {
          const now = site.leadIn(await site.read(site.path, locale));
          expect(now?._componentType).toBe(lead?._componentType);
          expect(now?.heading ?? undefined).toBeUndefined();
        }
      }
    );

    describe("where no language has a change of its own any more", () => {
      it("goes with a discard", async () => {
        const site = await restored();
        await discardedEarlier(site);
        await site.ok(site.discard(site.path, "en"));
        expect(await site.leftOver()).toBe(false);
        await site.ok(everyLanguage(site));
        expect(await site.live()).toEqual(unchanged);
      });

      // It is no language's text, so the language a person may change doesn't matter.
      it("goes with a discard by a person who may change one language", async () => {
        const site = await restored();
        await discardedEarlier(site);
        const translator = await as("translator", site);
        expect((await translator.discard(site.path, "en")).status).toBe(403);
        expect(await site.leftOver()).toBe(true);
        await translator.ok(translator.discard(site.path, "de"));
        expect(await site.leftOver()).toBe(false);
      });

      // A discard's cleanup asks what a save asks, the rules of the fields inside the field too.
      it("stays after a discard by a person who may not change the text inside it", async () => {
        const site = await restored();
        await discardedEarlier(site);
        const inner = await as("inner", site);
        await inner.ok(inner.discard(site.path, "en"));
        expect(await site.leftOver()).toBe(true);
        await site.ok(everyLanguage(site));
        expect(await site.live()).toEqual(unchanged);
      });

      // A rule reads the document's other fields: the cleanup is judged with them, as a save is.
      it("stays after a discard by a person a rule reading another field refuses", async () => {
        const site = await restored();
        await discardedEarlier(site);
        const sibling = await as("sibling", site);
        await sibling.ok(sibling.discard(site.path, "en"));
        expect(await site.leftOver()).toBe(true);
      });

      // Kept for who may change the field, and in nobody's way: nothing is refused over it.
      it("stays after a discard by a person who may not change the field", async () => {
        const site = await restored();
        await discardedEarlier(site);
        const helper = await as("helper", site);
        await helper.ok(helper.discard(site.path, "en"));
        expect(await site.leftOver()).toBe(true);
        await site.ok(everyLanguage(site));
        expect(await site.live()).toEqual(unchanged);
      });

      /** A discard made by the site's own code, through the services it can reach. */
      const discardInCode = async (site: Site, caller: Caller) => {
        const asked = {
          locale: "en",
          version: { _overwrite: true },
          ...caller,
        };
        const entryId = site.path.split("/").at(-1)!;
        return kind === "entry"
          ? t!.getService("collectionsHandler").discardWorkingDraft({
              collectionName: "pages",
              entryId,
              ...asked,
            })
          : t!
              .getService("singleEntryService")
              .discardWorkingDraft({ slug: "home", ...asked });
      };
      const key = (permissions: string[]) => ({
        user: { id: "editor" },
        authenticatedScope: {
          actorType: "apiKey" as const,
          permissions,
          grants: grantsNamed(permissions),
        },
      });
      it.each<[string, Caller, boolean]>([
        ["stays", {}, true],
        ["stays", { overrideAccess: true, routeAuthorized: true }, true],
        ["goes", { overrideAccess: true }, false],
        ["stays", key([NARROW]), true],
        ["goes", key(["update-pages", "update-home"]), false],
      ])("%s with a discard in code by %j", async (_what, caller, stays) => {
        const site = await restored();
        await discardedEarlier(site);
        await discardInCode(site, caller);
        expect(await site.leftOver()).toBe(stays);
      });

      it("goes with a discard by a plugin acting for the system", async () => {
        const site = await restored();
        await discardedEarlier(site);
        const ref =
          kind === "entry"
            ? {
                scopeKind: "collection" as const,
                scopeSlug: "pages",
                entryId: site.path.split("/").at(-1)!,
              }
            : {
                scopeKind: "single" as const,
                scopeSlug: "home",
                entryId: String((await site.read(site.path, "en")).id),
              };
        await pluginVersions.deleteWorkingDraft(
          ref,
          "en",
          { as: "system" },
          { _overwrite: true }
        );
        expect(await site.leftOver()).toBe(false);
      });
    });

    // What the refusal advises has to be safe: a language published alone puts no other part live.
    it("leaves the group live as it was when another language is published alone", async () => {
      const site = await restored();
      const { ok, read, save, publish, sends, leadIn, path } = site;
      const shown = await read(path, "de", "&draft=1");
      const lead = sends(shown, leadIn(shown));
      await ok(save(path, "de", { title: "neu", ...lead }));
      await ok(publish(path, { locales: ["de"], shared: false }));
      expect(await site.live()).toEqual(unchanged);
      expect((await read(path, "de")).title).toBe("neu");
      expect(await site.leftOver()).toBe(true);
      await refused(everyLanguage(site));
    });

    // The waiting language is one this person can neither save nor discard. Their own goes live.
    it("keeps no one from publishing the language they may change", async () => {
      const site = await restored();
      const translator = await as("translator", site);
      const { ok, read, save, discard, publish, path } = translator;
      const shown = await read(path, "de", "&draft=1");
      const lead = { ...site.leadIn(shown), heading: "neu de" };
      await ok(save(path, "de", { title: "neu", ...site.sends(shown, lead) }));
      const german = { locales: ["de"] };
      const advice = /publish your language without the shared fields/;
      expect(await refused(publish(path, { ...german, shared: true }))).toMatch(
        advice
      );
      // Offered to no one who can settle the waiting language themselves.
      const everyone = { locales: ["de"], shared: true };
      expect(await refused(site.publish(path, everyone))).not.toMatch(advice);
      await ok(publish(path, { ...german, shared: false }));
      expect(await site.live()).toEqual({ en: "second en", de: "neu de" });

      // English still waits, its restore as unpublished as before.
      expect((await discard(path, "en")).status).toBe(403);
      expect(await site.leftOver()).toBe(true);
      await refused(everyLanguage(site));
    });
  });

  it("isn't named to a person who may not read the field", async () => {
    const site = await restoredEarlier("entry", own);
    const said = await refused(everyLanguage(await as("reader", site)));
    expect(said).not.toContain('"lead"');
    expect(said).not.toContain(EARLIER);
    expect(said).toContain('"hiddenCount":1');
  });
});
