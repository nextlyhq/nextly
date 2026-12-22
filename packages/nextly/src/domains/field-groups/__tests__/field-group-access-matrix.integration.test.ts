/**
 * The field rules of a field group's instance, every way an instance can arrive, as one matrix.
 *
 * One invariant per row: a writer a rule refuses never changes or removes a value the rule denies,
 * and a writer it allows has their change land, a new instance's defaults filled. The rows are
 * every combination of the axes below, less the combinations that cannot exist (each named where
 * it is left out). Each row works on an entry of its own; the app boots once per storage setting.
 *
 * Which operation a rule is asked about, by how the instance arrives:
 * - with its stored id, or without one: the stored instance is updated;
 * - under a new id, or as another kind and back: a new row in place of the field's one instance,
 *   judged by its update rules (and by its create rules too, as a new row);
 * - removed: a value the update rule keeps from the writer stays, with its instance.
 */
// Set before the harness boots: signing API keys reads it once.
process.env.NEXTLY_SECRET =
  process.env.NEXTLY_SECRET ??
  "test-secret-must-be-at-least-32-characters-long!!";

import { randomUUID } from "node:crypto";

import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";

import { superAdminUser } from "../../../__tests__/fixtures/permission-holders";
import {
  defineCollection,
  defineFieldGroup,
  fieldGroup,
  text,
} from "../../../config";
import {
  describeEachDialect,
  STORAGE_MODES,
} from "../../../plugins/__tests__/helpers/dialect-matrix";
import {
  createTestNextly,
  type TestNextly,
} from "../../../plugins/test-nextly";

import { documentRequests, one, type Doc } from "./helpers/document-requests";

const RULES = ["create", "update", "both", "neither"] as const;
const LIVE = ["empty", "set"] as const;
const ARRIVALS = [
  "same id",
  "no id",
  "new id",
  "kind swap",
  "removal",
] as const;
const PATHS = ["direct save", "held, published", "publish parts"] as const;
const LANGUAGES = ["shared", "translated"] as const;

type Rule = (typeof RULES)[number];
type Arrival = (typeof ARRIVALS)[number];
type Path = (typeof PATHS)[number];
type Language = (typeof LANGUAGES)[number];

interface Row {
  rule: Rule;
  live: (typeof LIVE)[number];
  arrival: Arrival;
  path: Path;
  language: Language;
}

/** The person the field rules refuse, and the one they allow. */
const REFUSED = "matrix-refused";
const ALLOWED = "matrix-allowed";
/** Who makes each row's entry and reads it back: no field rule names them. */
const MAKER = "matrix-maker";
const refuses = ({ user }: { user?: { id?: string } | null }) =>
  user?.id !== REFUSED;
const accessOf = (rule: Rule) =>
  rule === "create"
    ? { create: refuses }
    : rule === "update"
      ? { update: refuses }
      : rule === "both"
        ? { create: refuses, update: refuses }
        : {};
/** The field a row is about: its rule, shared by every language or kept per language. */
const fieldOf = (rule: Rule, language: Language) => `${rule}_${language}`;

/** Every combination of the axes that can exist, for a storage setting. */
function rowsFor(perLanguageStorage: boolean): Row[] {
  const rows: Row[] = [];
  for (const rule of RULES)
    for (const live of LIVE)
      for (const arrival of ARRIVALS)
        for (const path of PATHS)
          for (const language of LANGUAGES) {
            // Left out: publishing chosen parts moves a language's part on its own, which only a
            // change kept by part has; with drafts kept whole there is no part to choose.
            if (path === "publish parts" && !perLanguageStorage) continue;
            rows.push({ rule, live, arrival, path, language });
          }
  return rows;
}

/**
 * Whether the row's rule refuses the refused person the value the arrival brings. A create-only
 * rule refuses setting it on a new row, never changing or removing a stored one, so a kind swap
 * may take its value away with the first instance; the value it brings never lands.
 */
function denies(row: Row): boolean {
  if (row.rule === "neither") return false;
  if (row.arrival === "removal") {
    // A removal takes only a value there is; it is judged by the update rule.
    return row.live === "set" && row.rule !== "create";
  }
  if (row.arrival === "new id" || row.arrival === "kind swap") return true;
  return row.rule !== "create";
}

describeEachDialect("a field group's field rules, every way", dialect => {
  describe.each(STORAGE_MODES)("$name", ({ perLanguageStorage }) => {
    let t: TestNextly;
    let refused: Awaited<ReturnType<typeof documentRequests>>;
    let allowed: Awaited<ReturnType<typeof documentRequests>>;
    let trusted: Awaited<ReturnType<typeof documentRequests>>;

    beforeAll(async () => {
      t = await createTestNextly({
        dialect,
        perLanguageStorage,
        fieldGroups: [
          defineFieldGroup({
            slug: "gem",
            localized: true,
            fields: [
              text({ name: "words" }),
              text({ name: "kind", required: true, defaultValue: "plain" }),
              ...RULES.flatMap(rule => [
                text({
                  name: fieldOf(rule, "shared"),
                  localized: false,
                  access: accessOf(rule),
                }),
                text({
                  name: fieldOf(rule, "translated"),
                  access: accessOf(rule),
                }),
              ]),
            ],
          }),
          defineFieldGroup({
            slug: "stone",
            fields: [text({ name: "words" })],
          }),
        ],
        collections: [
          defineCollection({
            slug: "matrix_pages",
            localized: true,
            status: true,
            versions: { drafts: true },
            fields: [
              text({ name: "title" }),
              fieldGroup({ name: "lead", components: ["gem", "stone"] }),
            ],
          }),
        ],
        localization: { locales: ["en", "de"], defaultLocale: "en" },
      });
      for (const person of [REFUSED, ALLOWED, MAKER]) {
        await superAdminUser(t, person);
      }
    }, 120_000);

    // Keys of each row's own: a key's hourly budget is spent by a few rows' requests, and a
    // refused request is no answer about the field rules.
    beforeEach(async () => {
      refused = await documentRequests(t, REFUSED);
      allowed = await documentRequests(t, ALLOWED);
      trusted = await documentRequests(t, MAKER);
    });

    afterAll(async () => {
      await t?.destroy();
    });

    /** A fresh published entry, its gem holding `value` for the field in each language. */
    async function entryWith(row: Row): Promise<string> {
      const field = fieldOf(row.rule, row.language);
      const valueIn = (locale: string) =>
        row.live === "set"
          ? row.language === "shared"
            ? "live"
            : `live ${locale}`
          : null;
      const created = await trusted.ok(
        trusted.send(
          "POST",
          "collections/matrix_pages/entries?locale=en&fallback-locale=none",
          {
            title: "one",
            status: "published",
            lead: {
              _componentType: "gem",
              words: "first",
              kind: "plain",
              [field]: valueIn("en"),
            },
          }
        )
      );
      const path = `collections/matrix_pages/entries/${String(created.id)}`;
      if (row.language === "translated") {
        const { lead } = await trusted.read(path, "en");
        await trusted.ok(
          trusted.save(path, "de", {
            status: "published",
            lead: {
              id: one(lead)?.id,
              _componentType: "gem",
              words: "erst",
              kind: "plain",
              [field]: valueIn("de"),
            },
          })
        );
      }
      return path;
    }

    /** What `who` sends for the row's arrival, `value` in the field; the saves it takes. */
    async function arrive(
      who: typeof refused,
      row: Row,
      path: string,
      value: string
    ): Promise<void> {
      const field = fieldOf(row.rule, row.language);
      const going = row.path === "direct save" ? { status: "published" } : {};
      const send = (lead: unknown) =>
        who.ok(who.save(path, "en", { lead, ...going }));
      const { lead } = await who.read(path, "en", "&draft=1");
      const stored = one(lead) ?? {};
      if (row.arrival === "same id") {
        await send({ ...stored, [field]: value });
      } else if (row.arrival === "no id") {
        const { id: _id, ...rest } = stored;
        await send({ ...rest, [field]: value });
      } else if (row.arrival === "new id") {
        // A new instance names no default: the save fills its kind.
        await send({
          id: randomUUID(),
          _componentType: "gem",
          words: "new",
          [field]: value,
        });
      } else if (row.arrival === "kind swap") {
        await send({ id: randomUUID(), _componentType: "stone", words: "s" });
        await send({
          id: randomUUID(),
          _componentType: "gem",
          words: "back",
          [field]: value,
        });
      } else {
        await send(null);
      }
    }

    /** The change put live by the allowed person, where the row holds it waiting. */
    async function putLive(row: Row, path: string): Promise<void> {
      if (row.path === "held, published") {
        await allowed.ok(allowed.save(path, "en", { status: "published" }));
      } else if (row.path === "publish parts") {
        await allowed.ok(
          allowed.publish(path, { locales: ["en"], shared: true })
        );
      }
    }

    /** The field's live value in a language, and the instance's kind and kind default. */
    async function liveIn(row: Row, path: string, locale: string) {
      const { lead } = await trusted.read(path, locale);
      const instance = one(lead);
      return {
        value: (instance?.[fieldOf(row.rule, row.language)] ?? null) as unknown,
        type: instance?._componentType,
        kind: instance?.kind,
      };
    }

    const rows = rowsFor(perLanguageStorage);
    // Named with the count, so a run says how many rows it judged: 240 with drafts kept by part,
    // 160 with drafts kept whole (no publish of chosen parts), 400 in all of the 480 combinations.
    it(`judges ${String(rows.length)} rows`, () => {
      expect(rows.length).toBe(perLanguageStorage ? 240 : 160);
    });

    it.each(rows)(
      "$rule rule, $live live value, $arrival, $path, $language field",
      async row => {
        // The refused person first, on an entry of the row's own.
        const path = await entryWith(row);
        // German is written only for a field kept per language; a shared one has no German entry.
        const translated = row.language === "translated";
        const before = {
          en: await liveIn(row, path, "en"),
          de: translated ? await liveIn(row, path, "de") : undefined,
        };
        await arrive(refused, row, path, "Fake");
        await putLive(row, path);
        if (denies(row)) {
          const now = await liveIn(row, path, "en");
          // The value it brings never lands; where the update rule refuses too, the value stays,
          // in each language, with its instance.
          expect(now.value).not.toBe("Fake");
          if (row.rule !== "create") {
            expect(now).toMatchObject({ value: before.en.value, type: "gem" });
          }
          if (translated) {
            const de = (await liveIn(row, path, "de")).value;
            expect(de).not.toBe("Fake");
            if (row.rule !== "create") expect(de).toEqual(before.de?.value);
          }
        }

        // The allowed person, on another entry of the row's own: their change lands.
        const theirs = await entryWith(row);
        await arrive(allowed, row, theirs, "Allowed");
        await putLive(row, theirs);
        const after = await liveIn(row, theirs, "en");
        if (row.arrival === "removal") {
          expect(after.type).toBeUndefined();
        } else {
          expect(after).toMatchObject({
            value: "Allowed",
            type: "gem",
            kind: "plain",
          });
        }
      },
      60_000
    );
  });
});
