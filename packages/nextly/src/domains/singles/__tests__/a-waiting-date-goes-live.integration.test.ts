/**
 * Publishing a Single's waiting change that holds a date: by its status alone, in every language
 * at once, and by the parts a person chose. The date is live as it was saved, and one nobody changed is stored as before.
 *
 * A draft keeps a date as text. The plausible broken publish hands that text to the column: the
 * driver refuses it, or stores it as something else than a save would. The change has to hold a
 * field every language shares, since the draft of a translated text alone carries no date.
 */

process.env.NEXTLY_SECRET =
  process.env.NEXTLY_SECRET ??
  "test-secret-must-be-at-least-32-characters-long!!";

import { afterEach, describe, expect, it } from "vitest";

import { superAdminUser } from "../../../__tests__/fixtures/permission-holders";
import {
  checkbox,
  date,
  defineSingle,
  group,
  repeater,
  text,
} from "../../../config";
import { STORAGE_MODES } from "../../../plugins/__tests__/helpers/dialect-matrix";
import {
  createTestNextly,
  getConfiguredTestDialects,
  type TestNextly,
} from "../../../plugins/test-nextly";
import { createDynamicHandlers } from "../../../routeHandler";

type Row = Record<string, unknown>;

let current: TestNextly | undefined;

afterEach(async () => {
  await current?.destroy();
  current = undefined;
});

const LIVE = "2031-05-06T07:08:09.000Z";
const LIVE_DE = "2031-06-07T08:09:10.000Z";
const CHANGED = "2032-01-02T03:04:05.000Z";
/** As a person sends it without a time, which is midnight UTC. */
const WITHOUT_TIME = "2033-02-03";

const CASES = getConfiguredTestDialects().flatMap(dialect =>
  STORAGE_MODES.map(storage => ({ dialect, storage }))
);

describe.each(CASES)(
  "a waiting change with a date ($dialect, $storage.name)",
  ({ dialect, storage }) => {
    async function boot() {
      current = await createTestNextly({
        dialect,
        perLanguageStorage: storage.perLanguageStorage,
        localization: { locales: ["en", "de"], defaultLocale: "en" },
        singles: [
          defineSingle({
            slug: "notice",
            status: true,
            versions: { drafts: true },
            localized: true,
            access: { read: true },
            fields: [
              text({ name: "title" }),
              checkbox({ name: "pinned" }),
              date({ name: "day" }),
              date({ name: "localDay", localized: true }),
              group({ name: "box", fields: [date({ name: "within" })] }),
              repeater({ name: "parts", fields: [date({ name: "within" })] }),
            ],
          }),
        ],
      });
      const t = current;
      await superAdminUser(t, "boss");
      const { key } = await t.getService("apiKeyService").createApiKey("boss", {
        name: "boss",
        tokenType: "full-access",
        expiresIn: "unlimited",
      });
      const handlers = createDynamicHandlers();
      const ask = async (
        method: "GET" | "POST" | "PATCH",
        path: string,
        body?: Row
      ): Promise<{ status: number; answer: Row }> => {
        const response = await handlers[method](
          new Request(`http://localhost/api/${path}`, {
            method,
            headers: {
              origin: "http://localhost",
              "content-type": "application/json",
              authorization: `Bearer ${key}`,
            },
            ...(body ? { body: JSON.stringify(body) } : {}),
          }),
          {
            params: Promise.resolve({ params: path.split("?")[0]!.split("/") }),
          }
        );
        return {
          status: response.status,
          answer: (await response.json()) as Row,
        };
      };
      const call = async (...request: Parameters<typeof ask>): Promise<Row> => {
        const { status, answer } = await ask(...request);
        expect(status, JSON.stringify(answer)).toBeLessThan(300);
        return (answer.item ?? answer.data ?? answer) as Row;
      };
      const save = (body: Row, locale = "en") =>
        call("PATCH", `singles/notice?locale=${locale}`, {
          ...body,
          _overwrite: true,
        });
      // The columns themselves, as the driver gives them: a date stored as text, or moved by a
      // time zone, reads differently here however the answer spells it.
      const stored = async () => {
        const [main] = await t.adapter.executeQuery<Row>(
          "select * from single_notice"
        );
        const languages = await t.adapter.executeQuery<Row>(
          "select * from single_notice_locales order by _locale"
        );
        const dates = (row: Row | undefined) => ({
          day: row?.day,
          localDay: row?.local_day,
          box: row?.box,
          parts: row?.parts,
        });
        return {
          main: dates(main),
          languages: languages.map(dates),
        };
      };
      await save({
        title: "One",
        day: LIVE,
        localDay: LIVE,
        box: { within: LIVE },
        parts: [{ within: LIVE }],
        status: "published",
      });
      await save(
        { title: "Eins", localDay: LIVE_DE, status: "published" },
        "de"
      );
      const read = (locale: string) =>
        call(
          "GET",
          `singles/notice?locale=${locale}&fallback-locale=none&depth=0`
        );
      return { ask, call, save, stored, read };
    }

    const PUBLISH = [
      [
        "by its status alone",
        (at: Awaited<ReturnType<typeof boot>>) =>
          at.save({ status: "published" }),
      ],
      [
        "in every language at once",
        (at: Awaited<ReturnType<typeof boot>>) =>
          at.call("POST", "singles/notice/publish-all", { _overwrite: true }),
      ],
      [
        "by choosing its language and the shared fields",
        (at: Awaited<ReturnType<typeof boot>>) =>
          at.call("POST", "singles/notice/publish", {
            locales: ["en"],
            shared: true,
            _overwrite: true,
          }),
      ],
    ] as const;

    it.each(PUBLISH)(
      "leaves a date nobody changed as it is stored, published %s",
      async (_how, publish) => {
        const at = await boot();
        const before = await at.stored();
        // The draft holds the fields every language shares, the date among them.
        await at.save({ title: "Two", pinned: true, day: LIVE });
        await publish(at);
        expect(await at.read("en")).toMatchObject({
          title: "Two",
          pinned: true,
          day: LIVE,
          localDay: LIVE,
          box: { within: LIVE },
          parts: [{ within: LIVE }],
        });
        expect(await at.stored()).toEqual(before);
      },
      120_000
    );

    it.each(PUBLISH)(
      "puts a changed date live as a save stores it, published %s",
      async (_how, publish) => {
        const saved = await boot();
        await saved.save({
          pinned: true,
          day: CHANGED,
          localDay: WITHOUT_TIME,
          status: "published",
        });
        const wanted = (await saved.stored()) as {
          main: Row;
          languages: Row[];
        };
        await current?.destroy();

        const at = await boot();
        await at.save({
          pinned: true,
          day: CHANGED,
          localDay: WITHOUT_TIME,
        });
        await publish(at);
        expect(await at.read("en")).toMatchObject({
          pinned: true,
          day: CHANGED,
          localDay: `${WITHOUT_TIME}T00:00:00.000Z`,
        });
        const now = await at.stored();
        expect(now.main.day).toEqual(wanted.main.day);
        expect(now.languages.map(row => row.localDay)).toEqual(
          wanted.languages.map(row => row.localDay)
        );
        // The other language's own date stays its own.
        expect(await at.read("de")).toMatchObject({
          title: "Eins",
          localDay: LIVE_DE,
        });
      },
      120_000
    );

    // The admin sends an emptied date as null; a client of the API may send an empty text.
    it.each([null, ""])(
      "empties a date, sent as %j",
      async empty => {
        // The dates alone: a row's id is made anew for each document.
        const dates = async ({ stored }: Awaited<ReturnType<typeof boot>>) => {
          const { main, languages } = await stored();
          return [main.day, ...languages.map(row => row.localDay)];
        };
        const saved = await boot();
        await saved.save({ day: null, localDay: null, status: "published" });
        const wanted = await dates(saved);
        // The shared date and the English one, whose row is the second by its language.
        expect([wanted[0], wanted[2]]).toEqual([null, null]);
        await current?.destroy();

        const at = await boot();
        await at.save({ pinned: true, day: empty, localDay: empty });
        await at.save({ status: "published" });
        expect(await dates(at)).toEqual(wanted);
      },
      120_000
    );
  }
);
