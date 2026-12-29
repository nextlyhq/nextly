/**
 * Publishing every language of an entry or a Single, where the database refuses
 * a statement of its own accord: while nothing is published yet, the answer is
 * the database's reason, as a save's is (a deadlock is `CONFLICT`, a value taken
 * `DUPLICATE`), never the 500 of an unexpected failure. It holds none of the
 * driver's text, and nothing is published. The control is a failure no database
 * raised, which stays the 500.
 *
 * Around the commit (the second suite) the reason is named only where it is
 * certain that nothing was stored. Once stored, the caller is told that the
 * change was saved. A connection lost while the database commits leaves the
 * outcome unknown, so the answer never asks to send the change again.
 */
import { afterEach, describe, expect, it, vi } from "vitest";

import { runWithRequestCaller } from "../../../auth/caller-scope";
import { defineCollection, defineSingle, text } from "../../../config";
import { dispatchCollections } from "../../../dispatcher/handlers/collection-dispatcher";
import { dispatchSingles } from "../../../dispatcher/handlers/single-dispatcher";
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
import { ServiceContainer } from "../../../services/index";
import { CollectionMutationService } from "../../collections/services/collection-mutation-service";
import { SingleQueryService } from "../../singles/services/single-query-service";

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

/** Run `work` as the site's owner, signed in, as a REST dispatch is. */
const asOwner = <T>(owner: string, work: () => Promise<T>) =>
  runWithRequestCaller(
    {
      userId: owner,
      actor: { type: "user", id: owner },
      roles: ["super-admin"],
    },
    work
  );

/** The driver's error, as the adapter rejects with it. */
const driverError = (driver: object) =>
  Object.assign(new Error("the driver's own text"), driver);

const ASKS_AGAIN = /again|retry|exists/i;

describe.each(getConfiguredTestDialects())(
  "what a caller is told around the commit (%s)",
  (dialect: TestDialect) => {
    const refusals = {
      postgresql: [{ code: "40P01" }, { code: "23505" }],
      mysql: [
        { code: "ER_LOCK_DEADLOCK", errno: 1213 },
        { code: "ER_DUP_ENTRY", errno: 1062 },
      ],
      sqlite: [{ code: "SQLITE_LOCKED" }, { code: "SQLITE_CONSTRAINT_UNIQUE" }],
    }[dialect];
    const lost = [
      { code: "ECONNRESET" },
      { code: "ETIMEDOUT" },
      {
        postgresql: { code: "57P01" },
        mysql: { code: "PROTOCOL_CONNECTION_LOST" },
        sqlite: { code: "ECONNRESET" },
      }[dialect],
    ];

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
      const { item: person } = await t.nextly.users.create({
        data: {
          email: "owner@example.com",
          password: "Password123!",
          name: "Owner",
          isActive: true,
        },
      });
      const owner = String(person.id);
      const stored = async (table: string) =>
        (
          await t.adapter.select<{ status: string; title: string }>(table, {
            columns: ["status", "title"],
          })
        )[0];
      const save = (title: string) =>
        t.nextly.updateSingle({
          slug: HOME,
          data: { title, heading: "h", _overwrite: true },
          overrideAccess: true,
        });
      await save("A");
      const newEntry = async () =>
        String(
          (
            (
              await t.nextly.create({
                collection: PAGES,
                data: { title: "A", heading: "h" },
                overrideAccess: true,
              })
            ).item as { id: unknown }
          ).id
        );
      return {
        t,
        save,
        newEntry,
        single: () => stored(`single_${HOME}`),
        entryStatus: async (id: string) =>
          (
            (await t.nextly.findByID({
              collection: PAGES,
              id,
              overrideAccess: true,
            })) as { status?: string }
          ).status,
        publishEntry: (id: string) =>
          asOwner(owner, () =>
            dispatchCollections(
              new ServiceContainer(t.adapter),
              "publishAllLocales",
              { collectionName: PAGES, entryId: id } as never,
              { _overwrite: true }
            )
          ),
        publishSingle: () =>
          asOwner(owner, () =>
            dispatchSingles(
              "publishAllSingleLocales",
              { slug: HOME } as never,
              { _overwrite: true }
            )
          ),
      };
    }

    it("after the commit, says over REST and in the service's own result that an entry's publish was saved, never the refusal", async () => {
      const { t, newEntry, entryStatus, publishEntry } = await boot();
      const failsOnce = (driver: object) =>
        vi
          .spyOn(
            CollectionMutationService.prototype as unknown as {
              readCompanionSlugsAllLocales: () => Promise<unknown>;
            },
            "readCompanionSlugsAllLocales"
          )
          .mockRejectedValueOnce(driverError(driver));
      const service = t.getService("collectionsHandler") as unknown as {
        publishAllLocales(p: object): Promise<Record<string, unknown>>;
      };

      for (const driver of refusals) {
        const id = await newEntry();
        failsOnce(driver);
        const told = await refusalOf(publishEntry(id));
        expect([told.code, told.publicMessage]).toEqual([
          "INTERNAL_ERROR",
          "The change was saved, but the request could not be completed.",
        ]);
        expect(await entryStatus(id)).toBe("published");

        const other = await newEntry();
        failsOnce(driver);
        const raw = await service.publishAllLocales({
          collectionName: PAGES,
          entryId: other,
          overrideAccess: true,
          data: { _overwrite: true },
        });
        expect([raw.committed, raw.statusCode, raw.code]).toEqual([
          true,
          500,
          undefined,
        ]);
        expect(await entryStatus(other)).toBe("published");
      }
    }, 60_000);

    it("after the commit, a Single's save says so too, in the service's own result as well", async () => {
      const { t, save, single } = await boot();
      const failsOnce = (driver: object) =>
        vi
          .spyOn(SingleQueryService.prototype, "expandRelationshipFields")
          .mockRejectedValueOnce(driverError(driver));
      const service = t.getService("singleEntryService") as unknown as {
        update(
          slug: string,
          data: object,
          options: object
        ): Promise<Record<string, unknown>>;
      };

      for (const [n, driver] of refusals.entries()) {
        failsOnce(driver);
        const told = await refusalOf(save(`Saved ${n}`));
        expect([told.code, told.publicMessage]).toEqual([
          "INTERNAL_ERROR",
          "The change was saved, but the request could not be completed.",
        ]);
        expect((await single())?.title).toBe(`Saved ${n}`);

        failsOnce(driver);
        const raw = await service.update(
          HOME,
          { title: `Raw ${n}`, _overwrite: true },
          { overrideAccess: true }
        );
        expect([raw.committed, raw.statusCode, raw.code]).toEqual([
          true,
          500,
          undefined,
        ]);
        expect(String(raw.message)).not.toMatch(ASKS_AGAIN);
        expect((await single())?.title).toBe(`Raw ${n}`);
      }
    }, 60_000);

    it("where the connection is lost while the database commits, never asks to send the change again", async () => {
      const {
        t,
        save,
        single,
        newEntry,
        entryStatus,
        publishEntry,
        publishSingle,
      } = await boot();
      const { adapter } = t;
      const transaction = adapter.transaction.bind(adapter);
      /** The next transaction commits, and its answer never arrives. */
      const answerLost = (driver: object) =>
        vi
          .spyOn(adapter, "transaction")
          .mockImplementationOnce(async (work, options) => {
            await transaction(work, options);
            throw driverError(driver);
          });
      const expectUnknown = (told: NextlyError) => {
        expect([told.code, told.statusCode]).toEqual(["INTERNAL_ERROR", 500]);
        expect(told.publicMessage).not.toMatch(ASKS_AGAIN);
      };

      for (const [n, driver] of lost.entries()) {
        answerLost(driver);
        expectUnknown(await refusalOf(save(`Lost ${n}`)));
        expect((await single())?.title).toBe(`Lost ${n}`);

        const id = await newEntry();
        answerLost(driver);
        expectUnknown(await refusalOf(publishEntry(id)));
        expect(await entryStatus(id)).toBe("published");
      }

      expect((await single())?.status).toBe("draft");
      answerLost(lost[0]);
      expectUnknown(await refusalOf(publishSingle()));
      expect((await single())?.status).toBe("published");
    }, 60_000);
  }
);
