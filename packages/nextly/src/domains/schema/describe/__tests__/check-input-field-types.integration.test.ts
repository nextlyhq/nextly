/**
 * `nextly.fields.check` over a field whose type a plugin brings, asked to tell the type of the change
 * as the save does (`typesToldOfSave`): then both say the same. Not asked, it tells it of no write,
 * so that a type which lets only some change a value lets nobody do it that way, and takes no value
 * of a type that keeps a document of its own.
 *
 * The type here lets a stamp be changed only by who may publish, and only from the one stored. What
 * separates a correct check from a plausible broken one: one that tells the type of no write lets
 * everybody through, or, for a type that then refuses, refuses a value nobody changed; one that
 * judges a key as its owner says yes where the save says no.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { perLanguageStorageSuite } from "../../../../__tests__/storage-layout";
import {
  account,
  minute,
} from "../../../../cli/__tests__/helpers/local-people";
import { defineCollection, pluginField, text } from "../../../../config";
import { Nextly } from "../../../../direct-api/nextly";
import { NextlyError } from "../../../../errors/nextly-error";
import type { PluginFieldValidateArgs } from "../../../../plugins/contributions";
import { definePlugin } from "../../../../plugins/plugin-context";
import {
  createTestNextly,
  getConfiguredTestDialects,
  type TestNextly,
} from "../../../../plugins/test-nextly";
import {
  giveRole,
  role,
} from "../../../workflows/__tests__/helpers/step-harness";

perLanguageStorageSuite();

const NOTES = "cft_notes";

/** Every write a stamp was judged for. */
const writes: PluginFieldValidateArgs["write"][] = [];

/** What a seal, a type kept as text, was told of who writes it. */
const sealed: PluginFieldValidateArgs["write"][] = [];

const stamps = definePlugin({
  name: "@test/stamps",
  version: "1.0.0",
  nextly: ">=0.0.0",
  contributes: {
    fieldTypes: [
      {
        type: "stamp",
        storage: "json",
        component: "@test/stamps/admin#Stamp",
        validate: async (value: unknown, args: PluginFieldValidateArgs) => {
          writes.push(args.write);
          if (args.write === undefined) return "Nobody says who stamps this";
          if (args.write.id === undefined) return true;
          const stored = await args.write.readStored({
            collection: args.write.slug,
            id: args.write.id,
            field: args.path,
            form: "published",
          });
          const same =
            stored.kind === "value" &&
            JSON.stringify(stored.value) === JSON.stringify(value);
          return (
            same ||
            (await args.write.caller?.can("publish", NOTES)) === true ||
            "Only somebody who may publish changes the stamp"
          );
        },
      },
      {
        type: "seal",
        storage: "text",
        component: "@test/stamps/admin#Seal",
        validate: (_value: unknown, args: PluginFieldValidateArgs) => {
          sealed.push(args.write);
          return args.write !== undefined || "Nobody says who seals this";
        },
      },
    ],
  },
});

describe.each(getConfiguredTestDialects())(
  "a check of a plugin's field type (%s)",
  dialect => {
    let t: TestNextly;
    let id: string;

    beforeAll(async () => {
      t = await createTestNextly({
        dialect,
        plugins: [stamps],
        collections: [
          defineCollection({
            slug: NOTES,
            status: true,
            fields: [
              text({ name: "title" }),
              pluginField({ name: "stamp", type: "stamp" }),
              pluginField({ name: "seal", type: "seal" }),
            ],
          }),
        ],
      });
      const may = [
        ["read", NOTES],
        ["update", NOTES],
      ] as [string, string][];
      await account(t, "ed", "Ed", minute(1));
      await giveRole(t, "ed", await role(t, "editor-of-notes", may));
      await account(t, "pia", "Pia", minute(2));
      await giveRole(
        t,
        "pia",
        await role(t, "publisher-of-notes", [...may, ["publish", NOTES]])
      );
      const { item } = await t.nextly.create({
        collection: NOTES,
        data: { title: "One", stamp: { by: "Ada" } },
      });
      id = String((item as { id: unknown }).id);
    }, 60_000);

    afterAll(async () => {
      await t.destroy();
    });

    /** What the check says, and what the save of the same says, as `who`. */
    async function both(
      who: ConstructorParameters<typeof Nextly>[0],
      stamp: object
    ) {
      const nextly = new Nextly(who);
      const data = { title: "One", stamp };
      const checked = await nextly.fields.check({
        collection: NOTES,
        id,
        data,
        typesToldOfSave: true,
      });
      const told = (problems: readonly { path: string; message: string }[]) =>
        problems.map(({ path, message }) => ({ path, message }));
      const saved = await nextly
        .update({
          collection: NOTES,
          id,
          data: { ...data, _overwrite: true },
        })
        .then(
          () => [],
          (error: unknown) => {
            if (!NextlyError.is(error)) throw error;
            return told(
              (
                error.publicData as {
                  errors: { path: string; message: string }[];
                }
              ).errors
            );
          }
        );
      return {
        checked: checked.kind === "checked" ? told(checked.problems) : checked,
        saved,
      };
    }

    it("answers with what is to be saved, and nothing else of the entry it was asked about", async () => {
      const checked = await new Nextly({ user: { id: "pia" } }).fields.check({
        collection: NOTES,
        id,
        data: {},
        typesToldOfSave: true,
      });
      expect(checked).toEqual({
        kind: "checked",
        data: {},
        texts: [],
        isChanged: false,
        foreseen: {},
        needed: [],
        problems: [],
      });
    });

    it("lets through what somebody leaves as it is stored, whoever they are", async () => {
      expect(await both({ user: { id: "ed" } }, { by: "Ada" })).toEqual({
        checked: [],
        saved: [],
      });
    });

    it("refuses as the save does what the person may not change, and not what they may", async () => {
      const refused = [
        {
          path: "stamp",
          message: "Only somebody who may publish changes the stamp.",
        },
      ];
      expect(await both({ user: { id: "ed" } }, { by: "Ed" })).toEqual({
        checked: refused,
        saved: refused,
      });
      expect(await both({ user: { id: "pia" } }, { by: "Pia" })).toEqual({
        checked: [],
        saved: [],
      });
      expect(writes).not.toContain(undefined);
    });

    it("tells the type of no write unless it is asked to, and takes no document of a type's own", async () => {
      const check = (typesToldOfSave: boolean) =>
        new Nextly({ user: { id: "pia" } }).fields.check({
          collection: NOTES,
          id,
          data: { stamp: { by: "Pia" }, seal: "wax" },
          typesToldOfSave,
        });
      expect(await check(true)).toMatchObject({
        kind: "checked",
        problems: [],
        data: { stamp: { by: "Pia" }, seal: "wax" },
      });
      expect(sealed.at(-1)).toMatchObject({ slug: NOTES, id });

      const asked = writes.length;
      expect(await check(false)).toMatchObject({
        kind: "checked",
        problems: [
          { path: "stamp", code: "FIELD_NOT_SET_HERE" },
          { path: "seal", message: "Nobody says who seals this." },
        ],
      });
      expect(writes).toHaveLength(asked);
      expect(sealed.at(-1)).toBeUndefined();
    });

    it("judges a key by what the key may do, and not by what its owner may", async () => {
      const grants = ["read", "update"].map(action => ({
        slug: `${action}-${NOTES}`,
        action,
        resource: NOTES,
      }));
      const { checked, saved } = await both(
        {
          user: { id: "pia" },
          actor: {
            actorType: "apiKey",
            permissions: grants.map(({ slug }) => slug),
            grants,
          },
        } as ConstructorParameters<typeof Nextly>[0],
        { by: "a script" }
      );
      expect(checked).toEqual(saved);
      expect(saved).toHaveLength(1);
    });
  }
);
