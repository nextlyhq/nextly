/**
 * A site restore keeps each language's waiting draft in the document's history, as a version
 * holding that language's text alone: a field offering several field groups holds its blocks' text
 * without the group each is of, and a list's by row id. Read from history, that text is judged by
 * every group the field offers, or by the one it declares, and what is told apart in one block's by
 * every registered one with a read rule: a reader no rule holds back is shown all of it, and one a
 * rule holds back is shown the rest.
 *
 * Run on per-language storage, as every installation stores languages.
 */
// Set before the harness boots: signing API keys reads it once.
process.env.NEXTLY_SECRET =
  process.env.NEXTLY_SECRET ??
  "test-secret-must-be-at-least-32-characters-long!!";

import { afterAll, beforeAll, expect, it } from "vitest";

import {
  superAdminUser,
  userWhoMay,
} from "../../../__tests__/fixtures/permission-holders";
import { perLanguageStorageSuite } from "../../../__tests__/storage-layout";
import {
  defineCollection,
  defineFieldGroup,
  fieldGroup,
  group,
  text,
} from "../../../config";
import { seedPermissionsAndRolePresets } from "../../../init/seed-permissions";
import { describeEachDialect } from "../../../plugins/__tests__/helpers/dialect-matrix";
import {
  createTestNextly,
  type TestNextly,
} from "../../../plugins/test-nextly";
import {
  prepareRestore,
  restoreEntry,
} from "../../data/restore-write/restore-entry";
import { UNPLACED } from "../../i18n/shared-structure";

import { documentRequests, one, type Doc } from "./helpers/document-requests";

perLanguageStorageSuite();

const PAGES = "set_aside_pages";
const MAKER = "set-aside-maker";
const EDITOR = "set-aside-editor";
const HELD_BACK = "set-aside-held-back";
const notTheHeldBack = ({ user }: { user?: { id?: string } | null }) =>
  user?.id !== HELD_BACK;

describeEachDialect("a draft set aside by a site restore", dialect => {
  let t: TestNextly;
  /** The address of the version the German draft was set aside as. */
  let setAside: string;

  beforeAll(async () => {
    t = await createTestNextly({
      dialect,
      localization: { locales: ["en", "de"], defaultLocale: "en" },
      fieldGroups: [
        defineFieldGroup({
          slug: "set_aside_note",
          localized: true,
          fields: [
            text({ name: "words" }),
            text({ name: "secret", access: { read: notTheHeldBack } }),
          ],
        }),
        defineFieldGroup({
          slug: "set_aside_tile",
          localized: true,
          fields: [text({ name: "words" })],
        }),
      ],
      collections: [
        defineCollection({
          slug: PAGES,
          localized: true,
          status: true,
          versions: { drafts: true },
          fields: [
            text({ name: "title" }),
            fieldGroup({
              name: "block",
              components: ["set_aside_note", "set_aside_tile"],
            }),
            fieldGroup({
              name: "notes",
              component: "set_aside_note",
              repeatable: true,
            }),
            group({
              name: "layout",
              fields: [
                fieldGroup({
                  name: "blocks",
                  components: ["set_aside_note", "set_aside_tile"],
                  repeatable: true,
                }),
              ],
            }),
          ],
        }),
      ],
    });
    await seedPermissionsAndRolePresets();
    await superAdminUser(t, MAKER);
    for (const person of [EDITOR, HELD_BACK]) {
      await userWhoMay(t, person, "read", [PAGES]);
    }
    setAside = await setAsideByARestore();
  }, 120_000);

  afterAll(async () => {
    await t?.destroy();
  });

  /** A page's values in one language, on the instances `on` holds where it is given. */
  const page = (words: string, on?: Doc) => {
    const note = (held?: Doc) => ({
      ...(held ? { id: held.id } : {}),
      words,
      secret: `${words} secret`,
    });
    const typed = { _componentType: "set_aside_note" };
    const inLayout = one((on?.layout as Doc | undefined)?.blocks);
    return {
      title: words,
      block: { ...typed, ...note(one(on?.block)) },
      notes: [note(one(on?.notes))],
      layout: { blocks: [{ ...typed, ...note(inLayout) }] },
    };
  };

  /** A page's waiting German draft, set aside by a site restore of the page. */
  async function setAsideByARestore(): Promise<string> {
    const maker = await documentRequests(t, MAKER);
    const created = await maker.ok(
      maker.send(
        "POST",
        `collections/${PAGES}/entries?locale=en&fallback-locale=none`,
        { ...page("one"), slug: "set-aside", status: "published" }
      )
    );
    const id = String(created.id);
    const path = `collections/${PAGES}/entries/${id}`;
    const live = await maker.read(path, "en");
    await maker.ok(
      maker.save(path, "de", { ...page("eins", live), status: "published" })
    );
    await maker.ok(maker.save(path, "de", page("wartet", live)));

    const now = new Date();
    const language = (words: string) => ({
      values: page(words, live),
      status: "published",
      revision: 5,
      updatedAt: now,
      changedAt: now,
      changedBy: null,
    });
    const entry = {
      kind: "collection" as const,
      slug: PAGES,
      id,
      createdAt: now,
      updatedAt: now,
      createdBy: null,
      status: "published",
      firstPublishedAt: now,
      revision: 9,
      changedAt: now,
      changedBy: null,
      values: { slug: "set-aside" },
      languages: { en: language("backup"), de: language("Sicherung") },
    };
    await prepareRestore([entry]);
    expect(
      await t.adapter.transaction(tx =>
        restoreEntry(tx, entry, {
          runId: "set-aside-run",
          person: { id: MAKER, name: "Maker" },
        })
      )
    ).toEqual({ restored: true, id });

    const { json } = await maker.send("GET", `${path}/versions?limit=50`);
    const kept = ((json.items ?? json.data) as Doc[]).find(
      v => v.label === "Before restore" && v.locale === "de"
    );
    expect(kept).toBeDefined();
    return `${path}/versions/${String(kept?.versionNo)}`;
  }

  /** What `person` is shown of it, each list's text without the row ids it is kept by. */
  async function readBy(person: string) {
    const reader = await documentRequests(t, person);
    const version = await reader.ok(reader.send("GET", setAside));
    const { title, block, notes, layout } = version.snapshot as Doc;
    return {
      title,
      block,
      notes: Object.values(notes as Doc),
      blocks: Object.values((layout as { blocks: Doc }).blocks),
    };
  }

  it("is shown whole to a reader no rule holds back", async () => {
    const whole = { words: "wartet", secret: "wartet secret" };
    for (const person of [MAKER, EDITOR]) {
      expect(await readBy(person), person).toEqual({
        title: "wartet",
        // Kept under no id, one block's guarded text is told apart.
        block: { words: "wartet", [UNPLACED]: { secret: "wartet secret" } },
        notes: [whole],
        blocks: [whole],
      });
    }
  }, 120_000);

  it("is judged by every group its field offers", async () => {
    const { title, block, blocks } = await readBy(HELD_BACK);
    expect(title).toBe("wartet");
    expect(block).toEqual({ words: "wartet" });
    expect(blocks).toEqual([{ words: "wartet" }]);
  }, 120_000);

  it("is judged, in a list, by the one group its field declares", async () => {
    const { notes } = await readBy(HELD_BACK);
    expect(notes).toEqual([{ words: "wartet" }]);
  }, 120_000);
});
