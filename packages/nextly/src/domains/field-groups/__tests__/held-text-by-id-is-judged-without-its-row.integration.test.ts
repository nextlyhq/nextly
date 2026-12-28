/**
 * A language's held text as a version stores it, kept by its row's id and naming no field group: a
 * read rule of any registered field group that reads the row's values keeps its field back from
 * everyone, as the row isn't there to be read; one that allows by who asks still does. A rich text
 * in it is one value, whatever its nodes' keys are. No password is shown in it. The step that
 * removes passwords from stored versions leaves held text as it is stored: an ordinary text can
 * have a password's name in another field group.
 */
process.env.NEXTLY_SECRET =
  process.env.NEXTLY_SECRET ??
  "test-secret-must-be-at-least-32-characters-long!!";

import { randomUUID } from "node:crypto";

import { afterAll, beforeAll, expect, it } from "vitest";

import { perLanguageStorageSuite } from "../../../__tests__/storage-layout";
import { installRegistryResolver } from "../../../cli/utils/registry-resolver";
import {
  defineCollection,
  defineFieldGroup,
  fieldGroup,
  password,
  richText,
  text,
} from "../../../config";
import { describeEachDialect } from "../../../plugins/__tests__/helpers/dialect-matrix";
import {
  createTestNextly,
  type TestNextly,
} from "../../../plugins/test-nextly";
import { consoleLogger } from "../../../services/shared";
import { snapshotRedaction } from "../../data/archive/site/documents";
import { UNPLACED } from "../../i18n/shared-structure";
import {
  countVersionsHoldingPasswords,
  removePasswordsFromVersions,
} from "../stored-plain-passwords";

import type { Doc } from "./helpers/document-requests";
import { storedVersion, storeInVersion } from "./helpers/held-snapshots";
import {
  FIRST,
  liveDocument,
  LOCALES,
  peopleOf,
  requestsOf,
  shownNotes,
  type Requests,
} from "./helpers/waiting-notes";

perLanguageStorageSuite();

const PAGES = "held_by_id_pages";
/** Pages whose lists offer a field group with a password, and one with a text by its name. */
const VAULTS = "held_by_id_vaults";
const NOTED = "by_id_noted";
const ROW = "by_id_row";
const OTHER = "by_id_other";
const PASS = "by_id_pass";
const FIELDS = ["items", "block"] as const;

/** What a rule is given of a row, as each reads it. */
type Asked = { data?: Doc };

const BODY = {
  root: { type: "root", children: [{ type: "link", url: "/u", text: "said" }] },
};
/** A row's text in one language, by names its own field group leaves open: some another guards. */
const TEXT = {
  words: "words fr",
  open: "open to all",
  bySibling: "kept back: a sibling",
  byShared: "kept back: a shared value",
  byCaught: "kept back: an error caught",
  byLater: "kept back: an answer waited for",
  staff: "for who is asked",
  body: BODY,
  aside: { ...BODY, text: "kept back: beside a rich text" },
};
/** What a row's text holds that is laid on nothing: a password in it, by itself, inside, as text. */
const BESIDE = {
  open: "open to all",
  pin: "pass beside",
  more: { pin: "pass inside" },
  asText: JSON.stringify({ pin: "pass in text", open: "open too" }),
};

describeEachDialect("a held text kept by its row's id", dialect => {
  let t: TestNextly;
  let by: Requests;

  beforeAll(async () => {
    t = await createTestNextly({
      dialect,
      localization: { locales: [...LOCALES], defaultLocale: FIRST },
      fieldGroups: [
        defineFieldGroup({
          slug: ROW,
          localized: true,
          fields: [
            ...["words", "open", "bySibling", "byShared"],
            ...["byCaught", "byLater", "staff"],
          ]
            .map(name => text({ name }))
            .concat(["body", "aside"].map(name => richText({ name })) as never),
        }),
        defineFieldGroup({
          slug: OTHER,
          localized: true,
          fields: [text({ name: "words" })],
        }),
        defineFieldGroup({
          slug: NOTED,
          localized: true,
          fields: [text({ name: "words" }), text({ name: "pin" })],
        }),
        // Offered by the vaults alone.
        defineFieldGroup({
          slug: PASS,
          localized: true,
          fields: [text({ name: "words" }), password({ name: "pin" })],
        }),
        defineFieldGroup({
          slug: "by_id_rules",
          localized: true,
          fields: [
            text({
              name: "bySibling",
              access: { read: ({ data }: Asked) => data?.words !== "words fr" },
            }),
            text({
              name: "byShared",
              access: { read: ({ data }: Asked) => data?.rank !== 7 },
            }),
            text({
              name: "byCaught",
              access: {
                read: ({ data }: Asked) => {
                  try {
                    return (data?.more as Doc).open === true;
                  } catch {
                    return true;
                  }
                },
              },
            }),
            text({
              name: "byLater",
              access: {
                read: async ({ data }: Asked) => {
                  await Promise.resolve();
                  return data?.words !== "words fr";
                },
              },
            }),
            text({
              name: "staff",
              access: {
                read: (asked: Asked & Parameters<typeof shownNotes>[0]) =>
                  shownNotes(asked) || asked.data?.words !== "words fr",
              },
            }),
          ],
        }),
        // Guards names a rich text's nodes have.
        defineFieldGroup({
          slug: "by_id_links",
          localized: true,
          fields: [
            text({ name: "text", access: { read: () => false } }),
            text({ name: "url", access: { read: () => false } }),
          ],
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
              name: "items",
              components: [ROW, OTHER],
              repeatable: true,
            }),
            fieldGroup({ name: "block", components: [ROW, OTHER] }),
          ],
        }),
        defineCollection({
          slug: VAULTS,
          localized: true,
          status: true,
          versions: { drafts: true },
          fields: [
            text({ name: "title" }),
            ...["items", "notes"].map(name =>
              fieldGroup({ name, components: [NOTED, PASS], repeatable: true })
            ),
          ],
        }),
      ],
    });
    await peopleOf(t, [PAGES, VAULTS]);
    by = await requestsOf(t);
  }, 80_000);

  afterAll(async () => {
    await t?.destroy();
  });

  /** A version of a new page of `slug`, with `values` stored in it. */
  async function versionHolding(values: Doc, slug = PAGES): Promise<string> {
    const path = await liveDocument(by, { pages: slug });
    // The newest of its language, so there is an earlier one to compare it with.
    const again = { title: "again", status: "published" };
    await by.maker.ok(by.maker.save(path, FIRST, again));
    const { json } = await by.maker.send("GET", `${path}/versions?limit=100`);
    const numbers = ((json.items ?? json.data) as Doc[]).map(v => v.versionNo);
    const versionNo = Math.max(...numbers.map(Number));
    const version = `${path}/versions/${String(versionNo)}`;
    await storeInVersion(t, version, values);
    return version;
  }
  const byId = (held: Doc) => ({ [randomUUID()]: held });
  const shown = async (who: "maker" | "editor" | "writer", version: string) =>
    JSON.stringify(await by[who].ok(by[who].send("GET", version)));
  const storedText = async (version: string) =>
    JSON.stringify((await storedVersion(t, version)).snapshot);

  it.each(FIELDS)(
    "is kept back by a rule that reads its row, and shown by one that asks who reads: %s",
    async field => {
      const version = await versionHolding({ [field]: byId(TEXT) });
      for (const who of ["maker", "editor", "writer"] as const) {
        const answer = await by[who].ok(by[who].send("GET", version));
        const read = JSON.stringify(answer);
        // POPULATION CONTROL: the text itself is there to be read.
        expect(read, who).toContain(TEXT.open);
        expect(read, who).not.toContain("kept back");
        expect(read.includes(TEXT.staff), who).toBe(who !== "writer");
        // A rich text is shown whole, whatever its nodes' keys are.
        const [held] = Object.values((answer.snapshot as Doc)[field] as Doc);
        expect((held as Doc).body, who).toEqual(BODY);
      }
    },
    60_000
  );

  const { open, byShared, staff } = TEXT;
  const INSIDE = { open, byShared, staff };
  it.each<[string, unknown]>([
    ["a list", [{ id: randomUUID(), ...INSIDE }]],
    ["a row in JSON text, by its id", byId(JSON.stringify(INSIDE) as never)],
    ["JSON text in JSON text", { more: JSON.stringify({ deep: INSIDE }) }],
  ])(
    "is judged as what it holds where it is JSON text: %s",
    async (_what, value) => {
      const words = JSON.stringify(value);
      const version = await versionHolding({ items: byId({ words }) });
      for (const who of ["maker", "editor", "writer"] as const) {
        const answer = await by[who].ok(by[who].send("GET", version));
        const items = (answer.snapshot as Doc).items as Doc;
        const read = (Object.values(items)[0] as Doc).words;
        // It stays text, with what anyone may read in it.
        expect(typeof read, who).toBe("string");
        expect(read, who).toContain(open);
        expect(read, who).not.toContain("kept back");
        expect(String(read).includes(staff), who).toBe(who !== "writer");
      }
    },
    60_000
  );

  it("is shown as it is stored where nothing in its JSON text is withheld", async () => {
    const texts = [
      '{ "open" :  "open to all",  "count":12345678901234567890 }',
      "{ no JSON",
      '["a",  1]',
    ];
    for (const words of texts) {
      const version = await versionHolding({ items: byId({ words }) });
      const { snapshot } = await by.writer.ok(by.writer.send("GET", version));
      expect(Object.values((snapshot as Doc).items as Doc)).toEqual([
        { words },
      ]);
    }
  }, 60_000);

  it.each(FIELDS)(
    "holds no password in a version shown, compared or put in an archive: %s",
    async field => {
      const row = { _componentType: PASS, words: "words fr", pin: "pass laid" };
      const version = await versionHolding({
        [field]: byId({ ...row, [UNPLACED]: BESIDE }),
      });
      expect((await storedText(version)).match(/pass \w+/g)).toHaveLength(4);
      const [path, versionNo] = version.split("/versions/");
      for (const who of ["maker", "writer"] as const) {
        const read = await shown(who, version);
        expect(read, who).toContain("words fr");
        expect(read, who).not.toMatch(/pass \w+/);
        const compared = await by[who].send(
          "GET",
          `${path}/versions/diff?to=${versionNo}`
        );
        expect(compared.status, JSON.stringify(compared.json)).toBe(200);
        // POPULATION CONTROL: the comparison holds a change.
        expect(compared.doc.hasChanges, who).toBe(true);
        expect(JSON.stringify(compared.json), who).not.toMatch(/pass \w+/);
      }
      // As a site's archive holds it, read by someone trusted with every field.
      const archived = await storedVersion(t, version);
      const redact = snapshotRedaction({ overrideAccess: true });
      await redact(archived, "collection", PAGES);
      const [left] = Object.values(archived.snapshot[field] as Doc);
      expect(left).toEqual({
        _componentType: PASS,
        words: "words fr",
        [UNPLACED]: {
          open: "open to all",
          more: {},
          asText: JSON.stringify({ open: "open too" }),
        },
      });
    },
    60_000
  );

  // Last: the step reads the registries as a command does, not as the running site.
  it("is left as it is stored by the step that removes passwords from stored versions", async () => {
    // Text naming no field group, an ordinary one or a password, and a text laid on nothing.
    const notes = {
      ...byId({ words: "words fr", pin: "pass or ordinary" }),
      ...byId({ _componentType: NOTED, [UNPLACED]: BESIDE }),
    };
    const kept = [
      await versionHolding({ items: notes, block: byId(BESIDE) }),
      await versionHolding({ notes }, VAULTS),
    ];
    const row = { _componentType: PASS, words: "words fr" };
    const whole = await versionHolding(
      { notes, items: [{ ...row, pin: "pass whole" }] },
      VAULTS
    );
    for (const version of [...kept, whole]) {
      expect(await shown("maker", version)).not.toMatch(/pass \w+/);
    }
    const before = await Promise.all(kept.map(storedText));
    const source = {
      adapter: t.adapter,
      registry: installRegistryResolver(t.adapter),
      logger: consoleLogger,
    };
    const counted = [{ kind: "collection", slug: VAULTS, count: 1 }];
    expect(await countVersionsHoldingPasswords(source)).toEqual(counted);
    expect(await removePasswordsFromVersions(source)).toEqual(counted);
    const { items, notes: left } = (await storedVersion(t, whole)).snapshot;
    expect({ items, notes: left }).toEqual({ items: [row], notes });
    expect(await Promise.all(kept.map(storedText))).toEqual(before);
    expect(await countVersionsHoldingPasswords(source)).toEqual([]);
  }, 60_000);
});
