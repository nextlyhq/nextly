/**
 * `nextly.fields.check` beside the save it speaks for, on a few hundred made-up changes with
 * made-up rules: each is checked and then saved, and the two agree on every value that was given,
 * on everything that is cleared and on every reason to refuse the save.
 *
 * Among them: entries of a collection that keeps drafts and of one that doesn't, live and waiting;
 * two languages, declared in the configuration or kept in Settings; items stored without a value
 * they need; fields required in the site's own language alone; rules on a field and on the group
 * that holds it, one that lets it be cleared and nothing else; and the first save of a Single, in
 * either language, that may be read in one of them alone.
 *
 * What separates a correct check from a plausible broken one: it prepares what it judges as the
 * save does, whatever is stored, and doesn't answer from the change alone.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { perLanguageStorageSuite } from "../../../../__tests__/storage-layout";
import {
  account,
  makeSuperAdmin,
  minute,
} from "../../../../cli/__tests__/helpers/local-people";
import {
  defineCollection,
  defineFieldGroup,
  defineSingle,
  fieldGroup,
  group,
  repeater,
  text,
} from "../../../../config";
import { Nextly } from "../../../../direct-api/nextly";
import { NextlyError } from "../../../../errors/nextly-error";
import {
  createTestNextly,
  getConfiguredTestDialects,
  type TestNextly,
} from "../../../../plugins/test-nextly";
import type { LanguageRegistry } from "../../../i18n/language-registry";
import { LanguageSettingsService } from "../../../i18n/services/language-settings-service";
import {
  giveRole,
  role,
} from "../../../workflows/__tests__/helpers/step-harness";

perLanguageStorageSuite();

type Item = Record<string, unknown>;
type Asker = {
  user: { id?: unknown } | null;
  id?: string;
  data?: Item;
  locales?: readonly string[];
};

const MIXED = "cmu-mixed";
/** The same, whose published entries keep a change as a draft that waits. */
const HELD = "cmu-held";
const PART = "cmu-part";
const SINGLES = Array.from({ length: 24 }, (_, at) => `cmu-single-${at}`);
const CASES = 300;

/** How a field's rule answers in the case at hand. */
type Answer = "yes" | "no" | "byId" | "bySibling" | "byStored" | "clears";
/** The rules of the made-up fields, drawn anew for each case. */
const drawn = new Map<string, Answer>();
const drawnRule = (field: string, operation: string) => {
  const name = field.split(".")[1] ?? "";
  return ({ user, id, data }: Asker): boolean => {
    if (user?.id === "ada") return true;
    switch (drawn.get(`${field}.${operation}`)) {
      case "no":
        return false;
      case "byId":
        return id !== undefined && id.charCodeAt(0) % 2 === 0;
      case "bySibling":
        return data?.a === "yes";
      case "byStored":
        return data?.c === "stored c";
      case "clears":
        return data?.[name] === null;
      default:
        return true;
    }
  };
};
/** Of the person alone: a field whose read rule asks about the entry is told of to nobody. */
const drawnRead =
  (field: string) =>
  ({ user }: Asker): boolean =>
    user?.id === "ada" || drawn.get(`${field}.read`) !== "no";
/** The language a Single may be read in, where it is one alone. */
const readIn = new Map<string, "en" | "de">();
const singleRead =
  (slug: string) =>
  ({ user, locales }: Asker): boolean => {
    const only = readIn.get(slug);
    return (
      user?.id === "ada" || only === undefined || (locales ?? []).includes(only)
    );
  };

const NAMES = ["a", "b", "c", "d"] as const;
const OPERATIONS = ["read", "create", "update"] as const;
const PLACES = ["top", "box", "lines", "part"] as const;
/** The fields that hold others, each with rules of its own on writing it. */
const HOLDERS = ["box", "alone", "holder"] as const;
/**
 * Four fields whose rules are drawn: a plain one, one with a bound that is required of an entry and
 * of an item of a field group, and two with a default, the first of which rules ask about.
 */
const drawnFields = (place: (typeof PLACES)[number], isTranslated = false) =>
  NAMES.map(name => {
    const field = `${place}.${name}`;
    return text({
      name,
      ...(name === "b"
        ? { maxLength: 5, required: place === "part" || place === "top" }
        : {}),
      ...(name === "c" ? { defaultValue: "stored c" } : {}),
      ...(name === "d"
        ? {
            maxLength: 8,
            defaultValue: (data: Item) => `d${String(data.a ?? "")}`,
          }
        : {}),
      ...(isTranslated && (name === "a" || name === "b")
        ? { localized: true }
        : {}),
      access: {
        read: drawnRead(field),
        create: drawnRule(field, "create"),
        update: drawnRule(field, "update"),
      },
    } as never);
  });
const holderRules = (name: (typeof HOLDERS)[number]) => ({
  access: {
    create: drawnRule(`top.${name}`, "create"),
    update: drawnRule(`top.${name}`, "update"),
  },
});
const allFields = () => [
  text({ name: "title" }),
  ...drawnFields("top", true),
  group({
    name: "box",
    fields: drawnFields("box"),
    ...holderRules("box"),
  } as never),
  repeater({ name: "lines", fields: drawnFields("lines") }),
  fieldGroup({
    name: "alone",
    component: PART,
    ...holderRules("alone"),
  } as never),
  fieldGroup({ name: "list", component: PART, repeatable: true } as never),
  group({
    name: "holder",
    fields: [fieldGroup({ name: "held", component: PART } as never)],
    ...holderRules("holder"),
  } as never),
];

const LANGUAGES = { locales: ["en", "de"], defaultLocale: "en" };

describe.each(
  getConfiguredTestDialects().flatMap(dialect =>
    (["the configuration", "Settings"] as const).map(
      keeper => [dialect, keeper] as const
    )
  )
)(
  "a check and the save it speaks for (%s, languages in %s)",
  (dialect, keeper) => {
    let t: TestNextly;

    beforeAll(async () => {
      t = await createTestNextly({
        dialect,
        ...(keeper === "Settings" ? {} : { localization: LANGUAGES }),
        fieldGroups: [
          defineFieldGroup({ slug: PART, fields: drawnFields("part", true) }),
        ],
        collections: [MIXED, HELD].map(slug =>
          defineCollection({
            slug,
            dbName: slug.replace("-", "_"),
            ...(slug === HELD
              ? { status: true, versions: { drafts: true } }
              : {}),
            localized: true,
            fields: allFields(),
          })
        ),
        singles: SINGLES.map(slug =>
          defineSingle({
            slug,
            dbName: slug.replaceAll("-", "_"),
            localized: true,
            access: { read: singleRead(slug) },
            fields: allFields(),
          } as never)
        ),
      });
      if (keeper === "Settings") {
        const settings = new LanguageSettingsService(
          t.adapter,
          t.getService("languageRegistry") as LanguageRegistry
        );
        await settings.change({ kind: "add", code: "de", label: "German" });
      }
      await account(t, "ada", "Ada", minute(1));
      await makeSuperAdmin(t, "ada");
      await account(t, "ed", "Ed", minute(2));
      const may = [
        ...[MIXED, HELD].flatMap((slug): [string, string][] => [
          ["read", slug],
          ["create", slug],
          ["update", slug],
        ]),
        ...SINGLES.flatMap((slug): [string, string][] => [
          ["read", slug],
          ["update", slug],
        ]),
      ];
      await giveRole(t, "ed", await role(t, "cmu-editor", may));
    }, 240_000);
    afterAll(async () => {
      await t?.destroy();
    });

    const ed = () => new Nextly({ user: { id: "ed" } });
    const asJson = (value: unknown): Item =>
      JSON.parse(JSON.stringify(value ?? {})) as Item;
    const AS_STORED = {
      fallbackLocale: false,
      depth: 0,
      draft: true,
      status: "all",
      showHiddenFields: true,
      overrideAccess: true,
    } as const;
    const stored = async (
      collection: string,
      id: string,
      locale: string
    ): Promise<Item> =>
      asJson(await t.nextly.findByID({ collection, id, locale, ...AS_STORED }));
    const storedSingle = async (slug: string, locale: string): Promise<Item> =>
      asJson(
        await t.nextly.findSingle({ slug, locale, ...AS_STORED } as never)
      );

    /** Saves, and answers what the save said where it was refused. */
    async function savedBy(
      save: () => Promise<unknown>
    ): Promise<{ item: Item } | { error: unknown }> {
      try {
        const { item } = (await save()) as { item: Item };
        return { item };
      } catch (error) {
        if (!NextlyError.is(error)) throw error;
        return { error: error.publicData ?? error.code };
      }
    }

    function drawRules({ one }: Dice, hasId = true): void {
      drawn.clear();
      const rule = (...more: Answer[]) =>
        one<Answer>([
          ...Array<Answer>(12).fill("yes"),
          "no",
          ...(hasId ? (["byId"] as const) : []),
          "bySibling",
          "byStored",
          ...more,
        ]);
      for (const place of PLACES) {
        for (const name of NAMES) {
          for (const operation of OPERATIONS) {
            // Most reads are allowed: what she isn't shown she can't name.
            drawn.set(
              `${place}.${name}.${operation}`,
              operation === "read"
                ? one<Answer>([...Array<Answer>(9).fill("yes"), "no"])
                : rule()
            );
          }
        }
      }
      for (const name of HOLDERS) {
        for (const operation of ["create", "update"]) {
          drawn.set(
            `top.${name}.${operation}`,
            rule("clears", "clears", "clears")
          );
        }
      }
    }

    /** What is told of a case that the two don't agree on. */
    const report = (differs: string[], others: object) => ({
      differs,
      ...others,
      rules: Object.fromEntries(
        [...drawn].filter(([, answer]) => answer !== "yes")
      ),
    });

    it.each([
      { name: "an entry", collections: [MIXED, HELD], clears: false, seed: 5 },
      {
        name: "an entry, its groups cleared among the rest",
        collections: [MIXED],
        clears: true,
        seed: 7,
      },
    ])(
      "agrees with the save of $name",
      async ({ collections, clears, seed }) => {
        const dice = random(seed);
        const { below, one } = dice;
        const found: { differs: string[] }[] = [];
        const counts = {
          passed: 0,
          refused: 0,
          failed: 0,
          made: 0,
          removed: 0,
        };
        for (let i = 0; i < CASES; i += 1) {
          drawRules(dice);
          const locale = one(["en", "de"]);
          const isNew = below(4) === 0;
          const collection = one(collections);
          const isLive = collection === HELD && below(3) > 0;
          const id = isNew
            ? undefined
            : String(
                (
                  (
                    await t.nextly.create({
                      collection,
                      locale,
                      data: {
                        ...madeStart(dice, collection === HELD && !isLive),
                        ...(isLive ? { status: "published" } : {}),
                      },
                    })
                  ).item as { id: unknown }
                ).id
              );
          if (id !== undefined && isLive && below(2) === 0) {
            // A change of somebody who may do all of it waits already.
            await t.nextly.update({
              collection,
              id,
              locale,
              data: { title: "waits", _overwrite: true },
            });
          }
          const before =
            id === undefined ? {} : await stored(collection, id, locale);
          const asked = {
            collection,
            locale,
            ...(id === undefined ? {} : { id }),
            ...madeUp(before, dice, clears),
          };
          const checked = await ed().fields.check(asked);
          if (checked.kind !== "checked") throw new Error(checked.kind);
          const { data, problems } = checked;
          const saved = await savedBy(() => {
            // A copy: the save fills in what it is handed.
            const sent = structuredClone(data);
            return id === undefined
              ? ed().create({ collection, locale, data: sent })
              : ed().update({
                  collection,
                  id,
                  locale,
                  data: { ...sent, _overwrite: true },
                });
          });
          const after =
            "item" in saved
              ? await stored(collection, String(saved.item.id), locale)
              : undefined;
          const differs = disagreement({
            asked,
            data,
            problems,
            before,
            after,
            refusal: "error" in saved ? saved.error : undefined,
          });
          if (differs.length > 0) {
            found.push(
              report(differs, { asked, problems, saved, before, after })
            );
          }
          if (isNew) counts.made += 1;
          if (asked.removeRows.length > 0) counts.removed += 1;
          if (after === undefined) counts.failed += 1;
          else if (problems.length > 0) counts.refused += 1;
          else counts.passed += 1;
        }
        expect(found.slice(0, 2), told(found)).toEqual([]);
        // Every kind of answer is among them.
        for (const count of Object.values(counts)) {
          expect(count).toBeGreaterThan(CASES / 20);
        }
      },
      240_000
    );

    it("agrees with the first save of a Single", async () => {
      const dice = random(9);
      const { below, one } = dice;
      const found: { differs: string[] }[] = [];
      let checks = 0;
      for (const slug of SINGLES) {
        // Nobody knows the ID it is given with its first save.
        drawRules(dice, false);
        const locale = one(["en", "de"]);
        if (below(2) === 0) readIn.set(slug, one(["en", "de"]));
        const only = readIn.get(slug);
        const asked = { single: slug, locale, ...madeUp({}, dice, true) };
        const checked = await ed().fields.check(asked);
        if (only !== undefined && only !== locale) {
          // One she may not read in this language, whatever a save would do.
          if (checked.kind !== "no-such-entry") {
            found.push(report([checked.kind], { asked, only }));
          }
          continue;
        }
        if (checked.kind !== "checked") {
          found.push(report([checked.kind], { asked, only }));
          continue;
        }
        checks += 1;
        const { data, problems } = checked;
        const saved = await savedBy(() =>
          ed().updateSingle({
            slug,
            locale,
            data: { ...structuredClone(data), _overwrite: true },
          })
        );
        const after =
          "item" in saved ? await storedSingle(slug, locale) : undefined;
        const differs = disagreement({
          asked,
          data,
          problems,
          before: {},
          after,
          refusal: "error" in saved ? saved.error : undefined,
        });
        if (differs.length > 0) {
          found.push(report(differs, { asked, only, problems, saved, after }));
        }
      }
      expect(found.slice(0, 2), told(found)).toEqual([]);
      expect(checks).toBeGreaterThan(SINGLES.length / 3);
    }, 120_000);
  }
);

/** How many cases disagree, and in what. */
const told = (found: readonly { differs: string[] }[]): string =>
  `${found.length} disagree: ${found
    .map(({ differs }) => differs.join(", "))
    .slice(0, 60)
    .join("; ")}`;

type Dice = ReturnType<typeof random>;

/** Numbers that look random and are the same on every run. */
function random(seed: number) {
  let state = seed;
  const below = (end: number): number => {
    state = (Math.imul(state, 1103515245) + 12345) >>> 0;
    return Math.floor((state / 2 ** 32) * end);
  };
  const one = <T>(choices: readonly T[]): T =>
    choices[below(choices.length)] as T;
  return { below, one };
}

/** An entry to change; the items of a draft may still miss what they need. */
function madeStart({ one }: Dice, isDraft: boolean): Item {
  const all = (): Item => ({
    ...Object.fromEntries(NAMES.map(name => [name, `stored ${name}`])),
    b: "b",
    d: "d",
  });
  return {
    title: "T",
    ...all(),
    box: all(),
    lines: [0, 1, 2].map(all),
    alone: one([all(), all(), null]),
    list: [0, 1, 2].map(all),
    holder: {
      held: one([
        all(),
        all(),
        {},
        null,
        ...(isDraft ? [{ a: "own" }, { c: "own", d: "d" }] : []),
      ]),
    },
  };
}

/** A change of what `before` holds, or a new entry where that is nothing. */
function madeUp(
  before: Item,
  { below, one }: Dice,
  /** Whether whole groups are cleared as well. */
  clears: boolean
): { data: Item; removeRows: string[] } {
  const isNew = Object.keys(before).length === 0;
  const removeRows: string[] = [];
  const values = (): Item =>
    Object.fromEntries(
      NAMES.filter(() => below(2) === 0).map(name => [
        name,
        one(["yes", "yes", "new", "new", "new", null, "too long"]),
      ])
    );
  /** An item, or one as a form nobody filled in gives it. */
  const itemOrBlank = (): Item =>
    below(3) === 0 ? { a: one(["", null]), b: "" } : values();
  const orCleared = (value: () => Item) => () =>
    below(4) === 0 ? null : value();
  const rows = (held: unknown): Item[] => {
    const kept = ((held ?? []) as Item[]).flatMap((row): Item[] => {
      if (below(6) > 0) return [{ id: row.id, ...values() }];
      removeRows.push(String(row.id));
      return [];
    });
    if (below(3) === 0) kept.splice(below(kept.length + 1), 0, values());
    return kept;
  };
  const parts: Record<string, () => unknown> = {
    a: () => one(["yes", "new"]),
    b: () => one(["new", "new", "new", "new", null, "too long"]),
    c: () => "new",
    d: () => one(["new", null]),
    box: clears ? orCleared(values) : values,
    lines: () => rows(before.lines),
    alone: orCleared(itemOrBlank),
    list: () => rows(before.list),
    holder: (clears ? orCleared : (value: () => Item) => value)(() => ({
      held: orCleared(itemOrBlank)(),
    })),
  };
  const names = Object.keys(parts).filter(
    // A new entry needs one of them.
    name => below(3) === 0 || (isNew && name === "b" && below(4) > 0)
  );
  const data = Object.fromEntries(
    (names.length > 0 ? names : ["box"]).map(name => [name, parts[name]?.()])
  );
  return { data, removeRows };
}

/** Each value in `given` with no value in it, by its path. */
function leavesOf(given: unknown, path = ""): [string, unknown][] {
  if (typeof given !== "object" || given === null) return [[path, given]];
  return Object.entries(given).flatMap(([name, value]) =>
    leavesOf(
      value,
      Array.isArray(given)
        ? `${path}[${name}]`
        : path === ""
          ? name
          : `${path}.${name}`
    )
  );
}

const SITES = /(^|\.)(id|_componentType|_order|created_at|updated_at)$/;

const NOT_YOURS = "FIELD_NOT_YOURS_TO_CHANGE";

/** `path` and each place it is in. */
function* around(path: string): Generator<string> {
  yield path;
  for (let at = path.length - 1; at > 0; at -= 1) {
    if (path[at] === "." || path[at] === "[") yield path.slice(0, at);
  }
}

/** Whether anything is stored under `path`, beside what the site keeps there. */
const holdsAny = (leaves: ReadonlyMap<string, unknown>, path: string) =>
  [...leaves].some(
    ([place, value]) =>
      place.startsWith(`${path}.`) &&
      !SITES.test(place) &&
      value !== null &&
      value !== ""
  );

/** Whether a rule on a field inside `path` may keep it from being cleared. */
function isGuardedInside(path: string): boolean {
  const places = path === "box" ? ["box"] : ["part"];
  return places.some(place =>
    NAMES.some(name => {
      const field = `${place}.${name}`;
      return (
        drawn.get(`${field}.update`) !== "yes" ||
        drawn.get(`${field}.read`) !== "yes"
      );
    })
  );
}

/** Where a check and what the save then did don't agree. */
function disagreement({
  asked,
  data,
  problems,
  before,
  after,
  refusal,
}: {
  asked: { data: Item; removeRows: string[]; locale: string };
  data: Item;
  problems: readonly { path: string; code: string }[];
  before: Item;
  after: Item | undefined;
  /** What the save said, where it was refused. */
  refusal: unknown;
}): string[] {
  const codeAt = new Map(problems.map(({ path, code }) => [path, code]));
  const ofValues = problems.filter(({ code }) =>
    ["TOO_LONG", "REQUIRED"].includes(code)
  );
  if (after === undefined) {
    const { errors: all = [] } = (refusal ?? {}) as {
      errors?: { path: string; code: string; locale?: string }[];
    };
    // What a rule says of a value every language shares is asked of each other one by the save alone.
    const errors = all.filter(
      ({ code, locale }) => code !== "FORBIDDEN" || locale === asked.locale
    );
    if (all.length > 0 && errors.length === 0) return [];
    if (problems.length === 0) return ["refused by the save alone"];
    // Each thing the save names is told, or is in a field she can't see, which has no name.
    const unseen = problems.some(({ path }) => !/[a-d]$/.test(path));
    return errors.flatMap(({ path, code }) =>
      problems.some(
        each => each.code === code && (each.path === path || unseen)
      ) || problems.some(each => each.path.endsWith(path))
        ? []
        : [`not told of ${path} ${code}`]
    );
  }
  if (ofValues.length > 0) return ["a value the save took is told of"];
  const now = new Map(leavesOf(after));
  const kept = new Map(leavesOf(data));
  const was = new Map(leavesOf(before));
  const differs: string[] = [];
  const isRowKept = problems.some(
    ({ code }) => code === "ROW_NOT_YOURS_TO_REMOVE"
  );
  const ids = JSON.stringify(after);
  for (const row of asked.removeRows) {
    const isTold = problems.some(({ code, path }) => {
      const list = (before[path] ?? []) as Item[];
      return (
        code === "ROW_NOT_YOURS_TO_REMOVE" &&
        Array.isArray(list) &&
        list.some(({ id }) => id === row)
      );
    });
    if (ids.includes(row) && !isTold) differs.push(`kept row ${row}`);
  }
  // A row that is put back moves the ones after it.
  if (isRowKept) return differs;
  // An empty text is no value, however it is kept.
  const valueIn = (all: ReadonlyMap<string, unknown>, path: string) =>
    all.get(path) === "" ? null : (all.get(path) ?? null);
  for (const [path, value] of leavesOf(asked.data)) {
    if (SITES.test(path) || codeAt.get(path) === "UNKNOWN_FIELD") continue;
    // Refused itself, or with the group it is in.
    const isRefused =
      codeAt.has(path) ||
      [...around(path)].some(place => codeAt.get(place) === NOT_YOURS);
    if (value === null && holdsAny(was, path)) {
      // All that is in it is cleared.
      const isGone = !holdsAny(now, path);
      if (!isGone && !isRefused) differs.push(`kept ${path}`);
      // The check asks for what is inside as well, where the save lets it go with the rest.
      if (isGone && isRefused && !isGuardedInside(path)) {
        differs.push(`cleared ${path}`);
      }
      continue;
    }
    // Given as it is there, it changes nothing.
    if (valueIn(was, path) === valueIn(kept, path)) continue;
    const isStored = valueIn(now, path) === valueIn(kept, path);
    if (!isStored && !isRefused) differs.push(`dropped ${path}`);
    // Refused, though the save wrote it.
    if (isStored && isRefused) differs.push(`stored ${path}`);
  }
  return differs;
}
