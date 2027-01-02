/**
 * The log line of a save the database refuses names the statement and the database's reason, and
 * none of the values the save wrote, for a Single and a collection entry.
 */
import { inspect } from "node:util";

import { afterEach, describe, expect, it, vi } from "vitest";

import {
  defineCollection,
  defineSingle,
  group,
  password,
  text,
} from "../config";
import {
  createTestNextly,
  getConfiguredTestDialects,
  type TestNextly,
} from "../plugins/test-nextly";

const SITE = "logq_site";
const PAGES = "logq_pages";
const fields = () => [
  text({ name: "title" }),
  text({ name: "note" }),
  group({
    name: "door",
    fields: [text({ name: "label" }), password({ name: "doorcode" })],
  }),
];

let t: TestNextly | undefined;
afterEach(async () => {
  await t?.destroy();
  t = undefined;
});

describe.each(getConfiguredTestDialects())(
  "a save the database refuses, in the log (integration, %s)",
  dialect => {
    it.each([
      ["a Single", `single_${SITE}`],
      ["an entry", `dc_${PAGES}`],
    ])(
      "names the statement's reason and none of its values, for %s",
      async (kind, table) => {
        const logger = {
          debug: vi.fn(),
          info: vi.fn(),
          warn: vi.fn(),
          error: vi.fn(),
        };
        const site = (t = await createTestNextly({
          dialect,
          logger,
          singles: [defineSingle({ slug: SITE, fields: fields() } as never)],
          collections: [
            defineCollection({ slug: PAGES, fields: fields() } as never),
          ],
        }));
        const { id } = (
          (await site.nextly.create({
            collection: PAGES,
            overrideAccess: true,
            data: { title: "first", door: { doorcode: "door-code-1" } },
          } as never)) as unknown as { item: { id: string } }
        ).item;
        const save = (data: Record<string, unknown>) =>
          kind === "a Single"
            ? site.nextly.updateSingle({
                slug: SITE,
                overrideAccess: true,
                data: { ...data, _overwrite: true },
              } as never)
            : site.nextly.update({
                collection: PAGES,
                id,
                overrideAccess: true,
                data: { ...data, _overwrite: true },
              } as never);
        await save({ title: "first", door: { doorcode: "door-code-1" } });
        // Another row holds the title the save sends, under a rule of the database's own.
        const [row] = await site.adapter.select<Record<string, unknown>>(table);
        await site.adapter.insert(table, {
          ...row,
          id: "zz-other",
          title: "taken",
          ...("slug" in row ? { slug: "zz-other" } : {}),
        });
        await site.adapter.executeQuery(
          `CREATE UNIQUE INDEX logq_title ON ${table} (title${dialect === "mysql" ? "(100)" : ""})`
        );
        for (const write of Object.values(logger)) write.mockClear();

        const refused = await save({
          title: "taken",
          note: "a value of the page",
          door: { label: "the door's label" },
        }).then(
          () => undefined,
          (error: unknown) => error
        );

        // Refused, and what is answered holds none of the values either.
        expect(refused).toBeInstanceOf(Error);
        const answer = JSON.stringify(
          (
            refused as { toResponseJSON?(id: string): unknown }
          ).toResponseJSON?.("req")
        );
        expect(answer).toContain("code");
        expect(answer).not.toContain("a value of the page");
        expect(answer).not.toContain("the door's label");
        const lines = inspect(
          Object.values(logger).flatMap(write => write.mock.calls),
          { depth: Infinity, showHidden: true, maxStringLength: Infinity }
        );
        expect(lines).not.toContain("a value of the page");
        expect(lines).not.toContain("the door's label");
        expect(lines).not.toMatch(/\$2[aby]\$/);
        if (kind === "a Single") {
          expect(lines).toContain("Failed query: ");
          expect(lines).toMatch(/unique|duplicate/i);
        }
      },
      60_000
    );
  }
);
