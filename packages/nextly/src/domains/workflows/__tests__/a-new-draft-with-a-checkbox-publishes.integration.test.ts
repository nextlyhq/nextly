/**
 * A new draft that is submitted, approved and then published goes live, on every configured
 * dialect: nothing saved it between its creation and the publish, so the version its approval
 * holds is the one its create recorded.
 *
 * Held for a checkbox, an empty text and the other values an entry holds itself; for an entry made
 * alone, in a batch and in a translated collection; for what the admin's form sends for a new
 * entry and for a new page; and for a Single whose first save creates it. That version, restored
 * at once, gives the entry back unchanged.
 *
 * The controls change the checkbox after the approval: that publish is refused.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { perLanguageStorageSuite } from "../../../__tests__/storage-layout";
import { account, minute } from "../../../cli/__tests__/helpers/local-people";
import {
  checkbox,
  date,
  defineCollection,
  defineSingle,
  json,
  number,
  reviewWorkflow,
  text,
} from "../../../config";
import {
  createTestNextly,
  getConfiguredTestDialects,
  type TestNextly,
} from "../../../plugins/test-nextly";
import { documentRequests } from "../../field-groups/__tests__/helpers/document-requests";

import { giveRole, role, snapshotOf } from "./helpers/step-harness";

perLanguageStorageSuite();

type Data = Record<string, unknown>;
type Entry = { collection: string; id: string };
type Document = Entry | { single: string };

const DAY = "2026-05-01T10:20:30.456Z";

/** One value of each kind an entry holds itself. */
const VALUES: Data = {
  shown: true,
  note: "",
  amount: 0,
  price: 1.5,
  day: DAY,
  extra: { b: 1, a: [0, false, null] },
};
const valueFields = () => [
  text({ name: "title" }),
  checkbox({ name: "shown" }),
  text({ name: "note" }),
  number({ name: "amount" }),
  number({ name: "price", dbType: "decimal", precision: 10, scale: 2 }),
  date({ name: "day" }),
  json({ name: "extra" }),
];

const TRANSLATED: Data = { shown: true, shared: true, day: DAY };
const translatedFields = () => [
  text({ name: "title" }),
  checkbox({ name: "shown", localized: true }),
  checkbox({ name: "shared", localized: false }),
  date({ name: "day", localized: true }),
];

/** What the admin's form sends for a new page: its blocks, no layout, and each checkbox as it starts. */
const NEW_PAGE: Data = {
  content: { version: 1, nodes: {}, root: [] },
  layout: null,
  noHeaderFooter: false,
  noHeader: false,
  noFooter: false,
};
const pageFields = () => [
  text({ name: "title" }),
  json({ name: "content" }),
  text({ name: "layout" }),
  ...["noHeaderFooter", "noHeader", "noFooter"].map(name =>
    checkbox({ name, defaultValue: false })
  ),
];

const kept = { status: true, versions: { drafts: true } } as const;
const reviewed = { ...kept, workflow: reviewWorkflow() } as const;

describe.each(getConfiguredTestDialects())(
  "publishing an approved new draft with a checkbox (%s)",
  dialect => {
    let t: TestNextly;
    let editor: Awaited<ReturnType<typeof documentRequests>>;

    beforeAll(async () => {
      const collections = [
        defineCollection({
          slug: "ndc_values",
          ...reviewed,
          fields: valueFields(),
        }),
        defineCollection({
          slug: "ndc_langs",
          localized: true,
          ...reviewed,
          fields: translatedFields(),
        }),
        defineCollection({
          slug: "ndc_pages",
          ...reviewed,
          fields: pageFields(),
        }),
      ];
      const singles = [
        defineSingle({ slug: "ndc_home", ...reviewed, fields: valueFields() }),
        defineSingle({
          slug: "ndc_banner",
          localized: true,
          ...reviewed,
          fields: translatedFields(),
        }),
      ];
      t = await createTestNextly({
        dialect,
        localization: { locales: ["en", "de"], defaultLocale: "en" },
        collections: [
          ...collections,
          // No workflow, so a create may put an entry live.
          defineCollection({
            slug: "ndc_open",
            localized: true,
            ...kept,
            fields: translatedFields(),
          }),
        ],
        singles,
      });
      await account(t, "ndc-editor", "Editor", minute(1));
      await giveRole(
        t,
        "ndc-editor",
        await role(
          t,
          "ndc-reviews",
          [...collections, ...singles].flatMap(({ slug }) => [
            ["read", slug] as const,
            ["update", slug] as const,
            ["approve", slug] as const,
          ])
        )
      );
      editor = await documentRequests(t);
    }, 120_000);

    afterAll(async () => {
      await t?.destroy();
    });

    async function draft(collection: string, data: Data): Promise<Entry> {
      const { item } = await t.nextly.create({
        collection,
        data: { title: "New", status: "draft", ...data },
      });
      return { collection, id: String((item as Data).id) };
    }

    /** An entry made in a batch of its own. */
    async function made(collection: string, data: Data): Promise<Entry> {
      const { ids, errors } = await t
        .getService<{
          createMany: (
            slug: string,
            data: Data[],
            as: object
          ) => Promise<{ ids: string[]; errors: unknown[] }>;
        }>("collectionService")
        .createMany(collection, [{ title: "New", status: "draft", ...data }], {
          overrideAccess: true,
        });
      expect(errors).toEqual([]);
      return { collection, id: ids[0] };
    }

    /** Takes `step` on every written part of `document`, as somebody who has just read it. */
    async function take(document: Document, step: string, as: object = {}) {
      const state = await t.nextly.workflows.reviewState({ document });
      // Nothing is written in German, so it has nothing to approve.
      const parts = state.parts.filter(({ part }) => part !== "de");
      await t.nextly.workflows.takeStep({
        document,
        step,
        parts: parts.map(({ part }) => part),
        seen: parts.map(({ part, revision, version }) => ({
          part,
          revision,
          version: version ?? "",
        })),
        ...as,
      });
    }

    async function approve(document: Document) {
      await take(document, "submit");
      await take(document, "approve", {
        user: { id: "ndc-editor" },
        overrideAccess: false,
      });
    }

    /** Publishes with `data`: the document's status then, or what the publish was refused with. */
    async function publish(document: Document, data: Data = {}) {
      const change = { ...data, status: "published", _overwrite: true };
      try {
        const { item } =
          "single" in document
            ? await t.nextly.updateSingle({
                slug: document.single,
                data: change,
              })
            : await t.nextly.update({ ...document, data: change });
        return (item as Data).status;
      } catch (error) {
        return (error as { publicData?: unknown }).publicData ?? error;
      }
    }

    describe.each(["alone", "in a batch"])("made %s", how => {
      it.each([
        ["a checkbox set to true", "ndc_values", { shown: true }],
        ["a checkbox set to false", "ndc_values", { shown: false }],
        ["an empty text", "ndc_values", { note: "" }],
        ["a value of every kind", "ndc_values", VALUES],
        ["translated values", "ndc_langs", TRANSLATED],
      ])("an entry with %s", async (_values, collection, data) => {
        const create = how === "alone" ? draft : made;
        const entry = await create(collection, data);
        await approve(entry);
        expect(await publish(entry)).toBe("published");
      });
    });

    it.each([
      ["entry", "ndc_values", { ...VALUES, shown: false, note: null }],
      ["page", "ndc_pages", NEW_PAGE],
    ])(
      "a new %s as the admin's form makes it and publishes it",
      async (_kind, collection, sent) => {
        const { send, ok } = editor;
        const base = `collections/${collection}/entries`;
        const { id } = await ok(
          send("POST", base, { title: "New", ...sent, status: "draft" })
        );
        const path = `${base}/${String(id)}`;
        await approve({ collection, id: String(id) });
        const open = await ok(
          send("GET", `${path}?draft=true&depth=1&status=all`)
        );
        const form = Object.fromEntries(
          ["title", ...Object.keys(sent)].map(name => [name, open[name]])
        );
        const published = await ok(
          send("PATCH", path, { ...form, status: "published", _rev: open._rev })
        );
        expect(published.status).toBe("published");
      }
    );

    it.each([
      ["an empty text", "ndc_home", { note: "" }],
      ["translated values", "ndc_banner", TRANSLATED],
    ])(
      "a Single with %s, whose first save creates it",
      async (_n, single, data) => {
        await t.nextly.updateSingle({
          slug: single,
          data: { title: "New", status: "draft", ...data, _overwrite: true },
        });
        await approve({ single });
        expect(await publish({ single })).toBe("published");
      }
    );

    it("records the status a batch gives its language", async () => {
      const { collection, id } = await made("ndc_open", {
        ...TRANSLATED,
        status: "published",
      });
      expect(await snapshotOf(t, collection, id, 1)).toMatchObject({
        status: "published",
        shown: true,
        shared: true,
      });
    });

    it.each([
      ["values of its own", "ndc_values", VALUES],
      ["translated values", "ndc_langs", TRANSLATED],
    ])(
      "gives a new entry with %s back unchanged when its first version is restored",
      async (_values, collection, data) => {
        const entry = await draft(collection, data);
        const read = async () => {
          const found = (await t.nextly.findByID({
            ...entry,
            draft: true,
            status: "all",
          })) as Data;
          // When it was last saved, and by which save, is the restore's own.
          const { updatedAt: _at, _rev, ...values } = found;
          return values;
        };
        const before = await read();
        expect(before).toMatchObject({ title: "New", shown: true });
        await t.nextly.versions.restore({
          ...entry,
          versionNo: 1,
          _overwrite: true,
        });
        expect(await read()).toEqual(before);
      }
    );

    it("refuses a checkbox changed after the approval, by a save or by the publish", async () => {
      const saved = await draft("ndc_values", { shown: false });
      await approve(saved);
      await t.nextly.update({
        ...saved,
        data: { shown: true, _overwrite: true },
      });
      expect(await publish(saved)).not.toBe("published");

      const changed = await draft("ndc_values", { shown: false });
      await approve(changed);
      expect(await publish(changed, { shown: true })).toMatchObject({
        errors: [{ code: "NOT_APPROVED", path: "shared" }],
      });
    });
  }
);
