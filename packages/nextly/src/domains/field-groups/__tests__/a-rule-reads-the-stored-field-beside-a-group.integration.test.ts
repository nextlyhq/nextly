/**
 * Whether a field group's own group is shown may hang on a field beside it. A
 * save that does not name that field is judged by the one stored: a value its
 * writer was not shown stays, and one they were shown and left out goes.
 *
 * The names have two words, which a column spells differently. A broken save
 * looks for the stored field under the column's name, finds none, and gives the
 * opposite answer both times.
 *
 * @module domains/field-groups/__tests__/a-rule-reads-the-stored-field-beside-a-group.integration.test
 */
import { afterEach, describe, expect, it } from "vitest";

import {
  grantTo,
  userWhoMay,
} from "../../../__tests__/fixtures/permission-holders";
import {
  defineCollection,
  defineFieldGroup,
  defineSingle,
  fieldGroup,
  group,
  text,
} from "../../../config";
import { STORAGE_MODES } from "../../../plugins/__tests__/helpers/dialect-matrix";
import {
  createTestNextly,
  getConfiguredTestDialects,
  type TestNextly,
} from "../../../plugins/test-nextly";

type Doc = Record<string, unknown>;
type Rule = (args: { data?: Doc }) => boolean;

const box = (name: string, read: Rule) =>
  group({
    name,
    access: { read },
    fields: [
      text({ name: "note" }),
      text({ name: "innerCode", localized: false }),
    ],
  });

describe.each(getConfiguredTestDialects())(
  "a group shown by the field beside it (%s)",
  dialect => {
    let t: TestNextly | undefined;

    afterEach(async () => {
      await t?.destroy();
      t = undefined;
    });

    describe.each(STORAGE_MODES)("$name", ({ perLanguageStorage }) => {
      it.each(["entry", "Single"] as const)(
        "of %s is judged by that field as stored",
        async kind => {
          const fields = [
            text({ name: "title" }),
            fieldGroup({ name: "card", component: "card" }),
          ];
          t = await createTestNextly({
            dialect,
            perLanguageStorage,
            fieldGroups: [
              defineFieldGroup({
                slug: "card",
                fields: [
                  text({ name: "meantFor", localized: false }),
                  box("hiddenBox", ({ data }) => data?.meantFor !== "staff"),
                  box("shownBox", ({ data }) => data?.meantFor === "staff"),
                ],
              }),
            ],
            collections: [defineCollection({ slug: "things", fields })],
            singles: [defineSingle({ slug: "home", fields })],
          });
          await userWhoMay(t, "helper", "read", ["things", "home"]);
          await grantTo(t, "helper", "update", ["things", "home"]);
          const { nextly } = t;
          const held = { note: "first", innerCode: "stored" };
          const data = {
            title: "first",
            card: { meantFor: "staff", hiddenBox: held, shownBox: held },
          };
          let target: Doc = { slug: "home" };
          const save = (change: Doc, as: object = {}) => {
            const asked = {
              ...target,
              ...as,
              data: { ...change, _overwrite: true },
            } as never;
            return kind === "Single"
              ? nextly.updateSingle(asked)
              : nextly.update(asked);
          };
          const read = async (as: object = {}) => {
            const asked = { ...target, ...as } as never;
            const item = (await (kind === "Single"
              ? nextly.findSingle(asked)
              : nextly.findByID(asked))) as unknown as { card: Doc };
            return item.card;
          };
          if (kind === "Single") await save(data);
          else {
            const { item } = (await nextly.create({
              collection: "things",
              data,
            } as never)) as unknown as { item: { id: string } };
            target = { collection: "things", id: item.id };
          }

          const helper = { user: { id: "helper" }, overrideAccess: false };
          const shown = await read(helper);
          expect(shown).not.toHaveProperty("hiddenBox");
          expect(shown.shownBox).toMatchObject(held);
          await save(
            {
              card: {
                id: shown.id,
                hiddenBox: { note: "changed" },
                shownBox: { note: "changed" },
              },
            },
            helper
          );

          const card = await read();
          expect(card.meantFor).toBe("staff");
          expect(card.hiddenBox).toMatchObject({
            note: "changed",
            innerCode: "stored",
          });
          const { note, innerCode } = card.shownBox as Doc;
          expect([note, innerCode ?? null]).toEqual(["changed", null]);
        }
      );
    });
  }
);
