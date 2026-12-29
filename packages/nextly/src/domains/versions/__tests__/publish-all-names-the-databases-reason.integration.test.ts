/**
 * Publishing every language of an entry or a Single, where the database refuses
 * a statement of its own accord: while nothing is published yet, the answer is
 * the database's reason, as a save's is (a deadlock is `CONFLICT`, a value taken
 * `DUPLICATE`), never the 500 of an unexpected failure. It holds none of the
 * driver's text, and nothing is published. The control is a failure no database
 * raised, which stays the 500.
 */
import { afterEach, describe, expect, it, vi } from "vitest";

import { defineCollection, defineSingle, text } from "../../../config";
import {
  errorFromServiceEnvelope,
  type ServiceErrorEnvelope,
} from "../../../errors/from-service-envelope";
import { NextlyError } from "../../../errors/nextly-error";
import {
  createTestNextly,
  getConfiguredTestDialects,
  type TestDialect,
  type TestNextly,
} from "../../../plugins/test-nextly";

const PAGES = "reason_pages";
const HOME = "reason_home";
const fields = () => [
  text({ name: "title", localized: false }),
  text({ name: "heading", localized: true }),
];

let site: TestNextly | undefined;
afterEach(async () => {
  vi.restoreAllMocks();
  await site?.destroy();
  site = undefined;
});

/** What a service answered or threw, as the boundary hands it to the caller. */
async function refusalOf(call: Promise<unknown>): Promise<NextlyError> {
  const ended: unknown = await call.catch((error: unknown) => error);
  if (NextlyError.is(ended)) return ended;
  const envelope = ended as ServiceErrorEnvelope & { success?: boolean };
  expect(envelope.success).toBe(false);
  return errorFromServiceEnvelope(envelope);
}

describe.each(getConfiguredTestDialects())(
  "publishing every language where the database refuses (%s)",
  (dialect: TestDialect) => {
    const refusals = {
      postgresql: { deadlock: { code: "40P01" }, taken: { code: "23505" } },
      mysql: {
        deadlock: { code: "ER_LOCK_DEADLOCK", errno: 1213 },
        taken: { code: "ER_DUP_ENTRY", errno: 1062 },
      },
      sqlite: {
        deadlock: undefined,
        taken: { code: "SQLITE_CONSTRAINT_UNIQUE" },
      },
    }[dialect];

    async function boot() {
      const t = (site = await createTestNextly({
        dialect,
        collections: [
          defineCollection({
            slug: PAGES,
            localized: true,
            status: true,
            fields: fields(),
          }),
        ],
        singles: [
          defineSingle({
            slug: HOME,
            localized: true,
            status: true,
            fields: fields(),
          }),
        ],
        localization: { locales: ["en", "de"], defaultLocale: "en" },
      }));
      const data = { title: "A", heading: "h" };
      const { item } = await t.nextly.create({
        collection: PAGES,
        data,
        overrideAccess: true,
      });
      const id = String((item as { id: unknown }).id);
      await t.nextly.updateSingle({
        slug: HOME,
        data: { ...data, _overwrite: true },
        overrideAccess: true,
      });
      const entries = t.getService("collectionsHandler") as unknown as {
        publishAllLocales(p: object): Promise<unknown>;
      };
      const singles = t.getService("singleEntryService") as unknown as {
        publishAllLocales(slug: string, options: object): Promise<unknown>;
      };
      const statusOf = async (table: string) =>
        (
          await t.adapter.select<{ status: string }>(table, {
            columns: ["status"],
          })
        ).map(row => row.status);
      return {
        adapter: t.adapter,
        "an entry": {
          publish: () =>
            entries.publishAllLocales({
              collectionName: PAGES,
              entryId: id,
              overrideAccess: true,
              data: { _overwrite: true },
            }),
          status: () => statusOf(`dc_${PAGES}`),
        },
        "a Single": {
          publish: () =>
            singles.publishAllLocales(HOME, {
              overrideAccess: true,
              data: { _overwrite: true },
            }),
          status: () => statusOf(`single_${HOME}`),
        },
      };
    }

    it.each(["an entry", "a Single"] as const)(
      "answers its reason for %s, publishes nothing, and keeps the 500 for any other failure",
      async kind => {
        const booted = await boot();
        const { publish, status } = booted[kind];
        /** The publish, its transaction ended by `failure`. */
        const endedBy = (failure: Error) => {
          vi.spyOn(booted.adapter, "transaction").mockRejectedValueOnce(
            failure
          );
          return refusalOf(publish());
        };

        for (const [driver, code] of [
          [refusals.deadlock, "CONFLICT"],
          [refusals.taken, "DUPLICATE"],
        ] as const) {
          if (driver === undefined) continue;
          const error = await endedBy(
            Object.assign(new Error("the driver's own text"), driver)
          );
          expect([error.code, error.statusCode]).toEqual([code, 409]);
          expect(JSON.stringify(error.toResponseJSON("req"))).not.toContain(
            "driver's own"
          );
        }
        const other = await endedBy(new Error("something else"));
        expect([other.code, other.statusCode]).toEqual(["INTERNAL_ERROR", 500]);
        expect(await status()).toEqual(["draft"]);

        // The publish itself works: every refusal above was the database's.
        await publish();
        expect(await status()).toEqual(["published"]);
      },
      60_000
    );
  }
);
