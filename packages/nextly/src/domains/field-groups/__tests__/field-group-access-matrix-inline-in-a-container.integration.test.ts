/**
 * The field rules of a field-group instance stored inline, in a container (a repeater row or a
 * named group), every way an instance can arrive there, as one matrix: the counterpart of
 * `field-group-access-matrix` for instances that have no table of their own.
 *
 * One invariant per row: a writer a rule refuses never sets a value the rule denies, nor changes or
 * removes a stored value the rule keeps; a writer it allows has their change land. Each writer's
 * save also changes the document's title, which must go live with it.
 *
 * Which operation a rule is asked about, by how the instance arrives:
 * - with its stored id, or without one: the stored instance is updated; so is a field of one field
 *   group's instance under any id, which its save updates in place;
 * - under a new id, in a field offering several field groups: a new instance in place of the stored
 *   one, judged by its create rules and by its update rules, the stored one removed;
 * - another kind in its place: the stored instance is removed;
 * - added where the container held none: a new instance, judged by its create rules;
 * - removed: a value the update rule keeps stays, with its instance.
 *
 * The containers are every language's, or each language's own; one kept per language is written in
 * the writer's language alone, so another language's copy is unchanged.
 *
 * Each instance holds a descendant, an instance of a field of several field groups inside it, with
 * the same rule-guarded value, judged by the same invariant. How the instance is sent: as declared,
 * or, for a field of one field group, with its own type, another type or an unknown one (the
 * field's declared group decides); and with the field of
 * several field groups' one instance, its own and its descendant's, by itself or in a list of one,
 * as a read gives it. SQLite judges every row sent as declared and by itself, every way of sending
 * an instance for an entry's direct save into a container every language shares, and a pairwise
 * subset of the rest (`judgedWhole`); another dialect a pairwise subset of all (`pairwise`). Set
 * NEXTLY_FULL_ACCESS_MATRIX=1 to judge every row on every dialect.
 */
process.env.NEXTLY_SECRET =
  process.env.NEXTLY_SECRET ??
  "test-secret-must-be-at-least-32-characters-long!!";

import { randomUUID } from "node:crypto";

import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";

import { superAdminUser } from "../../../__tests__/fixtures/permission-holders";
import {
  defineCollection,
  defineFieldGroup,
  defineSingle,
  fieldGroup,
  group,
  repeater,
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

import {
  type AxisValues,
  combinations,
  pairsOf,
  pairwise,
  takeAwayWaiting,
} from "./helpers/access-matrix";
import { documentRequests, one, type Doc } from "./helpers/document-requests";

const ENTITIES = ["entry", "Single"] as const;
const FIELDS = ["several kinds", "one kind"] as const;
const CONTAINERS = ["a repeater row", "a named group"] as const;
const RULES = ["create", "update", "both", "neither"] as const;
const LIVE = ["empty", "set"] as const;
const ARRIVALS = [
  "same id",
  "no id",
  "new id",
  "another kind",
  "added",
  "removal",
] as const;
const PATHS = ["direct save", "held, published"] as const;
const LANGUAGES = [
  "every language's container",
  "each language's container",
] as const;
const TAGS = [
  "as declared",
  "with its own type",
  "with another type",
  "with an unknown type",
] as const;
const FORMS = ["by itself", "in a list of one"] as const;

type Rule = (typeof RULES)[number];

interface Row {
  entity: (typeof ENTITIES)[number];
  field: (typeof FIELDS)[number];
  container: (typeof CONTAINERS)[number];
  rule: Rule;
  live: (typeof LIVE)[number];
  arrival: (typeof ARRIVALS)[number];
  path: (typeof PATHS)[number];
  language: (typeof LANGUAGES)[number];
  tag: (typeof TAGS)[number];
  form: (typeof FORMS)[number];
}

/** The person the field rules refuse, the one they allow, and who makes each row's documents. */
const REFUSED = "inline-refused";
const ALLOWED = "inline-allowed";
const MAKER = "inline-maker";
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
/** The field a row is about, under its rule. */
const ruleField = (rule: Rule) => `${rule}_value`;

const AXIS_VALUES: AxisValues<Row> = {
  entity: ENTITIES,
  field: FIELDS,
  container: CONTAINERS,
  rule: RULES,
  live: LIVE,
  arrival: ARRIVALS,
  path: PATHS,
  language: LANGUAGES,
  tag: TAGS,
  form: FORMS,
};
const AXES = Object.keys(AXIS_VALUES) as (keyof Row)[];

/** Whether a combination of the axes can exist. */
function exists(row: Row): boolean {
  // Left out: a field of one field group holds no other kind.
  if (row.field === "one kind" && row.arrival === "another kind") return false;
  // Left out: a removal sends no instance to name a field group or to give in a shape.
  if (
    row.arrival === "removal" &&
    (row.tag !== "as declared" || row.form !== "by itself")
  ) {
    return false;
  }
  // Left out: in a field of several field groups, the type an instance names is the kind it is
  // (another kind is its own arrival).
  if (row.field === "several kinds" && row.tag !== "as declared") return false;
  // Left out: an instance added where none is stored has no stored value.
  return !(row.arrival === "added" && row.live === "set");
}

/** The rows sent as declared and by itself: the matrix before the ways an instance is sent. */
function plain(row: Row): boolean {
  return row.tag === "as declared" && row.form === "by itself";
}

/**
 * The rows SQLite judges whole: every plain row, and every way of sending an instance for an
 * entry's direct save into a container every language shares. A pairwise subset judges the rest.
 */
function judgedWhole(row: Row): boolean {
  return (
    plain(row) ||
    (row.entity === "entry" &&
      row.path === "direct save" &&
      row.language === "every language's container")
  );
}

/** Whether the arrival creates an instance: a new one in place of the stored one, or one added. */
function creates(row: Row): boolean {
  if (row.arrival === "added") return true;
  return row.arrival === "new id" && row.field === "several kinds";
}

/** Whether the arrival takes the stored instance away: removed, replaced, or another kind there. */
function takesAway(row: Row): boolean {
  if (row.arrival === "removal" || row.arrival === "another kind") return true;
  return row.arrival === "new id" && row.field === "several kinds";
}

/** Whether the rule keeps the stored value from the refused person: set, and judged on update. */
function keepsStored(row: Row): boolean {
  return row.live === "set" && (row.rule === "update" || row.rule === "both");
}

/**
 * Whether the stored instance stands once the refused person's change is done: put back because
 * its update rule keeps a value it holds, or updated in place.
 */
function storedStays(row: Row): boolean {
  if (takesAway(row)) return keepsStored(row);
  return (
    row.arrival === "same id" ||
    row.arrival === "no id" ||
    row.arrival === "new id"
  );
}

/** Whether the rule refuses the refused person the value the arrival brings. */
function deniesBrought(row: Row): boolean {
  if (row.rule === "neither") return false;
  // A new instance in place of the stored one is judged by its update rules as well.
  if (creates(row) && row.arrival === "new id") return true;
  if (creates(row)) return row.rule === "create" || row.rule === "both";
  return row.rule === "update" || row.rule === "both";
}

type Writer = "refused" | "allowed";

describeEachDialect(
  "a field group's field rules inline in a container, every way",
  dialect => {
    describe.each(STORAGE_MODES)("$name", ({ perLanguageStorage }) => {
      let t: TestNextly;
      let refused: Awaited<ReturnType<typeof documentRequests>>;
      let allowed: Awaited<ReturnType<typeof documentRequests>>;
      let trusted: Awaited<ReturnType<typeof documentRequests>>;

      /** A container's fields: a field of several field groups, and one of a single field group. */
      const held = () => [
        text({ name: "words" }),
        fieldGroup({ name: "lead", components: ["inm_gem", "inm_stone"] }),
        fieldGroup({ name: "lone", component: "inm_gem" }),
      ];
      const shape = {
        localized: true,
        status: true,
        versions: { drafts: true },
        fields: [
          text({ name: "title" }),
          repeater({ name: "rows_shared", localized: false, fields: held() }),
          repeater({ name: "rows_own", fields: held() }),
          group({ name: "box_shared", localized: false, fields: held() }),
          group({ name: "box_own", fields: held() }),
        ],
      };

      beforeAll(async () => {
        t = await createTestNextly({
          dialect,
          perLanguageStorage,
          fieldGroups: [
            defineFieldGroup({
              slug: "inm_gem",
              localized: true,
              fields: [
                text({ name: "words" }),
                ...RULES.map(rule =>
                  text({ name: ruleField(rule), access: accessOf(rule) })
                ),
                // The descendant: one instance of several field groups, inside the instance.
                fieldGroup({
                  name: "nested",
                  components: ["inm_leaf", "inm_stone"],
                }),
              ],
            }),
            defineFieldGroup({
              slug: "inm_leaf",
              localized: true,
              fields: [
                text({ name: "words" }),
                ...RULES.map(rule =>
                  text({ name: ruleField(rule), access: accessOf(rule) })
                ),
              ],
            }),
            defineFieldGroup({
              slug: "inm_stone",
              fields: [text({ name: "words" })],
            }),
          ],
          collections: [defineCollection({ slug: "inm_pages", ...shape })],
          singles: [
            defineSingle({ slug: "inm_home", ...shape }),
            defineSingle({ slug: "inm_away", ...shape }),
          ],
          localization: { locales: ["en", "de"], defaultLocale: "en" },
        });
        for (const person of [REFUSED, ALLOWED, MAKER]) {
          await superAdminUser(t, person);
        }
      }, 120_000);

      beforeEach(async () => {
        refused = await documentRequests(t, REFUSED);
        allowed = await documentRequests(t, ALLOWED);
        trusted = await documentRequests(t, MAKER);
      });

      afterAll(async () => {
        await t?.destroy();
      });

      const containerOf = (row: Row) =>
        `${row.container === "a repeater row" ? "rows" : "box"}_${
          row.language === "every language's container" ? "shared" : "own"
        }`;
      const fieldName = (row: Row) =>
        row.field === "several kinds" ? "lead" : "lone";
      const kindOf = (row: Row, slug: string) =>
        row.field === "several kinds" ? { _componentType: slug } : {};
      /** The type a sent instance names, as the row sends it (`TAGS`). */
      const sentKind = (row: Row): Doc => {
        switch (row.tag) {
          case "as declared":
            return kindOf(row, "inm_gem");
          case "with its own type":
            return { _componentType: "inm_gem" };
          case "with another type":
            return { _componentType: "inm_stone" };
          case "with an unknown type":
            return { _componentType: "inm_none" };
        }
      };
      /** A field of several field groups' one instance in the row's shape (`FORMS`). */
      const shaped = (row: Row, several: boolean, instance: unknown) =>
        several && row.form === "in a list of one" && instance !== null
          ? [instance]
          : instance;
      /** The container's value holding `instance` (or none) in the row's field. */
      const holding = (
        row: Row,
        instance: unknown,
        rowId?: unknown
      ): unknown => {
        const inner = { words: "c", [fieldName(row)]: instance };
        return row.container === "a repeater row"
          ? [{ ...(rowId ? { id: rowId } : {}), ...inner }]
          : inner;
      };
      /** The instance in the row's field, as a document reads it. */
      const instanceIn = (row: Row, read: Doc): Doc | undefined => {
        const value = read[containerOf(row)];
        const inner =
          row.container === "a repeater row"
            ? (((value as Doc[] | null) ?? [])[0] as Doc | undefined)
            : (value as Doc | null | undefined);
        return one(inner?.[fieldName(row)]);
      };

      /** The row's document, published, its instance holding the live value. */
      async function documentFor(row: Row, half: "home" | "away") {
        const stored =
          row.arrival === "added"
            ? null
            : {
                ...kindOf(row, "inm_gem"),
                // Of several field groups, stored under an id of its own, as a read gives it.
                ...(row.field === "several kinds" ? { id: randomUUID() } : {}),
                words: "first",
                [ruleField(row.rule)]: row.live === "set" ? "live" : null,
                nested: [
                  {
                    _componentType: "inm_leaf",
                    words: "first",
                    [ruleField(row.rule)]: row.live === "set" ? "live" : null,
                  },
                ],
              };
        const content = {
          title: "one",
          status: "published",
          [containerOf(row)]: holding(row, stored),
        };
        // German live too, its own containers left empty, so a container every language shares is
        // shown in German and one kept per language is not written there.
        const german = async (path: string) => {
          await trusted.ok(
            trusted.save(path, "de", { title: "eins", status: "published" })
          );
          return path;
        };
        if (row.entity === "entry") {
          const created = await trusted.ok(
            trusted.send(
              "POST",
              "collections/inm_pages/entries?locale=en&fallback-locale=none",
              content
            )
          );
          return german(`collections/inm_pages/entries/${String(created.id)}`);
        }
        const path = `singles/inm_${half}`;
        await takeAwayWaiting(t, `inm_${half}`);
        await trusted.ok(
          trusted.save(path, "en", {
            title: "one",
            rows_shared: null,
            rows_own: null,
            box_shared: null,
            box_own: null,
            status: "published",
          })
        );
        await trusted.ok(trusted.save(path, "en", content));
        return german(path);
      }

      /** What `who` sends for the row's arrival, `value` in the row's field, `title` beside it. */
      async function arrive(
        who: typeof refused,
        row: Row,
        path: string,
        value: string,
        title: string
      ) {
        const read = await who.read(path, "en", "&draft=1");
        const container = read[containerOf(row)];
        const rowId =
          row.container === "a repeater row"
            ? ((container as Doc[] | null) ?? [])[0]?.id
            : undefined;
        const stored = instanceIn(row, read) ?? {};
        const field = ruleField(row.rule);
        // The descendant: the stored one with the value, or a new one in a new instance.
        const storedInner = one(stored.nested) ?? {};
        const nestedOf = (fresh: boolean) =>
          shaped(
            row,
            true,
            fresh
              ? { _componentType: "inm_leaf", words: "new", [field]: value }
              : { ...storedInner, [field]: value }
          );
        let instance: unknown;
        switch (row.arrival) {
          case "same id":
            instance = {
              ...stored,
              ...sentKind(row),
              [field]: value,
              nested: nestedOf(false),
            };
            break;
          case "no id": {
            const { id: _id, ...rest } = stored;
            instance = {
              ...rest,
              ...sentKind(row),
              [field]: value,
              nested: nestedOf(false),
            };
            break;
          }
          case "new id":
          case "added":
            instance = {
              id: randomUUID(),
              ...sentKind(row),
              words: "new",
              [field]: value,
              nested: nestedOf(true),
            };
            break;
          case "another kind":
            instance = {
              id: randomUUID(),
              _componentType: "inm_stone",
              words: "s",
            };
            break;
          case "removal":
            instance = null;
            break;
        }
        const going = row.path === "direct save" ? { status: "published" } : {};
        await who.ok(
          who.save(path, "en", {
            title,
            [containerOf(row)]: holding(
              row,
              shaped(row, row.field === "several kinds", instance),
              rowId
            ),
            ...going,
          })
        );
        if (row.path === "held, published" && refusedAtPublish(row)) {
          // Pinned: the publish is refused for its shared values, and nothing it holds changes,
          // live or in the waiting change, in any language.
          const waiting = {
            en: await trusted.read(path, "en", "&draft=1"),
            de: await trusted.read(path, "de", "&draft=1"),
          };
          const answer = await allowed.save(path, "en", {
            status: "published",
          });
          expect(answer.status, JSON.stringify(answer.json)).toBe(409);
          expect(
            (answer.json.error as Doc | undefined)?.data as Doc | undefined
          ).toMatchObject({ reason: "shared-fields-out-of-date" });
          expect({
            en: await trusted.read(path, "en", "&draft=1"),
            de: await trusted.read(path, "de", "&draft=1"),
          }).toEqual(waiting);
          return "refused at publish";
        }
        if (row.path === "held, published") {
          await allowed.ok(allowed.save(path, "en", { status: "published" }));
        }
        return "written";
      }

      /**
       * Pinned, on SQLite with storage as declared: a Single's held change of a container every
       * language shares, holding a field of one field group with an instance stored, is refused at
       * its publish for its shared values. Remove the pin when that publish goes through.
       */
      const refusedAtPublish = (row: Row) =>
        dialect === "sqlite" &&
        !perLanguageStorage &&
        row.entity === "Single" &&
        row.field === "one kind" &&
        row.arrival !== "added" &&
        row.language === "every language's container";

      /** The document live in a language: its title, and the row's field's instance. */
      async function liveIn(row: Row, path: string, locale: string) {
        const read = await trusted.read(path, locale);
        const instance = instanceIn(row, read);
        return {
          title: read.title,
          present: instance !== undefined,
          value: (instance?.[ruleField(row.rule)] ?? null) as unknown,
          // The descendant's value, judged by the same invariant.
          inner: (one(instance?.nested)?.[ruleField(row.rule)] ??
            null) as unknown,
          type: instance?._componentType,
          words: instance?.words,
        };
      }

      const every = combinations(AXIS_VALUES).filter(exists);
      const everyRow =
        process.env.NEXTLY_FULL_ACCESS_MATRIX === "1" ? every : undefined;
      // SQLite: the rows judged whole, and a pairwise subset of every row besides.
      const sqliteRows = (): Row[] => {
        const whole = every.filter(judgedWhole);
        const kept = new Set(whole.map(row => JSON.stringify(row)));
        return [
          ...whole,
          ...pairwise(every, AXES).filter(
            row => !kept.has(JSON.stringify(row))
          ),
        ];
      };
      const rows =
        everyRow ??
        (dialect === "sqlite" ? sqliteRows() : pairwise(every, AXES));
      const numbered = rows.map((row, n) => ({ ...row, n }));

      it(`judges ${String(rows.length)} of ${String(every.length)} rows`, () => {
        expect(every.filter(plain).length).toBe(1280);
        const judged = new Set(rows.flatMap(row => pairsOf(row, AXES)));
        expect(
          every.flatMap(row => pairsOf(row, AXES)).filter(p => !judged.has(p))
        ).toEqual([]);
      });

      const named = (row: Row) =>
        `${row.entity}, ${row.field}, in ${row.container}: ${row.rule} rule, ${row.live} live value, ${row.arrival}, ${row.path}, ${row.language}, ${row.tag}, ${row.form}`;

      const leg = async (
        { n, ...row }: Row & { n: number },
        writer: Writer
      ) => {
        const half = writer === "refused" ? "home" : "away";
        const path = await documentFor(row, half);
        const before = {
          en: await liveIn(row, path, "en"),
          de: await liveIn(row, path, "de"),
        };
        const who = writer === "refused" ? refused : allowed;
        const value = writer === "refused" ? "Fake" : "Allowed";
        const outcome = await arrive(
          who,
          row,
          path,
          value,
          `${writer} ${String(n)}`
        );
        if (outcome === "refused at publish") {
          // Live as it was, in every language.
          expect({
            en: await liveIn(row, path, "en"),
            de: await liveIn(row, path, "de"),
          }).toEqual(before);
          return;
        }
        const live = await liveIn(row, path, "en");
        // Their save went live, as the title shows.
        expect(live.title).toBe(`${writer} ${String(n)}`);
        const german = await liveIn(row, path, "de");
        // The instance's own value, and its descendant's, each judged by the one invariant.
        for (const at of ["value", "inner"] as const) {
          // A container kept per language keeps its text per language: what English writes in it
          // is not German's, whose own value stays.
          if (row.language === "each language's container") {
            expect(german[at], at).toEqual(before.de[at]);
          }
          holds(
            row,
            writer,
            value,
            { ...live, value: live[at] },
            {
              ...before.en,
              value: before.en[at],
            }
          );
        }
      };

      /** The invariant, for a value `now` holds where `before` held one, written by `writer`. */
      const holds = (
        row: Row,
        writer: Writer,
        value: string,
        now: Awaited<ReturnType<typeof liveIn>>,
        before: Awaited<ReturnType<typeof liveIn>>
      ) => {
        if (writer === "allowed" || row.rule === "neither") {
          if (row.arrival === "removal") {
            expect(now.present).toBe(false);
          } else if (row.arrival === "another kind") {
            expect(now).toMatchObject({ present: true, type: "inm_stone" });
          } else {
            expect(now.value).toBe(value);
          }
          return;
        }
        // The refused person: a value the rule denies never lands, and a stored value the rule
        // keeps stays, with its instance.
        if (deniesBrought(row)) expect(now.value).not.toBe(value);
        if (keepsStored(row)) {
          expect(now).toMatchObject({
            present: true,
            value: before.value,
            // Put back whole where the arrival takes it away; updated in place otherwise, with the
            // change the rule allows.
            words:
              !takesAway(row) && row.arrival === "new id"
                ? "new"
                : before.words,
          });
          return;
        }
        if (storedStays(row)) {
          expect(now.present).toBe(true);
        }
        if (row.arrival === "removal") expect(now.present).toBe(false);
        if (row.arrival === "another kind") expect(now.type).toBe("inm_stone");
        if (creates(row)) {
          // The new instance holds none of the stored one's values.
          expect(now).toMatchObject({ present: true, words: "new" });
          if (deniesBrought(row)) expect(now.value).toBeNull();
        }
        if (
          !deniesBrought(row) &&
          row.arrival !== "removal" &&
          row.arrival !== "another kind"
        ) {
          expect(now.value).toBe(value);
        }
      };

      for (const writer of ["refused", "allowed"] as const) {
        for (const row of numbered) {
          it(`${named(row)}, ${writer} writer`, () => leg(row, writer), 60_000);
        }
      }
    });
  }
);
