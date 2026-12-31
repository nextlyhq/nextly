/**
 * A Single without translations is published in one language while another language's change waits.
 *
 * Its field groups may keep their texts per language, so a change saved in French waits under
 * French. Publishing the Single in English then puts the English change live and leaves the French
 * one waiting, as it does for a collection's entry without translations: every case here is made for
 * both, and the two must come to the same. The plausible broken version compares the waiting change
 * with the live Single, finds the change itself, and refuses it as somebody else's.
 *
 * That a translated Single still keeps a shared value published since the change began is
 * `publish-keeps-newer-shared-values` and `publish-keeps-newer-shared-parts`, beside this file.
 */
import { afterEach, describe, expect, it } from "vitest";

import { perLanguageStorageSuite } from "../../../__tests__/storage-layout";
import {
  defineCollection,
  defineFieldGroup,
  defineSingle,
  fieldGroup,
  number,
  text,
} from "../../../config";
import {
  createTestNextly,
  getConfiguredTestDialects,
  type TestDialect,
  type TestNextly,
} from "../../../plugins/test-nextly";
import { VersionsRepository } from "../../versions/versions-repository";

perLanguageStorageSuite();

const LANGUAGES = ["en", "fr", "de"] as const;
type Language = (typeof LANGUAGES)[number];
type Kind = "entry" | "Single";
type Doc = Record<string, unknown>;
type Save = readonly [language: Language, data: Doc];

const ENTRIES = "swt_pages";
const SINGLE = "swt_home";

let current: TestNextly | undefined;
afterEach(async () => {
  await current?.destroy();
  current = undefined;
});

const anyone = {
  read: () => true,
  update: () => true,
  publish: () => true,
};

async function boot(dialect: TestDialect): Promise<TestNextly> {
  const inside = [text({ name: "words" }), number({ name: "amount" })];
  const kept = {
    status: true,
    versions: { drafts: true },
    fields: [
      text({ name: "title" }),
      number({ name: "size" }),
      fieldGroup({ name: "card", component: "swt-card" }),
      fieldGroup({ name: "local", component: "swt-local" }),
      fieldGroup({ name: "list", component: "swt-local", repeatable: true }),
    ],
  };
  current = await createTestNextly({
    dialect,
    localization: { locales: [...LANGUAGES], defaultLocale: "en" },
    fieldGroups: [
      defineFieldGroup({ slug: "swt-card", fields: inside }),
      defineFieldGroup({ slug: "swt-local", localized: true, fields: inside }),
    ],
    collections: [
      defineCollection({
        slug: ENTRIES,
        ...kept,
        access: { ...anyone, create: () => true },
      }),
    ],
    singles: [defineSingle({ slug: SINGLE, ...kept, access: anyone })],
  });
  return current;
}

const content = (word: string, amount: number): Doc => ({
  title: word,
  size: amount,
  card: { words: word, amount },
  local: { words: word, amount },
});

/** A live document of `kind` with `saves` waiting on it. */
async function waiting(site: TestNextly, kind: Kind, saves: readonly Save[]) {
  const first = { ...content("live", 1), status: "published" };
  let id = "";
  const save = async (language: Language, data: Doc): Promise<void> => {
    const sent = { ...data, _overwrite: true };
    await (kind === "entry"
      ? site.nextly.update({
          collection: ENTRIES,
          id,
          locale: language,
          data: sent,
        } as never)
      : site.nextly.updateSingle({
          slug: SINGLE,
          locale: language,
          data: sent,
        } as never));
  };
  const read = async (language: Language): Promise<Doc> => {
    const asked = { locale: language, fallbackLocale: "none", depth: 0 };
    return (await (kind === "entry"
      ? site.nextly.findByID({ collection: ENTRIES, id, ...asked } as never)
      : site.nextly.findSingle({ slug: SINGLE, ...asked } as never))) as Doc;
  };
  if (kind === "entry") {
    const { item } = await site.nextly.create({
      collection: ENTRIES,
      locale: "en",
      data: first,
    } as never);
    id = String((item as Doc).id);
  } else {
    await save("en", first);
    id = String((await read("en")).id);
  }
  await save("fr", { local: { words: "en ligne" }, status: "published" });
  for (const [language, data] of saves) await save(language, data);
  /** Every language published at once, or described: the service's own answer. */
  const everyLanguage = async (describe: boolean): Promise<unknown> => {
    const trusted = { overrideAccess: true, data: { _overwrite: true } };
    const parts = { direction: "publish", locales: "all", describe } as const;
    const answer = await (kind === "entry"
      ? site
          .getService("collectionsHandler")
          .publishParts(
            { collectionName: ENTRIES, entryId: id, ...trusted } as never,
            parts
          )
      : site
          .getService("singleEntryService")
          .publishParts({ slug: SINGLE, ...trusted } as never, parts));
    return answer.success ? null : answer.message;
  };
  return { id, save, read, everyLanguage };
}

/** What readers see of a field group's instance: its words and its amount. */
const shown = (group: unknown) => {
  const { words, amount } = (group ?? {}) as Doc;
  return { words, amount };
};

/**
 * What a publish in `page` comes to: whether it was refused, what is live, what still waits; and
 * whether publishing every language was described as one that goes through, before it.
 */
async function published(
  kind: Kind,
  site: TestNextly,
  saves: readonly Save[],
  page: Language | "every"
) {
  const doc = await waiting(site, kind, saves);
  const publish = () =>
    page === "every"
      ? doc.everyLanguage(false)
      : doc.save(page, { status: "published" }).then(() => null);
  const described = await doc.everyLanguage(true);
  const refused = await publish().catch((error: unknown) =>
    JSON.stringify(
      (error as { publicData?: unknown }).publicData ?? String(error)
    )
  );
  const live: Partial<Record<Language, Doc>> = {};
  for (const language of LANGUAGES) {
    const { title, size, card, local } = await doc.read(language);
    live[language] = { title, size, card: shown(card), local: shown(local) };
  }
  const waits = await new VersionsRepository(
    site.adapter as never
  ).listWorkingDraftLocales({
    scopeKind: kind === "entry" ? "collection" : "single",
    scopeSlug: kind === "entry" ? ENTRIES : SINGLE,
    entryId: doc.id,
  });
  return { described, refused, live, waits: waits.map(String).sort() };
}

const ENGLISH: Save = ["en", content("new", 2)];
const FRENCH: Save = ["fr", { local: { words: "nouveau" } }];
const FRENCH_AMOUNT: Save = ["fr", { local: { words: "nouveau", amount: 7 } }];

describe.each(getConfiguredTestDialects())(
  "a Single without translations (%s)",
  dialect => {
    it.each<[string, readonly Save[], Language | "every"]>([
      ["in English, a French text waiting", [FRENCH], "en"],
      ["in English, a French number waiting", [FRENCH_AMOUNT], "en"],
      ["in French, an English change waiting", [ENGLISH], "fr"],
      ["in German, both waiting", [ENGLISH, FRENCH], "de"],
      ["in English, both waiting", [ENGLISH, FRENCH], "en"],
      ["in French, both waiting", [FRENCH, ENGLISH], "fr"],
      ["in every language, a French text waiting", [FRENCH], "every"],
      ["in every language, a French number waiting", [FRENCH_AMOUNT], "every"],
      ["in every language, an English change waiting", [ENGLISH], "every"],
      ["in every language, both waiting", [ENGLISH, FRENCH], "every"],
    ])("is published as an entry is: %s", async (_name, saves, page) => {
      const site = await boot(dialect);

      const entry = await published("entry", site, saves, page);
      const single = await published("Single", site, saves, page);

      expect(single.refused).toBeNull();
      expect(single.described).toBeNull();
      expect(single).toEqual(entry);
    });

    it("puts the English change live and leaves the French text waiting", async () => {
      const site = await boot(dialect);

      const { live, waits } = await published(
        "Single",
        site,
        [ENGLISH, FRENCH],
        "en"
      );

      expect(live.en).toEqual({
        title: "new",
        size: 2,
        card: { words: "new", amount: 2 },
        local: { words: "new", amount: 2 },
      });
      expect(live.fr?.local).toMatchObject({ words: "en ligne" });
      expect(waits).toEqual(["fr"]);
    });
  }
);
