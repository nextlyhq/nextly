/**
 * The field rules of a field group's instance, every way an instance can arrive, as one matrix.
 *
 * One invariant per row: a writer a rule refuses never changes or removes a value the rule denies,
 * and a writer it allows has their change land, a new instance's defaults filled. Each writer's
 * save also changes the document's title, which must go live with it: proof that the save (or the
 * publish after it) went through, whatever the field rules did with the instance. The rows are
 * every combination of the axes below, less the combinations that cannot exist (each named where
 * it is left out). Each row works on documents of its own; the app boots once per storage setting.
 *
 * Which operation a rule is asked about, by how the instance arrives:
 * - with its stored id, or without one: the stored instance is updated;
 * - under a new id, or as another kind and back: a new row in place of the field's one instance,
 *   judged by its create rules and by its update rules; a field of one field group updates its
 *   instance in place whatever id it is sent with;
 * - removed: a value the update rule keeps from the writer stays, with its instance.
 *
 * SQLite judges every row. Another dialect judges a pairwise subset, built below without chance:
 * every pair of axis values any row holds appears in at least one judged row. The field rules are
 * the same on every dialect, and the pairs cover how each stores what they keep. Set
 * NEXTLY_FULL_ACCESS_MATRIX=1 to judge every row on every dialect.
 *
 * Some rows meet bugs apart from the field rules, each named in `KNOWN` by what happens instead.
 * A row's half that meets one asserts that behaviour as it is, and fails loudly once the bug is
 * fixed. The access invariant is asserted in every refused half all the same: no row lets a denied
 * value land. How many halves the classifier gives each bug is printed and pinned (`CLASSIFIED`).
 *
 * Left for a matrix of its own: zones holding several instances, the restore path, and a value set
 * only in another language.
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

import { documentRequests, one, type Doc } from "./helpers/document-requests";

const ENTITIES = ["entry", "Single"] as const;
const FIELDS = ["several kinds", "one kind"] as const;
const DEPTHS = ["on the instance", "in a nested field group"] as const;
const RULES = ["create", "update", "both", "neither"] as const;
const LIVE = ["empty", "set"] as const;
const ARRIVALS = [
  "same id",
  "no id",
  "new id",
  "kind swap",
  "kind swap without ids",
  "removal",
] as const;
const PATHS = ["direct save", "held, published", "publish parts"] as const;
const LANGUAGES = ["shared", "translated"] as const;

type Rule = (typeof RULES)[number];
type Language = (typeof LANGUAGES)[number];

interface Row {
  entity: (typeof ENTITIES)[number];
  field: (typeof FIELDS)[number];
  depth: (typeof DEPTHS)[number];
  rule: Rule;
  live: (typeof LIVE)[number];
  arrival: (typeof ARRIVALS)[number];
  path: (typeof PATHS)[number];
  language: Language;
}

/** The person the field rules refuse, and the one they allow. */
const REFUSED = "matrix-refused";
const ALLOWED = "matrix-allowed";
/** Who makes each row's documents and reads them back: no field rule names them. */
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
const ruleField = (rule: Rule, language: Language) => `${rule}_${language}`;
/** A text field under each rule, in each way a language keeps it. */
const ruleFields = () =>
  RULES.flatMap(rule => [
    text({
      name: ruleField(rule, "shared"),
      localized: false,
      access: accessOf(rule),
    }),
    text({ name: ruleField(rule, "translated"), access: accessOf(rule) }),
  ]);

/** Each axis's values, in the order rows are generated. */
const AXIS_VALUES: { [K in keyof Row]: readonly Row[K][] } = {
  entity: ENTITIES,
  field: FIELDS,
  depth: DEPTHS,
  rule: RULES,
  live: LIVE,
  arrival: ARRIVALS,
  path: PATHS,
  language: LANGUAGES,
};

/** Whether a combination of the axes can exist, for a storage setting. */
function exists(row: Row, perLanguageStorage: boolean): boolean {
  // Left out: publishing chosen parts moves a language's part on its own, which only a change
  // kept by part has.
  if (row.path === "publish parts" && !perLanguageStorage) return false;
  // Left out: a field of one field group holds no other kind to swap to.
  return !(row.field === "one kind" && row.arrival.startsWith("kind swap"));
}

/** Every combination of the axes that can exist, for a storage setting. */
function rowsFor(perLanguageStorage: boolean): Row[] {
  let rows: Partial<Row>[] = [{}];
  for (const [axis, values] of Object.entries(AXIS_VALUES)) {
    rows = rows.flatMap(row =>
      (values as readonly string[]).map(value => ({ ...row, [axis]: value }))
    );
  }
  return (rows as Row[]).filter(row => exists(row, perLanguageStorage));
}

const AXES = [
  "entity",
  "field",
  "depth",
  "rule",
  "live",
  "arrival",
  "path",
  "language",
] as const satisfies readonly (keyof Row)[];

/** Each pair of axis values `row` holds, one string apiece. */
function pairsOf(row: Row): string[] {
  const pairs: string[] = [];
  for (let i = 0; i < AXES.length; i++)
    for (let j = i + 1; j < AXES.length; j++)
      pairs.push(`${AXES[i]}=${row[AXES[i]]} ${AXES[j]}=${row[AXES[j]]}`);
  return pairs;
}

/**
 * Rows from `rows` that hold, between them, every pair of axis values any of `rows` holds: greedy,
 * each time the first row that holds the most pairs not held yet, so the same rows give the same
 * subset on every run.
 */
function pairwise(rows: readonly Row[]): Row[] {
  const held = rows.map(pairsOf);
  const open = new Set(held.flat());
  const chosen: Row[] = [];
  while (open.size > 0) {
    let best = -1;
    let most = 0;
    held.forEach((pairs, i) => {
      const fresh = pairs.filter(pair => open.has(pair)).length;
      if (fresh > most) {
        best = i;
        most = fresh;
      }
    });
    chosen.push(rows[best]);
    for (const pair of held[best]) open.delete(pair);
  }
  return chosen;
}

/**
 * Whether the arrival puts a new row in place of the field's one instance, as the save tells it:
 * under a new id, or as another kind and back. A field of one field group updates its instance in
 * place under any id. Without ids, a held change's swap back is told against the live instance,
 * which is of the same kind, so it is that instance, updated.
 */
function replaces(row: Row): boolean {
  if (row.field === "one kind") return false;
  if (row.arrival === "new id" || row.arrival === "kind swap") return true;
  return row.arrival === "kind swap without ids" && row.path === "direct save";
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
  if (replaces(row) && !swapBackUpdates(row)) return true;
  return row.rule !== "create";
}

/**
 * Whether the refused writer's kind swapped back without ids, saved at once, is an update of the
 * stored instance: the first swap's removal is refused and the instance put back (by a value its
 * update rule keeps, or by its nested field group, see `KNOWN.nestedPutBack`), so the swap back
 * matches it. A create-only value is then set on an update, which that rule allows.
 */
function swapBackUpdates(row: Row): boolean {
  if (row.arrival !== "kind swap without ids" || row.path !== "direct save") {
    return false;
  }
  return (
    row.depth === "in a nested field group" ||
    ((row.rule === "update" || row.rule === "both") && row.live === "set")
  );
}

type Writer = "refused" | "allowed";

/**
 * The bugs some rows meet today, each apart from the field rules, by what happens instead. A
 * row's half that meets one asserts that behaviour as it is (a publish refused with its code, or
 * the stored instance put back), and fails loudly once the bug is fixed, which puts the row back
 * among the others. The access invariant is never part of it: every refused half asserts that no
 * denied value lands or changes, whatever bug it meets.
 */
/**
 * How many halves the classifier (`knownFailure`) gives each known bug, over every row, per storage
 * setting: pinned, so it cannot move a half between groups unnoticed.
 */
const CLASSIFIED: Record<"keptByPart" | "keptWhole", Record<Known, number>> = {
  keptByPart: {
    newInstanceByParts: 88,
    swappedBackByParts: 128,
    nestedPutBack: 192,
    swappedBackHeld: 0,
  },
  keptWhole: {
    newInstanceByParts: 0,
    swappedBackByParts: 0,
    nestedPutBack: 128,
    swappedBackHeld: 64,
  },
};

const KNOWN = {
  newInstanceByParts:
    "known: publishing chosen parts refuses a new instance, judging it without its language's text",
  swappedBackByParts:
    "known: publishing chosen parts refuses a kind swapped back without ids, as two languages",
  nestedPutBack:
    "known: removing or replacing the instance puts it back over empty nested protected fields",
  swappedBackHeld:
    "known: a kind swapped back without ids, held, loses its default and is refused",
} as const;

/** The code a known bug's refused publish answers with; none where it refuses no publish. */
const REFUSED_WITH: Partial<Record<Known, string>> = {
  newInstanceByParts: "VALIDATION_ERROR",
  swappedBackByParts: "CONFLICT",
  swappedBackHeld: "VALIDATION_ERROR",
};
type Known = keyof typeof KNOWN;

/**
 * Whether the writer's change leaves a new instance in place of the stored one. A refused writer's
 * replacement is put back where the stored one holds a value its update rule keeps, and wherever it
 * holds a nested field group, whose fields carry every rule (see `KNOWN.nestedPutBack`).
 */
function newInstanceStays(row: Row, writer: Writer): boolean {
  if (!replaces({ ...row, path: "direct save" })) return false;
  if (row.arrival === "kind swap without ids") return false;
  if (writer === "allowed") return true;
  if (row.depth === "in a nested field group") return false;
  return !(
    (row.rule === "update" || row.rule === "both") &&
    row.live === "set"
  );
}

/** The known bug the writer's half of the row meets, if any. */
function knownFailure(
  row: Row,
  writer: Writer,
  keptByPart: boolean
): Known | undefined {
  const byParts = row.path === "publish parts";
  // Refused for every writer, as if more than one language were publishing.
  if (byParts && row.arrival === "kind swap without ids")
    return "swappedBackByParts";
  // An entry's publish by parts judges the shared part's change without its language's text.
  if (byParts && row.entity === "entry" && newInstanceStays(row, writer)) {
    return "newInstanceByParts";
  }
  // Kept whole, a kind swapped back without ids, held, is judged without its translated default.
  if (
    row.path === "held, published" &&
    row.entity === "entry" &&
    row.arrival === "kind swap without ids" &&
    !keptByPart
  ) {
    return "swappedBackHeld";
  }
  if (writer === "refused" && row.depth === "in a nested field group") {
    // The stored instance is put back over nested values it does not hold: a removal or a
    // replacement the rule allows.
    if (row.arrival === "removal" && !denies(row)) return "nestedPutBack";
    if (
      replaces(row) &&
      row.arrival !== "kind swap without ids" &&
      !denies(row)
    ) {
      return "nestedPutBack";
    }
  }
  return undefined;
}

/**
 * The words the instance holds after the refused writer's change, where the row denies it: the
 * stored instance's ("first") where it stays, or the change's where it lands without the denied
 * value. A field of one field group updates its one instance in place; a kind swapped back without
 * ids is the stored instance, updated. One put in place of the stored instance lands, unless the
 * stored one holds a value its update rule keeps, which puts it back. `undefined` where an
 * instance with a nested field group is put back over a value it does not hold, which is apart
 * from this matrix's invariant and not pinned here.
 */
function wordsKept(row: Row): string | undefined {
  if (row.arrival === "same id" || row.arrival === "no id") return "first";
  if (row.arrival === "kind swap without ids") return "back";
  if (row.field === "one kind") return "new";
  const protectsStored = row.rule !== "create" && row.live === "set";
  if (protectsStored) return "first";
  if (row.depth === "in a nested field group") return undefined;
  return wordsLanded(row);
}

/** The words the instance holds once a change sent this way lands. */
function wordsLanded(row: Row): string {
  if (row.arrival === "new id") return "new";
  if (row.arrival.startsWith("kind swap")) return "back";
  return "first";
}

describeEachDialect("a field group's field rules, every way", dialect => {
  describe.each(STORAGE_MODES)("$name", ({ perLanguageStorage }) => {
    let t: TestNextly;
    let refused: Awaited<ReturnType<typeof documentRequests>>;
    let allowed: Awaited<ReturnType<typeof documentRequests>>;
    let trusted: Awaited<ReturnType<typeof documentRequests>>;

    const shape = {
      localized: true,
      status: true,
      versions: { drafts: true },
      fields: [
        text({ name: "title" }),
        fieldGroup({ name: "lead", components: ["gem", "stone"] }),
        fieldGroup({ name: "lone", component: "gem" }),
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
              // Stored in a table of its own, under the gem's row.
              fieldGroup({ name: "badge", component: "badge" }),
            ],
          }),
          defineFieldGroup({
            slug: "badge",
            localized: true,
            fields: [text({ name: "words" }), ...ruleFields()],
          }),
          defineFieldGroup({
            slug: "stone",
            fields: [text({ name: "words" })],
          }),
        ],
        collections: [defineCollection({ slug: "matrix_pages", ...shape })],
        // One Single for each person's half of a row, set afresh at its start.
        singles: [
          defineSingle({ slug: "matrix_home", ...shape }),
          defineSingle({ slug: "matrix_away", ...shape }),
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

    const fieldName = (row: Row) =>
      row.field === "several kinds" ? "lead" : "lone";
    /** The kind an instance of the row's field names: only a field of several says it. */
    const kindOf = (row: Row, slug: string) =>
      row.field === "several kinds" ? { _componentType: slug } : {};
    /** `instance` with the row's field at `value`: on it, or in its nested field group. */
    const holding = (row: Row, instance: Doc, value: unknown): Doc => {
      const name = ruleField(row.rule, row.language);
      return row.depth === "on the instance"
        ? { ...instance, [name]: value }
        : {
            ...instance,
            badge: {
              ...(one(instance.badge) ?? { words: "nested" }),
              [name]: value,
            },
          };
    };
    /** A gem as its maker writes it, the row's field at its live value in `locale`. */
    const made = (row: Row, locale: string, id?: unknown): Doc => {
      const value =
        row.live === "set"
          ? row.language === "shared"
            ? "live"
            : `live ${locale}`
          : null;
      return holding(
        row,
        {
          ...(id ? { id } : {}),
          ...kindOf(row, "gem"),
          words: "first",
          kind: "plain",
        },
        value
      );
    };

    /** The row's document, published, its gem holding the live value in each language. */
    async function documentFor(row: Row, half: "home" | "away") {
      let path: string;
      if (row.entity === "entry") {
        const created = await trusted.ok(
          trusted.send(
            "POST",
            "collections/matrix_pages/entries?locale=en&fallback-locale=none",
            {
              title: "one",
              status: "published",
              [fieldName(row)]: made(row, "en"),
            }
          )
        );
        path = `collections/matrix_pages/entries/${String(created.id)}`;
      } else {
        path = `singles/matrix_${half}`;
        // Set afresh: every change an earlier row left waiting on it, whoever's and in whichever
        // part, is taken away first, so this row starts from what is live.
        const waiting = (
          await t.adapter.select<{
            id: string;
            versionNo: number | null;
            scopeSlug: string;
          }>("nextly_versions")
        ).filter(
          version =>
            version.versionNo == null && version.scopeSlug === `matrix_${half}`
        );
        for (const { id } of waiting) {
          await t.adapter.delete("nextly_versions", {
            and: [{ column: "id", op: "=", value: id }],
          });
        }
        await trusted.ok(
          trusted.save(path, "en", {
            title: "one",
            lead: null,
            lone: null,
            status: "published",
          })
        );
        await trusted.ok(
          trusted.save(path, "en", {
            [fieldName(row)]: made(row, "en"),
            status: "published",
          })
        );
      }
      if (row.language === "translated") {
        const read = await trusted.read(path, "en");
        await trusted.ok(
          trusted.save(path, "de", {
            title: "eins",
            status: "published",
            [fieldName(row)]: made(row, "de", one(read[fieldName(row)])?.id),
          })
        );
      }
      return path;
    }

    /** What `who` sends for the row's arrival, `value` in the field and `title` beside it. */
    async function arrive(
      who: typeof refused,
      row: Row,
      path: string,
      value: string,
      title: string
    ): Promise<void> {
      const going = row.path === "direct save" ? { status: "published" } : {};
      const send = (instance: unknown) =>
        who.ok(
          who.save(path, "en", { title, [fieldName(row)]: instance, ...going })
        );
      const read = await who.read(path, "en", "&draft=1");
      const stored = one(read[fieldName(row)]) ?? {};
      const fresh = (words: string, ids: boolean) =>
        holding(
          row,
          {
            ...(ids ? { id: randomUUID() } : {}),
            ...kindOf(row, "gem"),
            words,
          },
          value
        );
      if (row.arrival === "same id") {
        await send(holding(row, stored, value));
      } else if (row.arrival === "no id") {
        const { id: _id, ...rest } = stored;
        await send(holding(row, rest, value));
      } else if (row.arrival === "new id") {
        // A new instance names no default: the save fills its kind.
        await send(fresh("new", true));
      } else if (row.arrival.startsWith("kind swap")) {
        const ids = row.arrival === "kind swap";
        await send({
          ...(ids ? { id: randomUUID() } : {}),
          _componentType: "stone",
          words: "s",
        });
        await send(fresh("back", ids));
      } else {
        await send(null);
      }
    }

    /** The change put live by the allowed person, where the row holds it waiting. */
    /**
     * The change put live by the allowed person, where the row holds it waiting: the answer, or
     * none where the save already put it live.
     */
    async function putLive(
      row: Row,
      path: string
    ): Promise<{ status: number; json: Doc } | undefined> {
      if (row.path === "held, published") {
        return allowed.save(path, "en", { status: "published" });
      }
      if (row.path === "publish parts") {
        return allowed.publish(path, { locales: ["en"], shared: true });
      }
      return undefined;
    }

    /**
     * That the publish went through, or, where the row meets a known bug that refuses it, that it
     * was refused with that bug's code: either way asserted, never skipped.
     */
    function publishAnswered(
      answer: { status: number; json: Doc } | undefined,
      known: Known | undefined
    ): boolean {
      const code = known === undefined ? undefined : REFUSED_WITH[known];
      if (code === undefined) {
        if (answer)
          expect(answer.status, JSON.stringify(answer.json)).toBeLessThan(300);
        return true;
      }
      expect(
        answer?.status,
        JSON.stringify(answer?.json)
      ).toBeGreaterThanOrEqual(400);
      expect((answer?.json.error as Doc | undefined)?.code).toBe(code);
      return false;
    }

    /** The document live in a language: its title, and the row's field and its instance. */
    async function liveIn(row: Row, path: string, locale: string) {
      const read = await trusted.read(path, locale);
      const instance = one(read[fieldName(row)]);
      const holder =
        row.depth === "on the instance" ? instance : one(instance?.badge);
      return {
        title: read.title,
        present: instance !== undefined,
        value: (holder?.[ruleField(row.rule, row.language)] ?? null) as unknown,
        type: instance?._componentType,
        words: instance?.words,
        kind: instance?.kind,
      };
    }

    const every = rowsFor(perLanguageStorage);
    const full =
      dialect === "sqlite" || process.env.NEXTLY_FULL_ACCESS_MATRIX === "1";
    const rows = full ? every : pairwise(every);
    const numbered = rows.map((row, n) => ({ ...row, n }));
    const halves = (["refused", "allowed"] as const).flatMap(writer =>
      numbered.map(row => ({
        row,
        writer,
        known: knownFailure(row, writer, perLanguageStorage),
      }))
    );
    const classified = (Object.keys(KNOWN) as Known[]).map(
      known =>
        [known, halves.filter(half => half.known === known).length] as const
    );
    // Named with the counts, so a run says how many rows it judged and how many halves the
    // classifier gives each known bug. Pinned, it guards the classifier; each half's own symptom
    // assertions are what hold the behaviour.
    it(`judges ${String(rows.length)} of ${String(every.length)} rows; the classifier gives known bugs: ${classified.map(([known, count]) => `${String(count)} ${known}`).join(", ")}`, () => {
      expect(every.length).toBe(perLanguageStorage ? 1920 : 1280);
      // Every pair of axis values some row holds, in a row judged.
      const judged = new Set(rows.flatMap(pairsOf));
      expect(every.flatMap(pairsOf).filter(p => !judged.has(p))).toEqual([]);
      // Pinned for every row, so the classifier cannot move a half between groups unnoticed.
      if (full) {
        expect(Object.fromEntries(classified)).toEqual(
          perLanguageStorage ? CLASSIFIED.keptByPart : CLASSIFIED.keptWhole
        );
      }
    });

    const named = (row: Row) =>
      `${row.entity}, ${row.field}, ${row.depth}: ${row.rule} rule, ${row.live} live value, ${row.arrival}, ${row.path}, ${row.language} field`;

    // The refused person, on a document of the row's own.
    const refusedLeg = async (
      { n, ...row }: Row & { n: number },
      known: Known | undefined
    ) => {
      const path = await documentFor(row, "home");
      // German is written only for a field kept per language; a shared one has no German entry.
      const translated = row.language === "translated";
      const before = {
        en: await liveIn(row, path, "en"),
        de: translated ? await liveIn(row, path, "de") : undefined,
      };
      await arrive(refused, row, path, "Fake", `refused ${String(n)}`);
      const published = publishAnswered(await putLive(row, path), known);
      const now = await liveIn(row, path, "en");
      // The access invariant, asserted in every row that denies, whatever else it meets: the value
      // the refused writer brings never lands, and where the update rule refuses, the stored value
      // stays, in each language, with its instance.
      if (denies(row)) {
        expect(now.value).not.toBe("Fake");
        if (translated) {
          expect((await liveIn(row, path, "de")).value).not.toBe("Fake");
        }
      }
      if (denies(row) && row.rule !== "create") {
        expect(now).toMatchObject({ value: before.en.value, present: true });
        if (row.field === "several kinds") expect(now.type).toBe("gem");
        if (translated) {
          expect((await liveIn(row, path, "de")).value).toEqual(
            before.de?.value
          );
        }
      }
      // The rest only where the publish went through: their save went live, as the title shows.
      if (!published) {
        expect(now.title).toBe(before.en.title);
        return;
      }
      expect(now.title).toBe(`refused ${String(n)}`);
      if (known === "nestedPutBack") {
        // The stored instance is put back, as it was.
        expect(now).toMatchObject({ present: true, words: "first" });
        return;
      }
      if (denies(row)) {
        const kept = wordsKept(row);
        if (kept !== undefined && row.arrival !== "removal") {
          expect(now.words).toBe(kept);
        }
      } else if (row.arrival === "removal") {
        expect(now.present).toBe(false);
      } else {
        // Nothing refused: the change lands as sent.
        expect(now).toMatchObject({ value: "Fake", words: wordsLanded(row) });
      }
    };
    for (const { row, known } of halves.filter(h => h.writer === "refused")) {
      const name = `${named(row)}, refused writer`;
      it(
        known === undefined ? name : `${name}; ${KNOWN[known]}`,
        () => refusedLeg(row, known),
        60_000
      );
    }

    // The allowed person, on a document of the row's own: their change lands, with its defaults.
    const allowedLeg = async (
      { n, ...row }: Row & { n: number },
      known: Known | undefined
    ) => {
      const theirs = await documentFor(row, "away");
      const before = await liveIn(row, theirs, "en");
      await arrive(allowed, row, theirs, "Allowed", `allowed ${String(n)}`);
      const published = publishAnswered(await putLive(row, theirs), known);
      const after = await liveIn(row, theirs, "en");
      if (!published) {
        // Refused, nothing of the change went live.
        expect(after).toMatchObject({
          title: before.title,
          value: before.value,
          present: before.present,
        });
        return;
      }
      expect(after.title).toBe(`allowed ${String(n)}`);
      if (row.arrival === "removal") {
        expect(after.present).toBe(false);
      } else {
        expect(after).toMatchObject({
          value: "Allowed",
          words: wordsLanded(row),
          kind: "plain",
        });
        if (row.field === "several kinds") expect(after.type).toBe("gem");
      }
    };
    for (const { row, known } of halves.filter(h => h.writer === "allowed")) {
      const name = `${named(row)}, allowed writer`;
      it(
        known === undefined ? name : `${name}; ${KNOWN[known]}`,
        () => allowedLeg(row, known),
        60_000
      );
    }
  });
});
