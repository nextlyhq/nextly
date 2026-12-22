/**
 * The field rules of a field group's instance where `field-group-access-matrix` stops: a list of
 * several instances, the restore of a version, and a value set only in another language. Three
 * matrices, each generated from axes of its own, on one app booted per storage setting.
 *
 * One invariant per row, as in that matrix: a writer a rule refuses never changes or removes a
 * value the rule denies, nor sets one on a new instance where the create rule refuses it; a writer
 * it allows has their change land. Each writer's change also moves the title, which must go live
 * with it: proof that the change went through, whatever the field rules did with the instances.
 *
 * - Lists: two stored instances, each holding a value under the row's rule. A writer adds one at
 *   either end, drops the first or the last, swaps them, or edits the first, sending the rows with
 *   their ids or without any. Order alone changes no value.
 * - Restores: a version older than what is live, which differs from it by a value, by an instance
 *   put in place of another, or by an instance added or removed since, restored by the writer and
 *   then published.
 * - Another language: an instance whose value is set only in German, removed or replaced in
 *   English. Removing the instance removes its German value too.
 *
 * SQLite judges every row; another dialect a pairwise subset of each matrix (every pair of axis
 * values a row holds is in a judged row). Set NEXTLY_FULL_ACCESS_MATRIX=1 to judge every row on
 * every dialect.
 *
 * Some rows meet bugs apart from the field rules, each named in its matrix's `KNOWN` by what
 * happens instead. A row's half that meets one asserts that behaviour as it is, and fails loudly
 * once the bug is fixed. The access invariant is asserted in every refused half all the same, never
 * marked as failing. How many halves the classifier gives each bug is printed and pinned.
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
  defineSingle,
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

import {
  type AxisValues,
  combinations,
  pairsOf,
  pairwise,
} from "./helpers/access-matrix";
import { takeAwayWaiting } from "./helpers/access-matrix";
import { documentRequests, type Doc } from "./helpers/document-requests";

const ENTITIES = ["entry", "Single"] as const;
const RULES = ["create", "update", "both", "neither"] as const;
const LANGUAGES = ["shared", "translated"] as const;
/** How a change reaches what is live: saved live at once, or held and then published. */
const PATHS = [
  "direct save",
  "held, writer publishes",
  "held, maker publishes",
] as const;

type Entity = (typeof ENTITIES)[number];
type Rule = (typeof RULES)[number];
type Language = (typeof LANGUAGES)[number];
type Path = (typeof PATHS)[number];
type Writer = "refused" | "allowed";

/** The person the field rules refuse, and the one they allow. */
const REFUSED = "matrix-more-refused";
const ALLOWED = "matrix-more-allowed";
/** Who makes each row's documents, reads them back and publishes for others: no rule names them. */
const MAKER = "matrix-more-maker";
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
const ruleField = (rule: Rule, language: Language) => `${rule}_${language}`;
const ruleFields = () =>
  RULES.flatMap(rule => [
    text({
      name: ruleField(rule, "shared"),
      localized: false,
      access: accessOf(rule),
    }),
    text({ name: ruleField(rule, "translated"), access: accessOf(rule) }),
  ]);

/** Whether the row's update rule refuses the refused person: a stored value stays. */
const keepsStored = (rule: Rule) => rule === "update" || rule === "both";
/** Whether the row's create rule refuses the refused person: a new instance takes no value. */
const refusesNew = (rule: Rule) => rule === "create" || rule === "both";

/** A value as a row stores it in a language: the same in each where the field is shared. */
const valueIn = (language: Language, base: string, locale: string) =>
  language === "shared" ? base : `${base} ${locale}`;

/** An instance as it reads back: its words and the row's value. */
interface Seen {
  words: unknown;
  value: unknown;
}

/**
 * The bugs some rows meet today, apart from the field rules, by what happens instead. A refused
 * writer's half that meets one asserts that behaviour as it is, and fails loudly once the bug is
 * fixed. The access invariant is never part of it: every refused half asserts it all the same.
 */
const KNOWN = {
  movedRowsRefused:
    "known: the writer's publish pairs held rows with stored ones by position, and refuses rows that only moved",
  emptyRemovalRefused:
    "known: the writer's publish refuses removing an instance whose protected fields hold nothing",
  idlessRowsTakeStoredValues:
    "known: another person's publish gives held rows sent without ids the stored rows' values, by position",
} as const;
type Known = keyof typeof KNOWN;

/**
 * A known bug a half meets, and what it does instead: refuses the publish, naming these
 * instances, or puts these rows live.
 */
interface Met {
  known: Known;
  refusedAt?: readonly string[];
  lands?: Seen[];
}

/** How many halves the classifier gives each known bug, per storage setting: pinned. */
type Pinned = Record<"keptByPart" | "keptWhole", Record<Known, number>>;

/** Where a refusal names the instance of a holder's field: the first, or the one. */
const instanceAt = (holder: "one kind" | "several kinds" | "list") =>
  holder === "list"
    ? "cards[0]"
    : holder === "several kinds"
      ? "lead[0]"
      : "lone";
const cards = (...at: number[]) => at.map(i => `cards[${String(i)}]`);

// ---------------------------------------------------------------------------------------------
// Lists
// ---------------------------------------------------------------------------------------------

const LIST_OPS = [
  "add at end",
  "add at front",
  "drop first",
  "drop last",
  "swap",
  "edit first",
] as const;
const LIST_IDS = ["with ids", "without ids"] as const;

interface ListRow {
  entity: Entity;
  rule: Rule;
  op: (typeof LIST_OPS)[number];
  ids: (typeof LIST_IDS)[number];
  path: Path;
  language: Language;
}
const LIST_AXES: AxisValues<ListRow> = {
  entity: ENTITIES,
  rule: RULES,
  op: LIST_OPS,
  ids: LIST_IDS,
  path: PATHS,
  language: LANGUAGES,
};
const LIST_AXIS_NAMES = Object.keys(LIST_AXES) as (keyof ListRow)[];

const LIST_CLASSIFIED: Pinned = {
  keptByPart: {
    movedRowsRefused: 24,
    emptyRemovalRefused: 48,
    idlessRowsTakeStoredValues: 12,
  },
  keptWhole: {
    movedRowsRefused: 24,
    emptyRemovalRefused: 32,
    idlessRowsTakeStoredValues: 24,
  },
};

/** The known bug the writer's half of a list row meets, if any. */
function listKnown(
  row: ListRow,
  writer: Writer,
  keptByPart: boolean
): Met | undefined {
  if (writer === "allowed") return undefined;
  const byWriter = row.path === "held, writer publishes";
  const kept = keepsStored(row.rule);
  // An entry kept by part pairs its held rows sent without ids with none of the stored ones.
  const unpaired = keptByPart && row.entity === "entry";
  if (byWriter && row.ids === "with ids") {
    if (row.op === "add at front") {
      return {
        known: "movedRowsRefused",
        refusedAt: kept ? cards(0, 1, 2) : cards(0, 2),
      };
    }
    if (row.op === "swap" && kept) {
      return { known: "movedRowsRefused", refusedAt: cards(0, 1) };
    }
  }
  // A stored row the update rule does not keep, removed by the change.
  if (byWriter && !kept) {
    if (row.ids === "without ids" && unpaired) {
      return { known: "emptyRemovalRefused", refusedAt: cards(0, 1) };
    }
    if (row.op === "drop first" || row.op === "drop last") {
      return { known: "emptyRemovalRefused", refusedAt: cards(1) };
    }
  }
  // The held rows lost the values the create rule refuses; the publish puts the stored rows'
  // values back on them, the first stored row's on the first held row and so on.
  if (
    row.path === "held, maker publishes" &&
    row.ids === "without ids" &&
    row.rule === "create" &&
    !unpaired
  ) {
    const stored = ["A", "B"].map(base => valueIn(row.language, base, "en"));
    return {
      known: "idlessRowsTakeStoredValues",
      lands: listSent(row, "").map((seen, at) => ({
        words: seen.words,
        value: stored[at] ?? null,
      })),
    };
  }
  return undefined;
}

/** The rows the writer sends for the row's change, as words and values, in English. */
function listSent(row: ListRow, value: string): Seen[] {
  const a = { words: "a", value: valueIn(row.language, "A", "en") };
  const b = { words: "b", value: valueIn(row.language, "B", "en") };
  const added = { words: "new", value };
  return {
    "add at end": [a, b, added],
    "add at front": [added, a, b],
    "drop first": [b],
    "drop last": [a],
    swap: [b, a],
    "edit first": [{ words: "a", value }, b],
  }[row.op];
}

/**
 * The rows a list holds once the writer's change lands, in English, as the rules decide it. Rows
 * are paired with the stored ones by id alone: a row sent without one is a new instance, so the
 * stored rows it was copied from are removed. A stored row whose removal the update rule refuses
 * is put back (in place, among rows sent with ids; ahead of them, among rows sent without), and a
 * new row takes no value the create rule refuses. Order alone changes nothing.
 */
function listLanded(row: ListRow, writer: Writer, value: string): Seen[] {
  const sent = listSent(row, value);
  const refused = writer === "refused";
  const kept = refused && keepsStored(row.rule);
  const blank = (seen: Seen) =>
    refused && refusesNew(row.rule) ? { ...seen, value: null } : seen;
  const [a, b] = listSent({ ...row, op: "swap" }, value).reverse();
  if (row.ids === "without ids") {
    return [...(kept ? [a, b] : []), ...sent.map(blank)];
  }
  switch (row.op) {
    case "add at end":
      return [a, b, blank(sent[2])];
    case "add at front":
      return [blank(sent[0]), a, b];
    case "drop first":
    case "drop last":
      return kept ? [a, b] : sent;
    case "swap":
      return sent;
    case "edit first":
      return kept ? [a, b] : sent;
  }
}

// ---------------------------------------------------------------------------------------------
// Restores
// ---------------------------------------------------------------------------------------------

const HOLDERS = ["one kind", "several kinds", "list"] as const;
const SINCE = [
  "value changed",
  "instance replaced",
  "instance added",
  "instance removed",
] as const;
const PUBLISHERS = ["writer publishes", "maker publishes"] as const;

type Holder = (typeof HOLDERS)[number];

interface RestoreRow {
  entity: Entity;
  holder: Holder;
  rule: Rule;
  since: (typeof SINCE)[number];
  language: Language;
  publisher: (typeof PUBLISHERS)[number];
}
const RESTORE_AXES: AxisValues<RestoreRow> = {
  entity: ENTITIES,
  holder: HOLDERS,
  rule: RULES,
  since: SINCE,
  language: LANGUAGES,
  publisher: PUBLISHERS,
};
const RESTORE_AXIS_NAMES = Object.keys(RESTORE_AXES) as (keyof RestoreRow)[];

/** Left out: a field of one field group updates its one instance in place, under any id. */
const restoreExists = (row: RestoreRow) =>
  !(row.holder === "one kind" && row.since === "instance replaced");

const RESTORE_CLASSIFIED: Pinned = {
  keptByPart: {
    movedRowsRefused: 0,
    emptyRemovalRefused: 40,
    idlessRowsTakeStoredValues: 0,
  },
  keptWhole: {
    movedRowsRefused: 0,
    emptyRemovalRefused: 40,
    idlessRowsTakeStoredValues: 0,
  },
};

/**
 * The known bug the writer's half of a restore row meets, if any: their publish of a restore that
 * removes the live instance, which the update rule does not keep.
 */
function restoreKnown(
  row: RestoreRow,
  writer: Writer,
  keptByPart: boolean
): Met | undefined {
  if (writer === "allowed" || row.publisher !== "writer publishes") {
    return undefined;
  }
  if (keepsStored(row.rule)) return undefined;
  if (row.since === "instance added") {
    return {
      known: "emptyRemovalRefused",
      refusedAt: [instanceAt(row.holder)],
    };
  }
  if (row.since === "instance replaced") {
    // Kept by part, the field of several kinds is named without its index.
    const at =
      row.holder === "several kinds" && keptByPart
        ? "lead"
        : instanceAt(row.holder);
    return { known: "emptyRemovalRefused", refusedAt: [at] };
  }
  return undefined;
}

/** The instance each version holds: the older one restored, and the one live since. */
function versionsOf(row: RestoreRow): { older?: string; live?: string } {
  switch (row.since) {
    case "value changed":
    case "instance replaced":
      return { older: "old", live: "live" };
    case "instance added":
      return { live: "live" };
    case "instance removed":
      return { older: "old" };
  }
}

/**
 * What English holds once the writer's restore of the older version is published: the older
 * version, less what the rules deny the refused person. A value the update rule keeps stays as
 * live, on its instance; an older instance brought back as new comes without a value the create
 * rule refuses. A field holding one instance keeps the live one where it is kept.
 */
function restoreLanded(row: RestoreRow, writer: Writer): Seen[] {
  const { older, live } = versionsOf(row);
  const was = (base: string | undefined) =>
    base === undefined ? null : valueIn(row.language, base, "en");
  if (writer === "allowed" || row.rule === "neither") {
    return older === undefined ? [] : [{ words: "first", value: was(older) }];
  }
  const kept = keepsStored(row.rule);
  const back = {
    words: "first",
    value: refusesNew(row.rule) ? null : was(older),
  };
  switch (row.since) {
    case "value changed":
      return [{ words: "first", value: was(kept ? live : older) }];
    case "instance replaced": {
      const stays = { words: "second", value: was(live) };
      if (row.holder !== "list") return [kept ? stays : back];
      // The live instance is put back ahead of the older one, which comes back as new.
      return kept ? [stays, back] : [back];
    }
    case "instance added":
      return kept ? [{ words: "first", value: was(live) }] : [];
    case "instance removed":
      return [back];
  }
}

// ---------------------------------------------------------------------------------------------
// A value set only in another language
// ---------------------------------------------------------------------------------------------

const ONLY_ARRIVALS = ["removal", "replacement"] as const;

interface OnlyRow {
  entity: Entity;
  holder: Holder;
  rule: Rule;
  arrival: (typeof ONLY_ARRIVALS)[number];
  path: Path;
}
const ONLY_AXES: AxisValues<OnlyRow> = {
  entity: ENTITIES,
  holder: HOLDERS,
  rule: RULES,
  arrival: ONLY_ARRIVALS,
  path: PATHS,
};
const ONLY_AXIS_NAMES = Object.keys(ONLY_AXES) as (keyof OnlyRow)[];

const ONLY_CLASSIFIED: Pinned = {
  keptByPart: {
    movedRowsRefused: 0,
    emptyRemovalRefused: 16,
    idlessRowsTakeStoredValues: 0,
  },
  keptWhole: {
    movedRowsRefused: 0,
    emptyRemovalRefused: 16,
    idlessRowsTakeStoredValues: 0,
  },
};

/**
 * The known bug the writer's half meets, if any: their publish of a change that removes the
 * instance, which the update rule does not keep (in English its protected fields hold nothing).
 * A new instance in place of a field's one instance is no removal of it, but a list's is.
 */
function onlyKnown(row: OnlyRow, writer: Writer): Met | undefined {
  if (writer === "allowed" || row.path !== "held, writer publishes") {
    return undefined;
  }
  if (keepsStored(row.rule)) return undefined;
  if (row.arrival === "removal" || row.holder === "list") {
    return {
      known: "emptyRemovalRefused",
      refusedAt: [instanceAt(row.holder)],
    };
  }
  return undefined;
}

/**
 * Whether the writer's change takes the stored instance away: a removal, or a new instance in its
 * place. A field of one field group updates its one instance in place, under any id.
 */
const takesStoredAway = (row: OnlyRow) =>
  row.arrival === "removal" || row.holder !== "one kind";

// ---------------------------------------------------------------------------------------------

/** Each matrix's halves, the counts its classifier gives, and whether it judged every row. */
function halvesOf<Row>(
  every: readonly Row[],
  axes: readonly (keyof Row)[],
  full: boolean,
  classify: (row: Row, writer: Writer) => Met | undefined
) {
  const rows = full ? [...every] : pairwise(every, axes);
  const numbered = rows.map((row, n) => ({ ...row, n }));
  const halves = (["refused", "allowed"] as const).flatMap(writer =>
    numbered.map(row => ({ row, writer, met: classify(row, writer) }))
  );
  const classified = (Object.keys(KNOWN) as Known[]).map(
    known =>
      [known, halves.filter(half => half.met?.known === known).length] as const
  );
  const coverage = () => {
    const judged = new Set(rows.flatMap(row => pairsOf(row, axes)));
    return every
      .flatMap(row => pairsOf(row, axes))
      .filter(pair => !judged.has(pair));
  };
  return { rows, halves, classified, coverage };
}

describeEachDialect(
  "a field group's field rules over lists, restores and languages",
  dialect => {
    describe.each(STORAGE_MODES)("$name", ({ perLanguageStorage }) => {
      let t: TestNextly;
      let refused: Awaited<ReturnType<typeof documentRequests>>;
      let allowed: Awaited<ReturnType<typeof documentRequests>>;
      let trusted: Awaited<ReturnType<typeof documentRequests>>;
      const full =
        dialect === "sqlite" || process.env.NEXTLY_FULL_ACCESS_MATRIX === "1";
      const keptByPart = perLanguageStorage;
      const pinnedFor = (pinned: Pinned) =>
        keptByPart ? pinned.keptByPart : pinned.keptWhole;

      const shape = {
        localized: true,
        status: true,
        versions: { drafts: true },
        fields: [
          text({ name: "title" }),
          fieldGroup({ name: "lead", components: ["gem", "stone"] }),
          fieldGroup({ name: "lone", component: "gem" }),
          fieldGroup({ name: "cards", component: "gem", repeatable: true }),
        ],
      };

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
                ...ruleFields(),
              ],
            }),
            defineFieldGroup({
              slug: "stone",
              fields: [text({ name: "words" })],
            }),
          ],
          collections: [defineCollection({ slug: "more_pages", ...shape })],
          // One Single for each person's half of a row, set afresh at its start.
          singles: [
            defineSingle({ slug: "more_home", ...shape }),
            defineSingle({ slug: "more_away", ...shape }),
          ],
          localization: { locales: ["en", "de"], defaultLocale: "en" },
        });
        for (const person of [REFUSED, ALLOWED, MAKER]) {
          await superAdminUser(t, person);
        }
      }, 120_000);

      // Keys of each row's own: a key's hourly budget is spent by a few rows' requests.
      beforeEach(async () => {
        refused = await documentRequests(t, REFUSED);
        allowed = await documentRequests(t, ALLOWED);
        trusted = await documentRequests(t, MAKER);
      });

      afterAll(async () => {
        await t?.destroy();
      });

      const fieldOf = (holder: Holder) =>
        holder === "several kinds"
          ? "lead"
          : holder === "one kind"
            ? "lone"
            : "cards";
      /** An instance of the holder's field as written: a field of several names its kind. */
      const gem = (holder: Holder, instance: Doc): Doc =>
        holder === "several kinds"
          ? { _componentType: "gem", kind: "plain", ...instance }
          : { kind: "plain", ...instance };
      /** The field's value holding `instances`: a list, or its one instance, or none. */
      const holding = (holder: Holder, instances: Doc[]): unknown =>
        holder === "list" ? instances : (instances[0] ?? null);
      const rowsIn = (value: unknown): Doc[] =>
        Array.isArray(value)
          ? (value as Doc[])
          : value === null || value === undefined
            ? []
            : [value as Doc];
      const stripped = ({ id: _id, ...rest }: Doc): Doc => rest;

      /**
       * A document of the row's own, made by the maker with `fields` and published: a new entry,
       * or the person's Single, set afresh.
       */
      async function made(
        entity: Entity,
        half: Writer,
        fields: Doc
      ): Promise<string> {
        if (entity === "entry") {
          const created = await trusted.ok(
            trusted.send(
              "POST",
              "collections/more_pages/entries?locale=en&fallback-locale=none",
              { ...fields, status: "published" }
            )
          );
          return `collections/more_pages/entries/${String(created.id)}`;
        }
        const slug = half === "refused" ? "more_home" : "more_away";
        await takeAwayWaiting(t, slug);
        const path = `singles/${slug}`;
        await trusted.ok(
          trusted.save(path, "en", {
            title: "reset",
            lead: null,
            lone: null,
            cards: [],
            status: "published",
          })
        );
        await trusted.ok(
          trusted.save(path, "en", { ...fields, status: "published" })
        );
        return path;
      }

      /** The maker's German text for each stored instance, by its id, under the same title. */
      async function inGerman(
        path: string,
        name: string,
        valueOf: (instance: Doc) => Doc
      ): Promise<void> {
        const read = await trusted.read(path, "en");
        const instances = rowsIn(read[name]).map(instance => valueOf(instance));
        await trusted.ok(
          trusted.save(path, "de", {
            title: "eins",
            status: "published",
            [name]: Array.isArray(read[name])
              ? instances
              : (instances[0] ?? null),
          })
        );
      }

      /** What is live in a language: the title, and each instance's words and the row's value. */
      async function liveIn(
        path: string,
        locale: string,
        name: string,
        field: string
      ): Promise<{ title: unknown; seen: Seen[]; ids: unknown[] }> {
        const read = await trusted.read(path, locale);
        return {
          title: read.title,
          ids: rowsIn(read[name]).map(instance => instance.id),
          seen: rowsIn(read[name]).map(instance => ({
            words: instance.words ?? null,
            value: instance[field] ?? null,
          })),
        };
      }

      /** The writer's change sent: live at once on a direct save, held otherwise. */
      async function sent(
        who: typeof refused,
        path: string,
        body: Doc,
        how: Path
      ) {
        const going = how === "direct save" ? { status: "published" } : {};
        return who.save(path, "en", { ...body, ...going });
      }

      /** The held change published by its writer or by the maker; none on a direct save. */
      async function published(
        who: typeof refused,
        path: string,
        how: Path | (typeof PUBLISHERS)[number]
      ) {
        if (how === "direct save") return undefined;
        // The whole document, as the editor's publish does it; publishing chosen parts is judged
        // in `field-group-access-matrix`.
        const by = how.includes("writer") ? who : trusted;
        return by.save(path, "en", { status: "published" });
      }

      const succeeded = (answer: { status: number; json: Doc } | undefined) => {
        if (answer)
          expect(answer.status, JSON.stringify(answer.json)).toBeLessThan(300);
      };

      /**
       * That the publish went through, or, where the half meets a known bug that refuses it, that
       * it was refused as that bug refuses it: every error a refused field, on the instances named.
       */
      function answered(
        answer: { status: number; json: Doc } | undefined,
        met: Met | undefined
      ): void {
        if (!met?.refusedAt) {
          succeeded(answer);
          return;
        }
        const shown = JSON.stringify(answer?.json);
        expect(answer?.status, shown).toBe(400);
        const error = answer?.json.error as Doc | undefined;
        expect(error?.code, shown).toBe("VALIDATION_ERROR");
        const errors = ((error?.data as Doc | undefined)?.errors ?? []) as {
          path: string;
          code: string;
        }[];
        expect([...new Set(errors.map(e => e.code))], shown).toEqual([
          "FORBIDDEN",
        ]);
        const instances = new Set(
          errors.map(e => e.path.slice(0, e.path.lastIndexOf(".")))
        );
        expect([...instances].sort(), shown).toEqual([...met.refusedAt].sort());
      }

      // -----------------------------------------------------------------------------------------
      describe("a list of several instances", () => {
        const every = combinations(LIST_AXES);
        const { rows, halves, classified, coverage } = halvesOf(
          every,
          LIST_AXIS_NAMES,
          full,
          (row, writer) => listKnown(row, writer, keptByPart)
        );

        it(`judges ${String(rows.length)} of ${String(every.length)} rows; the classifier gives known bugs: ${classified.map(([k, n]) => `${String(n)} ${k}`).join(", ") || "none"}`, () => {
          expect(every.length).toBe(576);
          expect(coverage()).toEqual([]);
          if (full) {
            expect(Object.fromEntries(classified)).toEqual(
              pinnedFor(LIST_CLASSIFIED)
            );
          }
        });

        const named = (row: ListRow) =>
          `${row.entity}: ${row.rule} rule, ${row.op}, ${row.ids}, ${row.path}, ${row.language} field`;

        async function listLeg(
          { n, ...row }: ListRow & { n: number },
          writer: Writer,
          met: Met | undefined
        ) {
          const field = ruleField(row.rule, row.language);
          const translated = row.language === "translated";
          const value = writer === "refused" ? "Fake" : "Allowed";
          const path = await made(row.entity, writer, {
            title: "one",
            cards: ["a", "b"].map(words =>
              gem("list", {
                words,
                [field]: valueIn(row.language, words.toUpperCase(), "en"),
              })
            ),
          });
          if (translated) {
            await inGerman(path, "cards", instance => ({
              ...instance,
              [field]: `${String(instance.words).toUpperCase()} de`,
            }));
          }
          // What is live before, and the stored instances' ids: the value each holds is kept on
          // that instance.
          const before = await liveIn(path, "en", "cards", field);
          const storedIds = before.ids;
          const who = writer === "refused" ? refused : allowed;
          const read = await who.read(path, "en", "&draft=1");
          const [a, b] = rowsIn(read.cards).map(instance =>
            row.ids === "with ids" ? instance : stripped(instance)
          );
          const added = gem("list", {
            ...(row.ids === "with ids" ? { id: randomUUID() } : {}),
            words: "new",
            [field]: value,
          });
          const cards = {
            "add at end": [a, b, added],
            "add at front": [added, a, b],
            "drop first": [b],
            "drop last": [a],
            swap: [b, a],
            "edit first": [{ ...a, [field]: value }, b],
          }[row.op];
          const title = `${writer} ${String(n)}`;
          succeeded(await sent(who, path, { title, cards }, row.path));
          answered(await published(who, path, row.path), met);
          const en = await liveIn(path, "en", "cards", field);
          if (writer === "refused") {
            // The access invariant, in every refused half, whatever else it meets: a stored value
            // the update rule keeps stays on its instance, in each language, and a value the
            // create rule refuses lands on no new instance.
            const de = translated
              ? await liveIn(path, "de", "cards", field)
              : undefined;
            for (const [locale, live] of [
              ["en", en],
              ["de", de],
            ] as const) {
              if (!live) continue;
              const shown = `${locale}: ${JSON.stringify(live)}`;
              if (keepsStored(row.rule)) {
                for (const [i, words] of ["a", "b"].entries()) {
                  expect(
                    live.seen.filter((_, at) => live.ids[at] === storedIds[i]),
                    shown
                  ).toEqual([
                    {
                      words,
                      value:
                        locale === "de"
                          ? `${words.toUpperCase()} de`
                          : valueIn(row.language, words.toUpperCase(), "en"),
                    },
                  ]);
                }
              }
              if (refusesNew(row.rule)) {
                expect(
                  live.seen.filter(
                    (s, at) =>
                      !storedIds.includes(live.ids[at]) && s.value === value
                  ),
                  shown
                ).toEqual([]);
              }
            }
          }
          if (met?.refusedAt) {
            // Refused, nothing of the change went live.
            expect(en).toEqual(before);
            return;
          }
          expect(en.title).toBe(title);
          expect(en.seen, JSON.stringify(en)).toEqual(
            met?.lands ?? listLanded(row, writer, value)
          );
        }

        for (const { row, writer, met } of halves) {
          const name = `${named(row)}, ${writer} writer`;
          it(
            met === undefined ? name : `${name}; ${KNOWN[met.known]}`,
            () => listLeg(row, writer, met),
            60_000
          );
        }
      });

      // -----------------------------------------------------------------------------------------
      describe("the restore of a version", () => {
        const every = combinations(RESTORE_AXES).filter(restoreExists);
        const { rows, halves, classified, coverage } = halvesOf(
          every,
          RESTORE_AXIS_NAMES,
          full,
          (row, writer) => restoreKnown(row, writer, keptByPart)
        );

        it(`judges ${String(rows.length)} of ${String(every.length)} rows; the classifier gives known bugs: ${classified.map(([k, n]) => `${String(n)} ${k}`).join(", ") || "none"}`, () => {
          expect(every.length).toBe(352);
          expect(coverage()).toEqual([]);
          if (full) {
            expect(Object.fromEntries(classified)).toEqual(
              pinnedFor(RESTORE_CLASSIFIED)
            );
          }
        });

        const named = (row: RestoreRow) =>
          `${row.entity}, ${row.holder}: ${row.rule} rule, ${row.since}, ${row.language} field, ${row.publisher}`;

        async function restoreLeg(
          { n, ...row }: RestoreRow & { n: number },
          writer: Writer,
          met: Met | undefined
        ) {
          const field = ruleField(row.rule, row.language);
          const name = fieldOf(row.holder);
          const translated = row.language === "translated";
          const { older, live } = versionsOf(row);
          const first = `v1 ${writer} ${String(n)}`;
          const second = `v2 ${writer} ${String(n)}`;
          // The older version, as the maker saves it.
          const path = await made(row.entity, writer, {
            title: first,
            [name]: holding(
              row.holder,
              older === undefined
                ? []
                : [
                    gem(row.holder, {
                      words: "first",
                      [field]: valueIn(row.language, older, "en"),
                    }),
                  ]
            ),
          });
          if (translated && older !== undefined) {
            await inGerman(path, name, instance => ({
              ...instance,
              [field]: `${older} de`,
            }));
          }
          // What is live since: the same instance with another value, another instance, or none.
          const stored = rowsIn(
            (await trusted.read(path, "en", "&draft=1"))[name]
          )[0];
          const since =
            live === undefined
              ? []
              : [
                  gem(row.holder, {
                    // Another instance comes under an id of its own: one sent without an id is
                    // the stored instance, updated.
                    id:
                      row.since === "value changed" ? stored?.id : randomUUID(),
                    words:
                      row.since === "instance replaced" ? "second" : "first",
                    [field]: valueIn(row.language, live, "en"),
                  }),
                ];
          await trusted.ok(
            trusted.save(path, "en", {
              title: second,
              [name]: holding(row.holder, since),
              status: "published",
            })
          );
          if (translated && live !== undefined) {
            await inGerman(path, name, instance => ({
              ...instance,
              [field]: `${live} de`,
            }));
          }
          const before = {
            en: await liveIn(path, "en", name, field),
            de: translated ? await liveIn(path, "de", name, field) : undefined,
          };

          const who = writer === "refused" ? refused : allowed;
          const restored = await who.restore(
            path,
            "en",
            snapshot => snapshot.title === first
          );
          expect(restored.status, JSON.stringify(restored.json)).toBeLessThan(
            300
          );
          answered(await published(who, path, row.publisher), met);
          const en = await liveIn(path, "en", name, field);

          if (writer === "refused") {
            // The access invariant: a live value the update rule keeps stays on its instance, in
            // each language, and an older value the create rule refuses comes back on no instance.
            // The live instance is told by its id: a restore may give it back its older words.
            const liveId = before.en.ids[0];
            const on = (
              seen: { seen: Seen[]; ids: unknown[] } | undefined,
              id: unknown
            ) => seen?.seen.filter((_, at) => seen.ids[at] === id) ?? [];
            const shown = JSON.stringify(en);
            if (keepsStored(row.rule) && live !== undefined) {
              expect(
                on(en, liveId).map(s => s.value),
                shown
              ).toEqual([valueIn(row.language, live, "en")]);
              if (translated) {
                const de = await liveIn(path, "de", name, field);
                expect(on(de, liveId), JSON.stringify(de)).toEqual(
                  on(before.de, liveId)
                );
              }
            }
            if (
              refusesNew(row.rule) &&
              older !== undefined &&
              row.since !== "value changed"
            ) {
              expect(
                en.seen.filter(
                  (s, at) =>
                    en.ids[at] !== liveId &&
                    s.value === valueIn(row.language, older, "en")
                ),
                shown
              ).toEqual([]);
            }
          }

          if (met?.refusedAt) {
            // Refused, what was live before the restore stays.
            expect(en).toEqual(before.en);
            return;
          }
          expect(en.title).toBe(first);
          expect(en.seen, JSON.stringify(en)).toEqual(
            restoreLanded(row, writer)
          );
        }

        for (const { row, writer, met } of halves) {
          const name = `${named(row)}, ${writer} writer`;
          it(
            met === undefined ? name : `${name}; ${KNOWN[met.known]}`,
            () => restoreLeg(row, writer, met),
            60_000
          );
        }
      });

      // -----------------------------------------------------------------------------------------
      describe("a value set only in another language", () => {
        const every = combinations(ONLY_AXES);
        const { rows, halves, classified, coverage } = halvesOf(
          every,
          ONLY_AXIS_NAMES,
          full,
          (row, writer) => onlyKnown(row, writer)
        );

        it(`judges ${String(rows.length)} of ${String(every.length)} rows; the classifier gives known bugs: ${classified.map(([k, n]) => `${String(n)} ${k}`).join(", ") || "none"}`, () => {
          expect(every.length).toBe(144);
          expect(coverage()).toEqual([]);
          if (full) {
            expect(Object.fromEntries(classified)).toEqual(
              pinnedFor(ONLY_CLASSIFIED)
            );
          }
        });

        const named = (row: OnlyRow) =>
          `${row.entity}, ${row.holder}: ${row.rule} rule, ${row.arrival} in English, ${row.path}`;

        async function onlyLeg(
          { n, ...row }: OnlyRow & { n: number },
          writer: Writer,
          met: Met | undefined
        ) {
          const field = ruleField(row.rule, "translated");
          const name = fieldOf(row.holder);
          const path = await made(row.entity, writer, {
            title: "one",
            [name]: holding(row.holder, [gem(row.holder, { words: "first" })]),
          });
          await inGerman(path, name, instance => ({
            ...instance,
            [field]: "only de",
          }));
          const before = {
            en: await liveIn(path, "en", name, field),
            de: await liveIn(path, "de", name, field),
          };
          const storedId = before.en.ids[0];
          const who = writer === "refused" ? refused : allowed;
          const title = `${writer} ${String(n)}`;
          const replacement = gem(row.holder, {
            id: randomUUID(),
            words: "new",
          });
          succeeded(
            await sent(
              who,
              path,
              {
                title,
                [name]:
                  row.arrival === "removal"
                    ? holding(row.holder, [])
                    : holding(row.holder, [replacement]),
              },
              row.path
            )
          );
          answered(await published(who, path, row.path), met);
          const en = await liveIn(path, "en", name, field);
          const de = await liveIn(path, "de", name, field);
          const kept = writer === "refused" && keepsStored(row.rule);
          if (kept) {
            // The access invariant: the German value the update rule keeps stays, on its instance.
            expect(
              de.seen
                .filter((_, at) => de.ids[at] === storedId)
                .map(s => s.value),
              JSON.stringify(de)
            ).toEqual(["only de"]);
          }
          if (met?.refusedAt) {
            // Refused, nothing of the change went live, in either language.
            expect({ en, de }).toEqual(before);
            return;
          }
          expect(en.title).toBe(title);
          const gone = takesStoredAway(row) && !kept;
          // English holds the stored instance where it stays, and the new one where it lands.
          const english: Seen[] = [
            ...(gone
              ? []
              : [
                  {
                    words:
                      row.holder === "one kind" && row.arrival === "replacement"
                        ? "new"
                        : "first",
                    value: null,
                  },
                ]),
            ...(row.arrival === "replacement" &&
            row.holder !== "one kind" &&
            (row.holder === "list" || !kept)
              ? [{ words: "new", value: null }]
              : []),
          ];
          expect(en.seen).toEqual(english);
          // German keeps its value wherever the stored instance stays.
          if (!gone) {
            expect(de.seen.filter(s => s.value === "only de")).toHaveLength(1);
          } else {
            expect(de.seen.filter(s => s.value === "only de")).toEqual([]);
          }
        }

        for (const { row, writer, met } of halves) {
          const name = `${named(row)}, ${writer} writer`;
          it(
            met === undefined ? name : `${name}; ${KNOWN[met.known]}`,
            () => onlyLeg(row, writer, met),
            60_000
          );
        }
      });
    });
  }
);
