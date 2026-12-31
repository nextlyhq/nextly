/**
 * Judges what somebody wants to write into an entry against the fields they are told of
 * (`./describe-source`): every name, every value's shape and every rule on writing a field, all of
 * it before anything is saved and all of it said at once, by its path and with what is needed
 * there, so that one more try can be the right one. It also completes what a save writes whole
 * (`./complete-input`).
 *
 * A field the writer isn't told of is answered as one that isn't there. Where completing a group
 * or a row meets one, a hidden field comes along unsaid, since a save would otherwise clear it,
 * and one a rule withholds is kept by the save itself.
 *
 * Nothing is written here: the entry is handed in, and the links are handed back.
 *
 * @module domains/schema/describe/judge-input
 * @experimental
 */
import { callerAccessGrants } from "../../../shared/lib/field-level-registry";

import { judgedEntity } from "./complete-input";
import type { Asked, Level } from "./describe-source";
import { foreseenOf, type Foreseen } from "./input-foreseen";
import type { EntryChanged, Judging, LinkGiven } from "./input-judging";
import { madeEntities } from "./input-made";
import type { InputProblem, Item } from "./input-places";
import { askTheRules } from "./input-rules";
import { askTheFields } from "./input-values";

/** What was given, completed, with the links in it and everything wrong with it. */
export interface JudgedInput {
  readonly data: Item;
  readonly links: readonly LinkGiven[];
  readonly problems: readonly InputProblem[];
  /** The entry as the save leaves it; told only where nothing is wrong. */
  readonly foreseen: Foreseen | undefined;
}

/** What there is to judge. */
export interface InputToJudge {
  readonly kind: "collection" | "single";
  readonly slug: string;
  readonly top: Level;
  readonly asked: Asked;
  readonly given: Item;
  /** The language the change is made in, where one was named. */
  readonly locale: string | undefined;
  /** The IDs of rows whose removal is asked for. */
  readonly removeRows: readonly string[];
  /** Whether the save keeps the entry a draft. */
  readonly keepsDraft: boolean;
  /** Whether the language saved is the site's own, or the site has one alone. */
  readonly inOwnLanguage: boolean;
  /** Whether the type a plugin brings is told who writes and what, as the save tells it. */
  readonly typesToldOfSave?: boolean;
  /** The entry that is changed; absent for a new one. */
  readonly entry?: EntryChanged;
}

/** Judges and completes what was given for one entry or Single. */
export async function judgeInput(input: InputToJudge): Promise<JudgedInput> {
  const { kind, slug, top, asked, given, entry } = input;
  const judging: Judging = {
    source: { kind, slug },
    asked,
    grants: callerAccessGrants(
      asked.caller?.user,
      asked.caller?.authenticatedScope
    ),
    top,
    levels: new Map(),
    fields: new Map(),
    entry,
    locale: input.locale,
    keepsDraft: input.keepsDraft,
    waits: entry?.live !== undefined,
    requiresTexts: input.inOwnLanguage,
    typesToldOfSave: input.typesToldOfSave === true,
    remove: new Set(input.removeRows),
    removed: new Set(),
    named: new Map(),
    taken: [],
    unusable: new Set(),
    entities: [],
    problems: [],
    links: [],
  };
  const { fields } = top;
  const whole = { kind, slug, at: [], fields, levels: new Map() };
  const data = await judgedEntity(whole, top, given, entry?.seen, judging);
  const made = await madeEntities(judging);
  const ruled = await askTheRules(data, made.refused, judging);
  const absent = await askTheFields(
    { data, made: made.values, ...ruled },
    judging
  );
  for (const [at, id] of input.removeRows.entries()) {
    if (judging.removed.has(id)) continue;
    judging.problems.push({
      path: `removeRows[${at}]`,
      code: "UNKNOWN_ROW",
      message: `No list that was given has a row with the ID ${id} to remove. Give the list too, with the rows it keeps.`,
    });
  }
  return {
    data,
    links: judging.links,
    problems: judging.problems,
    foreseen:
      judging.problems.length > 0
        ? undefined
        : await foreseenOf(whole, data, made, absent, judging),
  };
}
