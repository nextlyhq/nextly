/**
 * A read names every field its reader may see, also one nobody has filled in, and leaves out only
 * one they may not read: for an entry and a Single, in the default language and in one without a
 * translation, and with a waiting draft over it, on both storage layouts.
 *
 * The admin's forms rest on it. They take a field the answer doesn't name for one the editor isn't
 * shown, so they neither send it nor hold a save for it where it is required. The plausible broken
 * read leaves an empty text out, and the form then stops asking for one in front of the editor.
 */

process.env.NEXTLY_SECRET =
  process.env.NEXTLY_SECRET ??
  "test-secret-must-be-at-least-32-characters-long!!";

import { afterEach, describe, expect, it } from "vitest";

import { superAdminUser } from "../../../__tests__/fixtures/permission-holders";
import {
  checkbox,
  chips,
  date,
  defineCollection,
  defineFieldGroup,
  defineSingle,
  fieldGroup,
  group,
  json,
  number,
  relationship,
  repeater,
  richText,
  select,
  text,
  textarea,
  upload,
  type FieldConfig,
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

/** Each kind of field, required where a draft may still leave it empty. */
const FIELDS: FieldConfig[] = [
  text({ name: "title" }),
  text({ name: "blurb", required: true }),
  text({ name: "sharedBlurb", required: true, localized: false }),
  textarea({ name: "lines", required: true }),
  text({ name: "aside" }),
  richText({ name: "story" }),
  number({ name: "price" }),
  checkbox({ name: "listed" }),
  date({ name: "day" }),
  select({ name: "pick", options: [{ label: "A", value: "a" }] }),
  chips({ name: "tags" }),
  json({ name: "raw" }),
  relationship({ name: "other", relationTo: "pages" }),
  upload({ name: "image", relationTo: "media" }),
  group({ name: "box", fields: [text({ name: "line", required: true })] }),
  repeater({ name: "parts", fields: [text({ name: "cell" })] }),
  fieldGroup({ name: "card", component: "card" }),
  fieldGroup({ name: "cards", component: "card", repeatable: true }),
  text({ name: "internalNote", access: { read: () => false } }),
];

const NAMES = FIELDS.map(field => (field as { name: string }).name);
const SHOWN = NAMES.filter(name => name !== "internalNote").sort();

const KINDS = ["entry", "Single"] as const;
const CASES = getConfiguredTestDialects().flatMap(dialect =>
  STORAGE_MODES.flatMap(storage =>
    [true, false].map(localized => ({ dialect, storage, localized }))
  )
);

describe.each(CASES)(
  "a read of empty fields ($dialect, $storage.name, translated: $localized)",
  ({ dialect, storage, localized }) => {
    async function boot() {
      const kept = {
        status: true,
        versions: { drafts: true },
        localized,
        access: { read: true },
        fields: FIELDS,
      } as const;
      current = await createTestNextly({
        dialect,
        perLanguageStorage: storage.perLanguageStorage,
        localization: { locales: ["en", "de"], defaultLocale: "en" },
        fieldGroups: [
          defineFieldGroup({ slug: "card", fields: [text({ name: "words" })] }),
        ],
        collections: [defineCollection({ slug: "pages", ...kept })],
        singles: [defineSingle({ slug: "home", ...kept })],
      });
      const t = current;
      await superAdminUser(t, "boss");
      const { key } = await t.getService("apiKeyService").createApiKey("boss", {
        name: "boss",
        tokenType: "full-access",
        expiresIn: "unlimited",
      });
      const handlers = createDynamicHandlers();
      return async (
        method: "GET" | "POST" | "PATCH",
        path: string,
        body?: Row
      ): Promise<Row> => {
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
        const answer = (await response.json()) as Row;
        expect(response.status, JSON.stringify(answer)).toBeLessThan(300);
        return (answer.item ?? answer.data ?? answer) as Row;
      };
    }

    /** Which of the declared fields an answer names. */
    const named = (answer: Row) =>
      NAMES.filter(name => answer[name] !== undefined).sort();

    it.each(KINDS)(
      "names each of them, for a draft of a %s and one waiting over its live copy",
      async kind => {
        const call = await boot();
        let at = "singles/home";
        if (kind === "entry") {
          const made = await call("POST", "collections/pages/entries", {
            title: "One",
            slug: "one",
            status: "draft",
          });
          at = `collections/pages/entries/${String(made.id)}`;
        } else {
          await call("PATCH", at, {
            title: "One",
            status: "draft",
            _overwrite: true,
          });
        }
        // As the editor reads it: the language as it is, with a waiting draft over it.
        const read = (locale: string) =>
          call(
            "GET",
            `${at}?locale=${locale}&fallback-locale=none&depth=0&draft=1&status=all`
          );
        for (const locale of localized ? ["en", "de"] : ["en"]) {
          expect(named(await read(locale)), `draft, ${locale}`).toEqual(SHOWN);
        }

        await call("PATCH", at, {
          blurb: "Filled in",
          sharedBlurb: "Filled in",
          lines: "Filled in",
          aside: "Filled in",
          box: { line: "Filled in" },
          status: "published",
          _overwrite: true,
        });
        const waiting = await call("PATCH", at, {
          title: "Two",
          aside: "",
          _overwrite: true,
        });
        expect(waiting).toMatchObject({ title: "Two" });
        for (const locale of localized ? ["en", "de"] : ["en"]) {
          // On the earlier storage layout a read in the language the draft waits in leaves out a
          // repeater without rows. A form doesn't send the empty list then, and nothing is lost.
          expect(named(await read(locale)), `waiting, ${locale}`).toEqual(
            storage.perLanguageStorage || locale !== "en"
              ? SHOWN
              : SHOWN.filter(name => name !== "parts")
          );
        }
      },
      120_000
    );
  }
);
