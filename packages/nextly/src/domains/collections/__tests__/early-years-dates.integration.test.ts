/**
 * A date field's value in the years 1–99 reads back as it was written, on every read path.
 *
 * A date field is a `timestamp` without time zone on PostgreSQL, stored correctly in every year;
 * reading one back went through a decoder that took a year below 100 as two digits, so 0001-01-01
 * came back as 2001-01-01 by id, in a list and nested in a related entry alike. SQLite keeps the
 * instant as a number and was never affected. On MySQL a date field is a `TIMESTAMP`, whose range
 * starts in 1970, so these years are refused when written, as they always were.
 *
 * The plausible broken version: a fix on one read path only, the list or the nested read left on
 * the two-digit decoder.
 */
import { afterEach, describe, expect, it } from "vitest";

import { date, defineCollection, relationship, text } from "../../../config";
import {
  createTestNextly,
  getConfiguredTestDialects,
  type TestNextly,
} from "../../../plugins/test-nextly";

const events = defineCollection({
  slug: "eyd_events",
  fields: [text({ name: "title" }), date({ name: "happened" })],
});
const notes = defineCollection({
  slug: "eyd_notes",
  fields: [
    text({ name: "title" }),
    relationship({ name: "event", relationTo: "eyd_events" }),
  ],
});

/** Years the two-digit reading moved, beside ones it read right. */
const WRITTEN = [
  "0001-01-01T00:00:00.000Z",
  "0099-06-01T12:34:56.000Z",
  "0100-01-01T00:00:00.000Z",
  "2024-02-29T08:15:00.000Z",
];
const EARLY = new Set(WRITTEN.slice(0, 3));

type Event = { id: string; happened?: unknown };

/** A read value as an ISO string, whatever form the read path hands it in. */
const iso = (value: unknown): string | undefined =>
  value instanceof Date
    ? value.toISOString()
    : typeof value === "string"
      ? new Date(value).toISOString()
      : undefined;

let t: TestNextly | undefined;

afterEach(async () => {
  await t?.destroy();
  t = undefined;
});

describe.each(getConfiguredTestDialects())(
  "a date field in the years 1–99 (%s)",
  dialect => {
    it.each(WRITTEN)(
      "reads %s back as written on every read path",
      async written => {
        t = await createTestNextly({ dialect, collections: [events, notes] });
        const write = t.nextly.create({
          collection: "eyd_events" as never,
          data: { title: written, happened: written } as never,
        });
        // MySQL's TIMESTAMP holds 1970 onwards: an early year is refused when written.
        if (dialect === "mysql" && EARLY.has(written)) {
          await expect(write).rejects.toBeDefined();
          return;
        }
        const id = ((await write).item as Event).id;
        const note = await t.nextly.create({
          collection: "eyd_notes" as never,
          data: { title: "note", event: id } as never,
        });

        const byId = (await t.nextly.findByID({
          collection: "eyd_events" as never,
          id: id as never,
        })) as Event;
        const listed = (
          await t.nextly.find({
            collection: "eyd_events" as never,
            where: { id: { equals: id } } as never,
          })
        ).items as Event[];
        const nested = (await t.nextly.findByID({
          collection: "eyd_notes" as never,
          id: (note.item as { id: string }).id as never,
          depth: 1,
        } as never)) as { event?: Event };

        expect(iso(byId.happened), "by id").toBe(written);
        expect(iso(listed[0]?.happened), "in a list").toBe(written);
        expect(iso(nested.event?.happened), "nested in a related entry").toBe(
          written
        );
      }
    );
  }
);
