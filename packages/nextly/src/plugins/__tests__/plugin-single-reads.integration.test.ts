/**
 * A plugin reading a Single's content through `ctx.services.singles.get`.
 *
 * The read is held to the one access decision and the read hooks every other
 * reader of a Single meets, as the caller the plugin names: a visitor, a
 * person or the system. What separates a correct implementation from a
 * plausible broken one:
 *
 * - a read that skipped the access decision would answer the visitor and the
 *   person without the permission, so both are asked, beside the person who
 *   holds it;
 * - a read that ignored the draft choice, or granted it to anyone, would show
 *   the waiting draft to the visitor and to the reader who may not edit, so
 *   both ask for it, beside the editor who may;
 * - a read that created the missing document and answered its defaults would
 *   pass a check on the answer alone, so the Single's table is counted after
 *   the read, and after a second one.
 *
 * And two things that are easy to take for more than they are: the lifecycle
 * states a read names are no permission check, so unpublished content is given
 * to anyone who may read the Single and only a call naming nobody is bounded; and a
 * Single that keeps drafts and was never written to has no published defaults.
 *
 * And the Singles list carrying a schema marker that moves when a field is
 * added, made by the same function a collection's record's is.
 *
 * @module plugins/__tests__/plugin-single-reads.integration.test
 */
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import {
  grantTo,
  userWhoMay,
} from "../../__tests__/fixtures/permission-holders";
import { grantPublic } from "../../__tests__/helpers/public-role";
import { defineSingle, text } from "../../config";
import { calculateSchemaHash } from "../../domains/schema/services/schema-hash";
import type { HookHandler } from "../../hooks/types";
import { definePlugin } from "../../plugins";
import type { AuthUserId } from "../../types/auth";
import type { PluginDefinition } from "../plugin-context";
import type { PluginSinglesService } from "../plugin-singles";
import type { ServiceOpts } from "../service-opts";
import {
  createTestNextly,
  getConfiguredTestDialects,
  type TestDialect,
  type TestNextly,
} from "../test-nextly";

/** Readable by a signed-in person only, through its rule. */
const STAFF = "staff_notice";
/** Translated, keeping drafts, readable by anyone. */
const HOURS = "opening_hours";
/** Readable by anyone, and never written to. */
const EMPTY = "empty_banner";
/** Keeping drafts, readable by anyone, written and never published. */
const PLANNED = "planned_hours";
/** Keeping drafts, readable by anyone, and never written to. */
const BLANK = "blank_notice";
/** Its fields change during the test, for the schema marker. */
const MARKED = "marked_banner";

/** Holds the read of every Single here but MARKED, and no update. */
const READER = "single-reader";
/** Holds the read of HOURS and PLANNED and their update, so may see a draft. */
const EDITOR = "single-editor";
/** Holds the read of another Single only, never STAFF's. */
const OUTSIDER = "single-outsider";

const asPerson = (id: string): ServiceOpts => ({
  as: "user",
  user: { id: id as AuthUserId, email: `${id}@example.test` },
});

/** A plugin whose own people are signed in to the site, never to the admin. */
const CUSTOMER = "members:customer";
const members = {
  name: "members",
  version: "1.0.0",
  nextly: "*",
  contributes: {
    principals: [
      {
        name: "customer",
        attributes: {},
        resolve: async () => null,
        lookup: async (id: string) => ({ id, attributes: {} }),
      },
    ],
  },
} as unknown as PluginDefinition;

/** How a read refuses a Single it will not say exists. */
const NOT_FOUND = { statusCode: 404 };

describe.each(getConfiguredTestDialects())(
  "a plugin reading a Single's content (%s)",
  (dialect: TestDialect) => {
    let t: TestNextly;
    let singles: PluginSinglesService;
    /** The staff Single's read hook, which every read it answers must run. */
    const afterRead = vi.fn<HookHandler>(async context => context.data);

    const probe = definePlugin({
      name: "@acme/single-reader",
      version: "1.0.0",
      nextly: ">=0.0.1",
      init: ctx => {
        singles = ctx.services.singles;
      },
    });

    /** How many documents a Single's table holds. */
    async function stored(slug: string): Promise<number> {
      return (await t.adapter.select<{ id: string }>(`single_${slug}`, {}))
        .length;
    }

    beforeAll(async () => {
      t = await createTestNextly({
        dialect,
        seedPublic: true,
        plugins: [probe, members],
        localization: { locales: ["en", "fr"], defaultLocale: "en" },
        singles: [
          defineSingle({
            slug: STAFF,
            access: { read: ({ user }) => !!user },
            hooks: { afterRead: [afterRead] },
            fields: [
              text({ name: "notice" }),
              text({ name: "internal", access: { read: () => false } }),
            ],
          }),
          defineSingle({
            slug: HOURS,
            localized: true,
            status: true,
            versions: { drafts: true },
            access: { read: () => true },
            fields: [text({ name: "hours" })],
          }),
          defineSingle({
            slug: EMPTY,
            access: { read: () => true },
            fields: [text({ name: "headline", defaultValue: "Welcome" })],
          }),
          defineSingle({
            slug: PLANNED,
            status: true,
            versions: { drafts: true },
            access: { read: () => true },
            fields: [text({ name: "hours" })],
          }),
          defineSingle({
            slug: BLANK,
            status: true,
            versions: { drafts: true },
            access: { read: () => true },
            fields: [text({ name: "headline", defaultValue: "Soon" })],
          }),
          defineSingle({
            slug: MARKED,
            fields: [text({ name: "headline" })],
          }),
        ],
      });
      await grantPublic(
        t,
        [HOURS, EMPTY, PLANNED, BLANK].map(slug => `read-${slug}`)
      );
      await userWhoMay(t, READER, "read", [STAFF, HOURS, PLANNED, BLANK]);
      await userWhoMay(t, EDITOR, "read", [HOURS, PLANNED]);
      await grantTo(t, EDITOR, "update", [HOURS, PLANNED]);
      await userWhoMay(t, OUTSIDER, "read", [MARKED]);

      await t.nextly.updateSingle({
        slug: STAFF,
        data: {
          notice: "Staff meeting at nine",
          internal: "Room 4",
          _overwrite: true,
        },
      });
      await t.nextly.updateSingle({
        slug: PLANNED,
        data: { hours: "Open at night", status: "draft", _overwrite: true },
      });
      // Published in both languages, then a change waits as a draft.
      for (const [locale, hours] of [
        ["en", "Open 9 to 5"],
        ["fr", "Ouvert de 9h à 17h"],
      ] as const) {
        await t.nextly.updateSingle({
          slug: HOURS,
          locale,
          data: { hours, status: "published", _overwrite: true },
        });
      }
      await t.nextly.updateSingle({
        slug: HOURS,
        locale: "en",
        data: { hours: "Open 10 to 6", _overwrite: true },
        user: { id: EDITOR },
        overrideAccess: false,
      });
    });
    afterAll(() => t?.destroy());

    describe("through the one access decision", () => {
      /**
       * What a read refused by the Singles gate rejects with, as the Direct
       * API's `findSingle` refuses the same caller: the plugin's read must
       * meet the one decision, so its refusal is that one, code and status.
       */
      async function refusalOf(read: Promise<unknown>) {
        const error = (await read.then(
          () => undefined,
          (refused: unknown) => refused
        )) as { code?: string; statusCode?: number } | undefined;
        expect(error, "the read was answered").toBeDefined();
        return { code: error?.code, statusCode: error?.statusCode };
      }

      it("refuses a visitor the Single's rule turns away, as the Direct API refuses one", async () => {
        const direct = await refusalOf(
          t.nextly.findSingle({ slug: STAFF, overrideAccess: false })
        );

        const plugin = await refusalOf(singles.get(STAFF));

        expect(plugin).toEqual(direct);
        // Signed out: asked to sign in, not shown the Single.
        expect(plugin.statusCode).toBe(401);
      });

      it("refuses a person without the read permission, as the Direct API refuses them", async () => {
        const direct = await refusalOf(
          t.nextly.findSingle({
            slug: STAFF,
            user: { id: OUTSIDER },
            overrideAccess: false,
          })
        );

        const plugin = await refusalOf(
          singles.get(STAFF, undefined, asPerson(OUTSIDER))
        );

        expect(plugin).toEqual(direct);
        // The gate answers a Single the caller may not read as not found, so
        // a refusal does not say the Single exists.
        expect(plugin.statusCode).toBe(404);
      });

      it("answers a person holding the read permission, through the Single's read hook", async () => {
        const before = afterRead.mock.calls.length;

        const document = await singles.get(STAFF, undefined, asPerson(READER));

        expect(document.notice).toBe("Staff meeting at nine");
        expect(afterRead.mock.calls.length).toBe(before + 1);
      });

      it("answers the system, through the Single's read hook too", async () => {
        const before = afterRead.mock.calls.length;

        const document = await singles.get(STAFF, undefined, { as: "system" });

        expect(document.notice).toBe("Staff meeting at nine");
        expect(afterRead.mock.calls.length).toBe(before + 1);
      });
    });

    it("withholds a field its rule keeps from a person, and gives it to the system, which no field rule judges", async () => {
      const asReader = await singles.get(STAFF, undefined, asPerson(READER));
      const asSystem = await singles.get(STAFF, undefined, { as: "system" });

      expect(asReader).not.toHaveProperty("internal");
      expect(asSystem.internal).toBe("Room 4");
    });

    describe("the lifecycle states a read names, on a Single never published", () => {
      /** One of the site's own customers, signed in through a plugin. */
      async function asCustomer(): Promise<ServiceOpts> {
        const principal = await t.nextly.principals.byId(CUSTOMER, "c1");
        expect(principal, "the plugin's person was not made").not.toBeNull();
        return { principal: principal! };
      }

      it("naming none, is not found by a visitor, a person or a customer", async () => {
        const customer = await asCustomer();

        await expect(singles.get(PLANNED)).rejects.toMatchObject(NOT_FOUND);
        await expect(
          singles.get(PLANNED, undefined, asPerson(READER))
        ).rejects.toMatchObject(NOT_FOUND);
        await expect(
          singles.get(PLANNED, undefined, customer)
        ).rejects.toMatchObject(NOT_FOUND);
      });

      it.each(["all", "draft"] as const)(
        'naming "%s", is answered to a person who may only read it',
        async status => {
          const document = await singles.get(
            PLANNED,
            { status },
            asPerson(READER)
          );

          expect(document.hours).toBe("Open at night");
        }
      );

      it.each(["all", "draft"] as const)(
        'naming "%s", is answered to a customer signed in through a plugin',
        async status => {
          const document = await singles.get(
            PLANNED,
            { status },
            await asCustomer()
          );

          expect(document.hours).toBe("Open at night");
        }
      );

      it.each(["all", "draft"] as const)(
        'naming "%s", is not found by a visitor',
        async status => {
          await expect(singles.get(PLANNED, { status })).rejects.toMatchObject(
            NOT_FOUND
          );
        }
      );

      it("asking for the draft alone, is not found by an editor, who reads it by naming every state too", async () => {
        const editor = asPerson(EDITOR);

        await expect(
          singles.get(PLANNED, { draft: true }, editor)
        ).rejects.toMatchObject(NOT_FOUND);
        expect(
          (await singles.get(PLANNED, { draft: true, status: "all" }, editor))
            .hours
        ).toBe("Open at night");
      });
    });

    describe("a translated Single with a draft", () => {
      it("answers the language the plugin names", async () => {
        const french = await singles.get(HOURS, undefined, { locale: "fr" });

        expect(french.hours).toBe("Ouvert de 9h à 17h");
      });

      it("answers a visitor the published content, even when it asks for the draft", async () => {
        expect((await singles.get(HOURS)).hours).toBe("Open 9 to 5");
        expect((await singles.get(HOURS, { draft: true })).hours).toBe(
          "Open 9 to 5"
        );
      });

      it("answers a reader who may not edit the published content when it asks for the draft", async () => {
        const document = await singles.get(
          HOURS,
          { draft: true },
          asPerson(READER)
        );

        expect(document.hours).toBe("Open 9 to 5");
      });

      it("answers a reader who names every state the published content, never the waiting draft", async () => {
        const document = await singles.get(
          HOURS,
          { draft: true, status: "all" },
          asPerson(READER)
        );

        expect(document.hours).toBe("Open 9 to 5");
      });

      it("answers the draft to a person who may edit, and to the system, only when asked", async () => {
        expect(
          (await singles.get(HOURS, { draft: true }, asPerson(EDITOR))).hours
        ).toBe("Open 10 to 6");
        expect(
          (await singles.get(HOURS, { draft: true }, { as: "system" })).hours
        ).toBe("Open 10 to 6");
        expect(
          (await singles.get(HOURS, undefined, asPerson(EDITOR))).hours
        ).toBe("Open 9 to 5");
      });
    });

    describe("a Single nobody has written to", () => {
      it("answers its defaults and creates nothing, for a visitor and for the system", async () => {
        expect(await stored(EMPTY)).toBe(0);

        const asVisitor = await singles.get(EMPTY);
        const asSystem = await singles.get(EMPTY, undefined, { as: "system" });

        expect(asVisitor.headline).toBe("Welcome");
        expect(asSystem.headline).toBe("Welcome");
        expect(await stored(EMPTY)).toBe(0);
        // Read again: a first read that created the row would show here.
        const again = await singles.get(EMPTY);
        expect(await stored(EMPTY)).toBe(0);
        // Nothing holds its id: each read makes another.
        expect(again.id).not.toBe(asVisitor.id);
      });

      it("is not found where it keeps drafts, by a visitor whatever they name and by a person who names no state", async () => {
        await expect(singles.get(BLANK)).rejects.toMatchObject(NOT_FOUND);
        await expect(
          singles.get(BLANK, { status: "all" })
        ).rejects.toMatchObject(NOT_FOUND);
        await expect(
          singles.get(BLANK, undefined, asPerson(READER))
        ).rejects.toMatchObject(NOT_FOUND);
        expect(await stored(BLANK)).toBe(0);
      });

      it("answers its defaults where it keeps drafts, to the system and to a person who names every state", async () => {
        const asSystem = await singles.get(BLANK, undefined, { as: "system" });
        const asReader = await singles.get(
          BLANK,
          { status: "all" },
          asPerson(READER)
        );

        expect(asSystem).toMatchObject({ headline: "Soon", status: "draft" });
        expect(asReader.headline).toBe("Soon");
        expect(await stored(BLANK)).toBe(0);
      });
    });

    describe("the Singles list's schema marker", () => {
      it("moves when a field is added, as the same hash a collection's record carries", async () => {
        const marker = async () =>
          (await singles.list()).data.find(single => single.slug === MARKED)!
            .schemaHash;
        const before = await marker();
        const fields = [
          text({ name: "headline" }),
          text({ name: "subheading" }),
        ];

        await t
          .getService("singleRegistryService")
          .syncCodeFirstSingles([
            { source: "code", slug: MARKED, label: "Marked Banner", fields },
          ]);
        const after = await marker();

        expect(after).not.toBe(before);
        expect(after).toBe(calculateSchemaHash(fields));
      });
    });
  }
);
