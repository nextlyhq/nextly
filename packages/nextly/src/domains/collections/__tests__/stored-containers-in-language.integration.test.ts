/**
 * A container shared by every language, read whole. A reader that does not
 * ask for its language (`wholeInLanguage`) is answered exactly as before: the
 * stored structure, byte for byte, with no language's text in it. The read
 * the drop judgement makes (`readStoredContainers`) is answered with the
 * language's text laid over the shared rows, each row's text by its own id.
 * Both read on the connection they are handed, and on no other.
 *
 * Run on every dialect the machine reaches.
 *
 * @module domains/collections/__tests__/stored-containers-in-language.integration.test
 */
import { afterEach, describe, expect, it } from "vitest";

import { defineCollection, repeater, text } from "../../../config";
import {
  createTestNextly,
  getConfiguredTestDialects,
  type TestDialect,
  type TestNextly,
} from "../../../plugins/test-nextly";
import type { VersionsDbApi } from "../../versions/db-api";
import {
  entryWriteContext,
  readStoredFieldsOn,
  type StoredFieldConnection,
} from "../services/stored-field-read";

const SLUG = "guides";

let current: TestNextly | undefined;
afterEach(async () => {
  await current?.destroy();
  current = undefined;
});

/** `target`, with the name of every method it is asked to run recorded. */
function recorded<T extends object>(
  target: T
): { through: T; calls: string[] } {
  const calls: string[] = [];
  const through = new Proxy(target, {
    get(held, key) {
      const value = Reflect.get(held, key) as unknown;
      if (typeof value !== "function") return value;
      return (...args: unknown[]) => {
        calls.push(
          `${String(key)} ${typeof args[0] === "string" ? args[0] : ""}`.trim()
        );
        return (value as (...a: unknown[]) => unknown).apply(held, args);
      };
    },
  });
  return { through, calls };
}

describe.each(getConfiguredTestDialects())(
  "a container shared by every language, read whole (%s)",
  (dialect: TestDialect) => {
    async function seeded(): Promise<{
      t: TestNextly;
      id: string;
      ids: string[];
    }> {
      current = await createTestNextly({
        dialect,
        localization: { locales: ["en", "de"], defaultLocale: "en" },
        collections: [
          defineCollection({
            slug: SLUG,
            localized: true,
            fields: [
              text({ name: "title" }),
              repeater({
                name: "steps",
                fields: [text({ name: "label", localized: true })],
              }),
            ],
          }),
        ],
      });
      const t = current;
      const created = (await t.nextly.create({
        collection: SLUG,
        data: { title: "A guide", steps: [{ label: "one" }, { label: "two" }] },
        overrideAccess: true,
      })) as unknown as { item: { id: string } };
      const id = String(created.item.id);
      const stored = (await t.nextly.findByID({
        collection: SLUG,
        id,
        overrideAccess: true,
        depth: 0,
      })) as unknown as { steps: { id: string }[] };
      const ids = stored.steps.map(step => step.id);
      // German text for each row.
      await t.nextly.update({
        collection: SLUG,
        id,
        locale: "de",
        data: {
          steps: [
            { id: ids[0], label: "eins" },
            { id: ids[1], label: "zwei" },
          ],
          _overwrite: true,
        },
        overrideAccess: true,
      } as never);
      // The shared rows reordered after the German was written, so the German
      // is held in the old order: a text laid over by position would land on
      // the other row.
      await t.nextly.update({
        collection: SLUG,
        id,
        data: {
          steps: [
            { id: ids[1], label: "two" },
            { id: ids[0], label: "one" },
          ],
          _overwrite: true,
        },
        overrideAccess: true,
      } as never);
      return { t, id, ids };
    }

    it("answers a reader that does not ask for the language with the stored structure alone, as before", async () => {
      const { t, id } = await seeded();
      const connection: StoredFieldConnection = {
        db: t.adapter as unknown as VersionsDbApi,
        executor: undefined,
        defaultLocale: "en",
      };
      const read = await readStoredFieldsOn(
        connection,
        { only: "", admits: () => true },
        { collection: SLUG, id, fields: ["steps"], form: "draft", locale: "de" }
      );
      const held = read.values.get("steps");
      // The structure as the row stores it: the same value, and no German.
      const [row] = await t.adapter.select<Record<string, unknown>>(
        `dc_${SLUG}`,
        { where: { and: [{ column: "id", op: "=", value: id }] } }
      );
      const column = row!.steps;
      const structure =
        typeof column === "string" ? (JSON.parse(column) as unknown) : column;
      expect(held).toEqual({ kind: "value", value: structure });
      expect(JSON.stringify(held)).not.toContain("eins");
    });

    it("answers the drop judgement's read with each row's own text in the language, by its id", async () => {
      const { t, id, ids } = await seeded();
      // Read as a write reads, inside its transaction, on its connection: the
      // transaction's adapter and its query builder, each call recorded.
      let db: ReturnType<typeof recorded<VersionsDbApi>> | undefined;
      let executor: ReturnType<typeof recorded<object>> | undefined;
      const [german, english] = await t.adapter.transaction(async tx => {
        // German text written inside the transaction and not yet committed:
        // only a read on the write's own connection can see it.
        const uncommitted = {
          [ids[0]!]: { label: "eins, noch nicht gespeichert" },
          [ids[1]!]: { label: "zwei, noch nicht gespeichert" },
        };
        await tx.update(
          `dc_${SLUG}_locales`,
          {
            // SQLite keeps JSON as text; the others take the value.
            steps:
              dialect === "sqlite" ? JSON.stringify(uncommitted) : uncommitted,
          },
          {
            and: [
              { column: "_parent", op: "=", value: id },
              { column: "_locale", op: "=", value: "de" },
            ],
          }
        );
        db = recorded(tx as unknown as VersionsDbApi);
        executor = recorded(tx.getDrizzle() as object);
        const write = entryWriteContext({
          kind: "collection",
          slug: SLUG,
          id,
          connection: {
            db: db.through,
            executor: executor.through,
            defaultLocale: "en",
          },
        });
        return [
          await write.readStoredContainers!(["steps"], "de"),
          await write.readStoredContainers!(["steps"], undefined),
        ] as const;
      });
      const order = (read: unknown) =>
        (read as ReadonlyMap<string, { value: { id: string }[] }>)
          .get("steps")!
          .value.map(step => step.id);
      expect(order(german)).toEqual([ids[1], ids[0]]);
      const labels = (read: unknown) =>
        Object.fromEntries(
          (
            read as ReadonlyMap<
              string,
              { value: { id: string; label: unknown }[] }
            >
          )
            .get("steps")!
            .value.map(step => [step.id, step.label])
        );
      expect(labels(german)).toEqual({
        [ids[0]!]: "eins, noch nicht gespeichert",
        [ids[1]!]: "zwei, noch nicht gespeichert",
      });
      expect(labels(english)).toEqual({ [ids[0]!]: "one", [ids[1]!]: "two" });
      // The shared rows were read through the transaction's adapter, and each
      // language's text through its query builder.
      expect(
        db!.calls.filter(call => call === `select dc_${SLUG}`)
      ).toHaveLength(2);
      expect(executor!.calls).toContain("select");
    });
  }
);
