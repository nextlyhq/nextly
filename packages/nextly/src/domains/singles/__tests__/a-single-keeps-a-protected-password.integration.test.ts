/**
 * A password still works after a save by somebody who may not change it: in a
 * group and in a repeater, of a Single as of an entry.
 *
 * Such a container is written whole, so the password a rule keeps from the
 * writer is put back as it is stored. The plausible broken save takes what was
 * put back for a new password, and nobody can sign in with the old one again.
 *
 * @module domains/singles/__tests__/a-single-keeps-a-protected-password.integration.test
 */
import { afterEach, describe, expect, it } from "vitest";

import {
  grantTo,
  userWhoMay,
} from "../../../__tests__/fixtures/permission-holders";
import { verifyPassword } from "../../../auth/password";
import {
  defineCollection,
  defineSingle,
  group,
  password,
  repeater,
  text,
} from "../../../config";
import { STORAGE_MODES } from "../../../plugins/__tests__/helpers/dialect-matrix";
import {
  createTestNextly,
  getConfiguredTestDialects,
  type TestNextly,
} from "../../../plugins/test-nextly";

type Doc = Record<string, unknown>;
type Held = Doc & { pin?: string };

const PIN = "the password set first";

const opened = (value: unknown): unknown =>
  typeof value === "string" ? JSON.parse(value) : value;

describe.each(getConfiguredTestDialects())(
  "a protected password (%s)",
  dialect => {
    let t: TestNextly | undefined;

    afterEach(async () => {
      await t?.destroy();
      t = undefined;
    });

    describe.each(STORAGE_MODES)("$name", ({ perLanguageStorage }) => {
      it.each(["Single", "entry"] as const)(
        "of %s works after somebody who may not change it has saved",
        async kind => {
          const held = () => [
            text({ name: "words" }),
            password({ name: "pin", access: { update: () => false } }),
          ];
          const fields = [
            text({ name: "title" }),
            group({ name: "box", fields: held() }),
            repeater({ name: "lines", fields: held() }),
          ];
          t = await createTestNextly({
            dialect,
            perLanguageStorage,
            collections: [defineCollection({ slug: "things", fields })],
            singles: [defineSingle({ slug: "home", fields })],
          });
          await userWhoMay(t, "helper", "read", ["things", "home"]);
          await grantTo(t, "helper", "update", ["things", "home"]);
          const { nextly, adapter } = t;
          const data = {
            title: "first",
            box: { words: "words", pin: PIN },
            lines: [{ id: "r1", words: "words", pin: PIN }],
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
          if (kind === "Single") await save(data);
          else {
            const { item } = (await nextly.create({
              collection: "things",
              data,
            } as never)) as unknown as { item: { id: string } };
            target = { collection: "things", id: item.id };
          }

          const helper = { user: { id: "helper" }, overrideAccess: false };
          const asked = { ...target, ...helper } as never;
          const read = (await (kind === "Single"
            ? nextly.findSingle(asked)
            : nextly.findByID(asked))) as unknown as Doc;
          await save(
            {
              title: "then",
              box: { ...(read.box as Doc), pin: "" },
              lines: (read.lines as Doc[]).map(row => ({ ...row, pin: "" })),
            },
            helper
          );

          const table = kind === "Single" ? "single_home" : "dc_things";
          const [row] = await adapter.select<Doc>(table, {});
          expect(row!.title ?? "then").toBe("then");
          const box = opened(row!.box) as Held;
          const [line] = opened(row!.lines) as Held[];
          for (const { pin } of [box, line!]) {
            expect(await verifyPassword(PIN, pin ?? "")).toBe(true);
          }
        }
      );
    });
  }
);
