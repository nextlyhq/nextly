/**
 * A server that started before `migrate:field-groups --apply` and never restarts keeps its
 * field-group content through the migration and after it.
 *
 * The server is a process of its own (`helpers/content-server-child.ts`), booted on the legacy
 * site, because what a server remembers about storage names lives in its process: the
 * migrating process forgets what it resolved, and a server beside it in the same process would
 * be told to forget too, which no real server is. The migration runs here, and at each of its stop
 * points, and after it ends, the server is asked to read the group and to save it.
 *
 * What separates a correct server from a plausibly broken one:
 * - every read returns the group's content, never an empty group: a server still reading the
 *   legacy table would find it gone and read nothing;
 * - a read returns the group's translation with the rest of it: a server that found the moved
 *   table and then read the translations under the companion's old name would return the shared
 *   values alone;
 * - every save either succeeds, and is found afterwards under the current names, or is refused
 *   with `FIELD_GROUP_STORAGE_MOVING`, and then succeeds when retried as the refusal says: a server
 *   that wrote under a legacy name would leave its save where no reader looks;
 * - no legacy table or registry is left, and none is created again;
 * - and back: the same server, still never restarted, serves through a rollback (`--down`) the
 *   same way, and the run finishes though the server saves throughout it, in both directions.
 *
 * @module domains/field-groups/__tests__/field-group-content-through-migration.integration.test
 */
import { join } from "node:path";

import { afterEach, describe, expect, it, vi } from "vitest";

const loaded = vi.hoisted(() => ({ config: undefined as unknown }));
vi.mock("../../../cli/utils/config-loader", async importOriginal => ({
  ...(await importOriginal<
    typeof import("../../../cli/utils/config-loader")
  >()),
  loadConfig: async () => ({
    config: loaded.config,
    configPath: "/virtual/nextly.config.ts",
    dependencies: [],
  }),
}));

import { withStopPoints } from "../../schema/migrate/stop-points";
import {
  startScript,
  type Holder,
} from "../../schema/pipeline/__tests__/helpers/schema-lock-world";
import { getConfiguredTestDialects } from "../../../plugins/test-nextly";
import type { CollectionsHandler } from "../../../services/collections-handler";
import { seedLiveAuthor } from "../../releases/__tests__/helpers/live-author";
import {
  ANY_EDITABLE_STATE,
  scheduleAsItStands,
} from "../../releases/__tests__/helpers/release-writes";
import { ReleasesRepository } from "../../releases/releases-repository";
import { perLanguageStorageEnabled } from "../../i18n/per-language-storage";

import {
  LIVE_COLLECTION,
  LIVE_DECLARED,
  LIVE_DRAFTS,
  LIVE_LOCALIZATION,
  LIVE_SINGLE,
} from "./helpers/live-site-entities";
import {
  legacyObjects,
  openStorageGenerationSite,
  type StorageGenerationSite,
} from "./helpers/storage-generation-site";

const SERVER = join(__dirname, "helpers", "content-server-child.ts");

let site: StorageGenerationSite | undefined;
let server: Holder | undefined;

afterEach(async () => {
  server?.kill("SIGKILL");
  await server?.exited;
  server = undefined;
  await site?.close();
  site = undefined;
  vi.unstubAllEnvs();
});

let asked = 0;

/** Ask the server one request and wait for its answer line. */
async function ask(holder: Holder, request: string): Promise<string> {
  const id = `r${++asked}`;
  holder.send(`${id} ${request}`);
  const deadline = Date.now() + 60_000;
  for (;;) {
    const answer = holder.lines().find(line => line.startsWith(`${id} `));
    if (answer !== undefined) return answer.slice(id.length + 1);
    if (Date.now() > deadline) {
      throw new Error(`the server did not answer "${request}"`);
    }
    await new Promise(resolve => setTimeout(resolve, 50));
  }
}

/**
 * A read's answer as the group's heading, or the whole answer when it was not a read. Every save
 * writes the heading as the translated tagline too, so a read whose translation did not come back
 * with it answers saying so rather than as the heading.
 */
async function readHeading(holder: Holder, id: string): Promise<unknown> {
  return headingOf(await ask(holder, `read ${id}`));
}

/** A read's answer as `readHeading` gives it. */
function headingOf(answer: string): unknown {
  if (!answer.startsWith("OK ")) return answer;
  const card = JSON.parse(answer.slice(3)) as {
    heading?: unknown;
    tagline?: unknown;
  } | null;
  if (card === null) return "(empty group)";
  if (card.tagline !== card.heading) {
    return `heading ${String(card.heading)} without its translation (${String(card.tagline)})`;
  }
  return card.heading;
}

describe.each(getConfiguredTestDialects())(
  "a server started before the field-group storage migration (%s)",
  dialect => {
    it("reads every group's content and saves under the current names, through the migration and after it, without restarting", async () => {
      site = await openStorageGenerationSite({
        dialect,
        loaded,
        legacy: true,
        sqliteFile: true,
        localization: LIVE_LOCALIZATION,
      });
      // The legacy site, with content in the group.
      const first = await site.developmentStart(LIVE_DECLARED);
      const created = await first.nextly.create({
        collection: LIVE_COLLECTION as never,
        data: {
          title: "P",
          card: { heading: "Kept", tagline: "Kept" },
        } as never,
      });
      const id = (created.item as { id: string }).id;

      server = startScript(SERVER, [
        dialect,
        site.url!,
        perLanguageStorageEnabled() ? "on" : "off",
      ]);
      await server.printed("READY");
      // The control: before the migration the server reads the group.
      expect(await readHeading(server, id)).toBe("Kept");

      // At each stop point the run reaches, the server reads and saves.
      let expected = "Kept";
      let saves = 0;
      const atPoints: string[] = [];
      const visit = async (point: string) => {
        expect(await readHeading(server!, id), `read at ${point}`).toBe(
          expected
        );
        const heading = `saved-${++saves}`;
        const answer = await ask(server!, `save ${id} ${heading}`);
        if (answer === "OK") expected = heading;
        else {
          expect(answer, `save at ${point}`).toMatch(
            /^REFUSED FIELD_GROUP_STORAGE_MOVING /
          );
        }
        atPoints.push(point);
      };
      const outcome = await withStopPoints(visit, () => site!.migrateStorage());
      expect(outcome.ran).toBe(true);

      // After it ends, the same server, never restarted.
      expect(await readHeading(server, id), "read after the run").toBe(
        expected
      );
      let answer = await ask(server, `save ${id} after`);
      if (answer !== "OK") {
        expect(answer).toMatch(/^REFUSED FIELD_GROUP_STORAGE_MOVING /);
        answer = await ask(server, `save ${id} after`);
      }
      expect(answer, "a save after the run, retried as it says").toBe("OK");
      expect(await readHeading(server, id)).toBe("after");

      // A fresh start finds the last save under the current names, and no legacy object is left.
      const fresh = await site.developmentStart(LIVE_DECLARED);
      const read = await fresh.nextly.findByID({
        overrideAccess: true,
        collection: LIVE_COLLECTION as never,
        id,
      });
      const item = ((read as { item?: unknown }).item ?? read) as {
        card?: { heading?: unknown };
      };
      expect(item.card?.heading).toBe("after");
      expect(await legacyObjects(site.adapter, dialect)).toEqual([]);
      const upPoints = atPoints.length;

      // And back: a rollback, the same server still never restarted, saving throughout it.
      expected = "after";
      const back = await withStopPoints(visit, () =>
        site!.migrateStorage({ direction: "down" })
      );
      expect(back.ran).toBe(true);
      expect(await readHeading(server, id), "read after the rollback").toBe(
        expected
      );
      answer = await ask(server, `save ${id} rolled-back`);
      if (answer !== "OK") {
        expect(answer).toMatch(/^REFUSED FIELD_GROUP_STORAGE_MOVING /);
        answer = await ask(server, `save ${id} rolled-back`);
      }
      expect(answer, "a save after the rollback, retried as it says").toBe(
        "OK"
      );
      expect(await readHeading(server, id)).toBe("rolled-back");

      // Both runs stopped where the server was asked, so "throughout" was more than before and
      // after, each way.
      expect(upPoints).toBeGreaterThan(2);
      expect(atPoints.length - upPoints).toBeGreaterThan(2);
    }, 300_000);

    /** The legacy site with content, a server started on it, and the migration then run. */
    const openMigratedUnder = async (
      options: { migrate?: boolean; before?: () => Promise<void> } = {}
    ) => {
      site = await openStorageGenerationSite({
        dialect,
        loaded,
        legacy: true,
        sqliteFile: true,
        localization: LIVE_LOCALIZATION,
      });
      const first = await site.developmentStart(LIVE_DECLARED);
      const card = { heading: "Kept", tagline: "Kept" };
      const created = await first.nextly.create({
        collection: LIVE_COLLECTION as never,
        data: { title: "P", card } as never,
      });
      await first.nextly.updateSingle({
        slug: LIVE_SINGLE as never,
        data: { title: "H", card, _overwrite: true } as never,
      });
      server = startScript(SERVER, [
        dialect,
        site.url!,
        perLanguageStorageEnabled() ? "on" : "off",
      ]);
      await server.printed("READY");
      await options.before?.();
      if (options.migrate !== false) {
        expect((await site.migrateStorage()).ran).toBe(true);
      }
      return (created.item as { id: string }).id;
    };

    /** Asks until it is done, at most three times, each refusal saying to retry. */
    const untilDone = async (
      request: string,
      refusal = /^REFUSED FIELD_GROUP_STORAGE_MOVING /
    ): Promise<string> => {
      const answers: string[] = [];
      for (let tries = 0; tries < 3; tries++) {
        answers.push(await ask(server!, request));
        if (answers.at(-1)!.startsWith("OK")) break;
      }
      expect(answers.at(-1), answers.join(" / ")).toMatch(/^OK/);
      for (const refused of answers.slice(0, -1)) {
        expect(refused).toMatch(refusal);
      }
      return answers.at(-1)!;
    };

    // The control for the plugin's writes below: what they answer, and store, with no migration.
    it.each(["plugin-tx-save", "plugin-tx-save-unwarmed"])(
      "control: before any migration, a plugin's write on its own transaction (%s) is stored whole",
      async command => {
        const id = await openMigratedUnder({ migrate: false });
        expect(await ask(server!, `${command} ${id} from-plugin`)).toBe("OK");
        expect(await readHeading(server!, id)).toBe("from-plugin");
      },
      300_000
    );

    // A read follows a move by itself, so a server that reads first has found the new names by the
    // time it writes. Each of these is the first thing a server does after the migration, with only
    // the names it started with.
    describe("whose first request after the migration", () => {
      it("is a save, saves it on the retry it is told to make", async () => {
        const id = await openMigratedUnder();
        await untilDone(`save ${id} saved-first`);
        expect(await readHeading(server!, id)).toBe("saved-first");
        expect(await legacyObjects(site!.adapter, dialect)).toEqual([]);
      }, 300_000);

      it("is a duplicate, makes it whole on the retry it is told to make", async () => {
        const id = await openMigratedUnder();
        const copy = (await untilDone(`duplicate ${id}`)).slice("OK ".length);
        expect(await readHeading(server!, copy)).toBe("Kept");
        expect(await readHeading(server!, id)).toBe("Kept");
        expect(await legacyObjects(site!.adapter, dialect)).toEqual([]);
      }, 300_000);

      it("is a Single's save, saves it on the retry it is told to make", async () => {
        await openMigratedUnder();
        await untilDone("save-single single-first");
        expect(headingOf(await ask(server!, "read-single"))).toBe(
          "single-first"
        );
        expect(await legacyObjects(site!.adapter, dialect)).toEqual([]);
      }, 300_000);

      it.each(["plugin-save", "plugin-tx-save", "plugin-tx-save-unwarmed"])(
        "is a plugin's write through its own context (%s), saves it on the retry it is told to make",
        async command => {
          const id = await openMigratedUnder();
          await untilDone(`${command} ${id} from-plugin`);
          expect(await readHeading(server!, id)).toBe("from-plugin");
          expect(await legacyObjects(site!.adapter, dialect)).toEqual([]);
        },
        300_000
      );

      it("is a bulk save, saves it on the retry it is told to make", async () => {
        const id = await openMigratedUnder();
        // An item of a bulk answer carries a code and a message only, so the refusal is named by
        // its message.
        await untilDone(
          `bulk-save ${id} in-bulk`,
          /^ERROR SERVICE_UNAVAILABLE The field-group storage migration .*Retry the save/
        );
        expect(await readHeading(server!, id)).toBe("in-bulk");
        expect(await legacyObjects(site!.adapter, dialect)).toEqual([]);
      }, 300_000);

      /** A draft made beside the server, which it has not read, held by a release when asked. */
      const draftBeside = async (release: boolean): Promise<string> => {
        const suite = site!.current!;
        const made = await (
          suite.getService("collectionsHandler") as CollectionsHandler
        ).createEntry(
          {
            collectionName: LIVE_DRAFTS,
            overrideAccess: true,
            locale: "en",
          },
          { title: "D", card: { heading: "Kept", tagline: "Kept" } }
        );
        const id = (made.data as { id: string }).id;
        if (release) {
          const author = await seedLiveAuthor(suite);
          const repository = new ReleasesRepository(suite.adapter);
          const created = await repository.createRelease({ title: "Go live" });
          await repository.addMember(
            {
              releaseId: created.id,
              scopeKind: "collection",
              scopeSlug: LIVE_DRAFTS,
              entryId: id,
              locale: null,
              action: "publish",
              createdBy: author,
            },
            ANY_EDITABLE_STATE
          );
          await scheduleAsItStands(
            repository,
            created.id,
            new Date("2020-01-01T00:00:00Z"),
            "UTC"
          );
        }
        return id;
      };

      it("is publishing every language, does it on the retry it is told to make", async () => {
        let id = "";
        await openMigratedUnder({
          before: async () => {
            id = await draftBeside(false);
          },
        });
        await untilDone(`publish-all ${id}`);
        expect(headingOf(await ask(server!, `read-published ${id}`))).toBe(
          "Kept"
        );
        expect(await legacyObjects(site!.adapter, dialect)).toEqual([]);
      }, 300_000);

      it("is applying a release that is due, publishes what it holds in that pass", async () => {
        let id = "";
        await openMigratedUnder({
          before: async () => {
            id = await draftBeside(true);
          },
        });
        expect(await ask(server!, "apply-releases")).toMatch(
          /"applied":1,"failed":0/
        );
        // What the publish kept and announced holds the group too.
        for (const [table, column] of [
          ["nextly_versions", "snapshot"],
          ["nextly_events", "payload"],
        ] as const) {
          const rows = await site!.adapter.executeQuery<
            Record<string, unknown>
          >(`SELECT ${column} AS document FROM ${table}`);
          const published = rows
            .map(row =>
              typeof row.document === "string"
                ? row.document
                : JSON.stringify(row.document)
            )
            .filter(
              text => text.includes(id) && /"status":\s*"published"/.test(text)
            );
          expect(published.length, table).toBeGreaterThan(0);
          for (const text of published) {
            expect(text, table).toMatch(/"heading":\s*"Kept"/);
          }
        }
        expect(headingOf(await ask(server!, `read-published ${id}`))).toBe(
          "Kept"
        );
        expect(await legacyObjects(site!.adapter, dialect)).toEqual([]);
      }, 300_000);

      it("is a list of every entry, finds the entry with its group and translation", async () => {
        const kept = [{ heading: "Kept", tagline: "Kept" }];
        const listed = async () => {
          const answer = await ask(server!, "list");
          expect(answer).toMatch(/^OK /);
          return JSON.parse(answer.slice("OK ".length)) as unknown;
        };
        await openMigratedUnder({
          before: async () => {
            expect(await listed()).toMatchObject(kept);
          },
        });
        expect(await listed()).toMatchObject(kept);
        expect(await listed()).toHaveLength(1);
      }, 300_000);

      it.each([
        ["a list", "list heading Kept", /^OK .*"heading":"Kept"/],
        ["a count", "count heading Kept", /^OK 1$/],
        ["a grouping", "group heading Kept", /^OK 1$/],
        ["a timeseries", "timeseries heading Kept", /^OK 1$/],
      ])(
        "is %s filtered as before it, answers at the first try",
        async (_what, request, expected) => {
          // The server kept the registry row it filtered by before the migration, so its query
          // addresses the table by the name it had.
          await openMigratedUnder({
            before: async () => {
              expect(await ask(server!, request)).toMatch(expected);
            },
          });
          expect(await ask(server!, request)).toMatch(expected);
          expect(await ask(server!, request)).toMatch(expected);
        },
        300_000
      );

      it("is a Single's read of every language, returns each one's values", async () => {
        await openMigratedUnder();
        const answer = await ask(server!, "read-single-all");
        expect(answer).toMatch(/^OK /);
        const read = JSON.parse(answer.slice(3)) as {
          card?: unknown;
          all?: { card?: Record<string, { tagline?: unknown } | null> };
        };
        expect(read.card).toMatchObject({ heading: "Kept", tagline: "Kept" });
        expect(read.all?.card?.en, answer).toMatchObject({ tagline: "Kept" });
      }, 300_000);

      it("is a Single's read, returns its group and its translation", async () => {
        await openMigratedUnder();
        expect(headingOf(await ask(server!, "read-single"))).toBe("Kept");
      }, 300_000);
    });
  }
);
