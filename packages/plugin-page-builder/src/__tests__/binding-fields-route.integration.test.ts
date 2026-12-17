/**
 * The binding picker's fields, `POST /binding-fields`, read as the person
 * editing reads them.
 *
 * What only a server shows: core's gate and field rules decide what is
 * listed. A Single the author may not read is not listed at all, a field
 * their rules hide is not listed, a field visitors may not read is listed as
 * not public with no value, a whole collection visitors may not read lists its
 * fields the same way, and a value only a pending draft holds is shown to a
 * person who may edit the entry, marked as a draft's, and to no one else.
 *
 * @module __tests__/binding-fields-route.integration.test
 */

// Set before the harness boots: the routes verify the session with it.
process.env.NEXTLY_SECRET =
  process.env.NEXTLY_SECRET ??
  "test-secret-must-be-at-least-32-characters-long!!";

import {
  createTestNextly,
  getConfiguredTestDialects,
  type TestDialect,
  type TestNextly,
} from "@nextlyhq/plugin-sdk/testing";
import {
  defineCollection,
  defineSingle,
  relationship,
  text,
} from "nextly/config";
import { afterEach, describe, expect, it } from "vitest";

import type {
  BindingFieldsResponse,
  PickerField,
} from "../binding-fields-contract";
import { pageBuilder } from "../plugin";

import { holding, person, post } from "./transfer-harness";

const ARTICLES = "bf_articles";
const CONTACT = "bf_contact";
const PAYROLL = "bf_payroll";
const RATES = "bf_rates";
const CLIENTS = "bf_clients";

describe.each(getConfiguredTestDialects())(
  "the binding picker's fields (%s)",
  (dialect: TestDialect) => {
    let current: TestNextly | undefined;

    afterEach(async () => {
      await current?.destroy();
      current = undefined;
    });

    async function boot(): Promise<TestNextly> {
      current = await createTestNextly({
        dialect,
        plugins: [pageBuilder()],
        collections: [
          defineCollection({
            slug: ARTICLES,
            status: true,
            // Working drafts, so a pending edit is held apart from the live
            // value, and the picker can mark it as a draft's.
            versions: { drafts: true },
            access: { read: () => true },
            fields: [
              text({ name: "title" }),
              // Signed-in people read it; visitors don't.
              text({
                name: "staffNote",
                access: { read: ({ user }: { user: unknown }) => user != null },
              } as never),
              // Nobody reads it through the gate, the author included.
              text({ name: "secret", access: { read: () => false } }),
              // Public itself, naming an entry visitors may not read.
              relationship({ name: "client", relationTo: CLIENTS }),
            ],
          }),
          // No read rule on either: a visitor's read of them is refused, not
          // answered as empty.
          defineCollection({
            slug: RATES,
            fields: [
              text({ name: "title" }),
              relationship({ name: "client", relationTo: CLIENTS }),
            ],
          }),
          defineCollection({
            slug: CLIENTS,
            fields: [text({ name: "contact" })],
          }),
        ],
        singles: [
          defineSingle({
            slug: CONTACT,
            access: { read: () => true },
            fields: [text({ name: "phone" })],
          }),
          // No rule: only a role granted its read may read it.
          defineSingle({ slug: PAYROLL, fields: [text({ name: "account" })] }),
        ],
        seedPublic: true,
      });
      await person(current, "owner");
      return current;
    }

    /** A published article, then a pending draft changing its title. */
    async function article(t: TestNextly): Promise<string> {
      const row = await t.nextly.create({
        collection: ARTICLES,
        data: {
          title: "Live title",
          staffNote: "Check stock first",
          secret: "The staff door code",
          status: "published",
        },
        overrideAccess: true,
      });
      const id = String(row.item.id);
      await t.nextly.update({
        collection: ARTICLES,
        id,
        data: { title: "Draft title", _overwrite: true },
        overrideAccess: true,
      });
      // Written live, so a visitor reads the same value the author does.
      await t.nextly.updateSingle({
        slug: CONTACT as never,
        data: { phone: "+44 20 7946 0000", _overwrite: true } as never,
        overrideAccess: true,
      } as never);
      await t.nextly.updateSingle({
        slug: PAYROLL as never,
        data: {
          account: "GB29 NWBK 6016 1331 9268 19",
          _overwrite: true,
        } as never,
        overrideAccess: true,
      } as never);
      return id;
    }

    /** A rate naming a client, in two collections no visitor may read. */
    async function rate(
      t: TestNextly
    ): Promise<{ id: string; client: string }> {
      const client = await t.nextly.create({
        collection: CLIENTS,
        data: { title: "Northwind", contact: "Ada Lovelace" },
        overrideAccess: true,
      });
      const row = await t.nextly.create({
        collection: RATES,
        data: { title: "Winter rate", client: String(client.item.id) },
        overrideAccess: true,
      });
      return { id: String(row.item.id), client: String(client.item.id) };
    }

    const ask = async (cookie: string, id: string, slug = ARTICLES) => {
      const answer = await post(cookie, ["binding-fields"], {
        source: { kind: "collection", slug, id },
      });
      expect(answer.status).toBe(200);
      return answer.body as unknown as BindingFieldsResponse;
    };

    const named = (fields: readonly PickerField[], name: string) =>
      fields.find(field => field.name === name);

    it("lists only what the author may read, marked as visitors would see it", async () => {
      const t = await boot();
      const id = await article(t);
      const { cookie } = await holding(t, [
        `read-${ARTICLES}`,
        `update-${ARTICLES}`,
        `read-${CONTACT}`,
      ]);
      const answer = await ask(cookie, id);

      const entry = answer.sources.find(
        source => source.binding.source === "entry"
      );
      expect(entry).toBeDefined();
      const fields = entry?.fields ?? [];
      // A draft's value is shown to the person editing it, marked as a
      // draft's.
      expect(named(fields, "title")).toMatchObject({
        public: true,
        draft: true,
        preview: "Draft title",
      });
      // Readable by the author, not by visitors: listed, with no value.
      expect(named(fields, "staffNote")).toMatchObject({ public: false });
      expect(named(fields, "staffNote")?.preview).toBeUndefined();
      // Hidden from the author too: never listed.
      expect(named(fields, "secret")).toBeUndefined();

      const contact = answer.sources.find(
        source =>
          source.binding.source === "single" &&
          source.binding.sourceKey === CONTACT
      );
      expect(named(contact?.fields ?? [], "phone")).toMatchObject({
        public: true,
        preview: "+44 20 7946 0000",
      });
      // A Single the author may not read: not its name, not its fields.
      const text = JSON.stringify(answer);
      expect(text).not.toContain(PAYROLL);
      expect(text).not.toContain("GB29");
      expect(answer.sources.at(-1)?.binding).toEqual({ source: "site" });
    });

    it("shows no draft's value to a reader who may not edit the entry", async () => {
      // Read rights only: core's gate hands this reader the published entry,
      // so the pending draft's title never reaches them, not even as a
      // preview.
      const t = await boot();
      const id = await article(t);
      const { cookie } = await holding(t, [
        `read-${ARTICLES}`,
        `read-${CONTACT}`,
      ]);
      const answer = await ask(cookie, id);
      const entry = answer.sources.find(
        source => source.binding.source === "entry"
      );
      expect(named(entry?.fields ?? [], "title")).toMatchObject({
        public: true,
        preview: "Live title",
      });
      expect(JSON.stringify(answer)).not.toContain("Draft title");
    });

    it("lists no entry the author may not read", async () => {
      const t = await boot();
      const id = await article(t);
      const { cookie } = await holding(t, [`read-${CONTACT}`]);
      const answer = await ask(cookie, id);
      expect(
        answer.sources.some(source => source.binding.source === "entry")
      ).toBe(false);
      expect(JSON.stringify(answer)).not.toContain("Check stock first");
    });

    it("lists a collection's fields as not public where visitors may not read it", async () => {
      const t = await boot();
      const { id } = await rate(t);
      const { cookie } = await holding(t, [
        `read-${RATES}`,
        `update-${RATES}`,
        `read-${CLIENTS}`,
      ]);
      const answer = await ask(cookie, id, RATES);
      const entry = answer.sources.find(
        source => source.binding.source === "entry"
      );
      expect(entry?.readFailed).toBeUndefined();
      const fields = entry?.fields ?? [];
      for (const name of ["title", "client", "createdAt"]) {
        const field = named(fields, name);
        expect(field, name).toMatchObject({ public: false });
        expect(field?.preview, name).toBeUndefined();
        expect(field?.draft, name).toBeUndefined();
      }
      // The entry it names is as private, and its fields are listed the same.
      const client = named(fields, "client")?.fields ?? [];
      expect(named(client, "contact")).toMatchObject({ public: false });
      expect(named(client, "contact")?.preview).toBeUndefined();
      // Named, and none of their values sent.
      const text = JSON.stringify(answer);
      expect(text).not.toContain("Winter rate");
      expect(text).not.toContain("Ada Lovelace");
    });

    it("lists a public entry's private relation, its fields not public", async () => {
      const t = await boot();
      const id = await article(t);
      const { client } = await rate(t);
      await t.nextly.update({
        collection: ARTICLES,
        id,
        data: { client, status: "published", _overwrite: true },
        overrideAccess: true,
      });
      const { cookie } = await holding(t, [
        `read-${ARTICLES}`,
        `update-${ARTICLES}`,
        `read-${CLIENTS}`,
      ]);
      const answer = await ask(cookie, id);
      const fields =
        answer.sources.find(source => source.binding.source === "entry")
          ?.fields ?? [];
      expect(named(fields, "title")).toMatchObject({ public: true });
      const contact = named(named(fields, "client")?.fields ?? [], "contact");
      expect(contact).toMatchObject({ public: false });
      expect(contact?.preview).toBeUndefined();
      expect(JSON.stringify(answer)).not.toContain("Ada Lovelace");
    });

    it("lists a Single's own fields as not public where visitors may not read it", async () => {
      const t = await boot();
      await article(t);
      const { cookie } = await holding(t, [`read-${PAYROLL}`]);
      const answer = await post(cookie, ["binding-fields"], {
        source: { kind: "single", slug: PAYROLL },
      });
      expect(answer.status).toBe(200);
      const { sources } = answer.body as unknown as BindingFieldsResponse;
      const entry = sources.find(source => source.binding.source === "entry");
      expect(entry?.readFailed).toBeUndefined();
      expect(named(entry?.fields ?? [], "account")).toMatchObject({
        public: false,
      });
      expect(JSON.stringify(answer.body)).not.toContain("GB29");
    });

    it("lists nothing of a collection neither visitors nor the author may read", async () => {
      const t = await boot();
      const { id } = await rate(t);
      const { cookie } = await holding(t, [`read-${CONTACT}`]);
      const answer = await ask(cookie, id, RATES);
      // Left out whole, not named as a source that failed.
      expect(
        answer.sources.some(source => source.binding.source === "entry")
      ).toBe(false);
      const text = JSON.stringify(answer);
      expect(text).not.toContain("Winter rate");
      expect(text).not.toContain(RATES);
      expect(text).not.toContain(CLIENTS);
    });
  }
);
