/**
 * One judgement of some input under way: what is asked once and kept, and what each part of it
 * leaves for the next. The input is walked and completed first (`./complete-input`), then asked of
 * the field rules (`./input-rules`), and its values of the fields' own (`./input-values`).
 *
 * @module domains/schema/describe/input-judging
 */
import {
  registeredWriteLanguagesFor,
  withRuleLanguage,
} from "../../../auth/access/rule-language";
import type { ValidatableField } from "../../../shared/lib/entry-validation";
import type { callerAccessGrants } from "../../../shared/lib/field-level-registry";

import {
  described,
  insideOf,
  readableAt,
  type Asked,
  type DescribedField,
  type Inside,
  type Level,
  type Told,
} from "./describe-source";
import {
  needsOf,
  pathOf,
  type InputProblem,
  type Item,
  type Steps,
} from "./input-places";

/** A link that was given, to be looked up. */
export interface LinkGiven {
  readonly path: string;
  readonly collection: string;
  readonly id: string;
  readonly needs: string;
}

/** Something the writer named, to be found again in what the rules and the fields say. */
interface Named {
  readonly steps: Steps;
  /** Whether it is a value of its own, and not one that holds others that are named. */
  readonly whole: boolean;
  readonly needs: string | undefined;
}

/** What is saved and validated by itself: the entry, or an item of a field group with a table of its own. */
export interface Entity {
  readonly kind: "collection" | "single" | "fieldGroup";
  readonly slug: string;
  /** Where it stands in what was given. */
  readonly at: Steps;
  readonly fields: readonly unknown[];
  /** The levels of it that were given, by their paths in it. */
  readonly levels: Map<string, Level>;
  /** The field that holds an item, as it is stored; none for the entry. */
  readonly heldBy?: ValidatableField;
}

/** An entity as it was given, completed. */
export interface JudgedEntity {
  readonly entity: Entity;
  readonly judged: Item;
  /** Whether the save makes it. */
  readonly isNew: boolean;
}

/** A place in an entity, by the steps from its top. */
export interface Place {
  readonly entity: Entity;
  readonly steps: Steps;
}

/** What is taken away: all of a group or an item, or a row of the list at `at`. */
export interface TakenAway {
  readonly at: Steps;
  readonly row?: string;
}

/** What is asked of a field once, however many rows give it. */
interface KnownField {
  readonly told: DescribedField;
  readonly needs: string;
  readonly inside: Inside;
}

/** The entry that is changed, in the language it is changed in. */
export interface EntryChanged {
  /** The ID it is stored under; none for a Single that nobody has saved. */
  readonly id: string | undefined;
  /** As the writer reads it, hidden fields among it and nothing from another language. */
  readonly seen: Item;
  /** As it is stored, for the rules that ask about it. */
  readonly stored: Item;
  /** The live one, where the change waits beside it. */
  readonly live?: Item;
}

export interface Judging {
  readonly source: {
    readonly kind: "collection" | "single";
    readonly slug: string;
  };
  readonly asked: Asked;
  /** The writer's grants, looked up once for every rule that asks. */
  readonly grants: ReturnType<typeof callerAccessGrants>;
  readonly top: Level;
  readonly levels: Map<Level, Promise<readonly Told[]>>;
  readonly fields: Map<Told, Promise<KnownField>>;
  /** Absent for a new one. */
  readonly entry: EntryChanged | undefined;
  readonly locale: string | undefined;
  /** Whether the save keeps the entry a draft, whose required fields wait for publishing. */
  readonly keepsDraft: boolean;
  /** Whether the change waits beside the entry that is live. */
  readonly waits: boolean;
  /** Whether a required field with a value for each language must have one in the language saved. */
  readonly requiresTexts: boolean;
  /** Whether the type a plugin brings is told who writes and what, as the save tells it. */
  readonly typesToldOfSave: boolean;
  /** The rows whose removal was asked for, by ID, and those of them that were found. */
  readonly remove: ReadonlySet<string>;
  readonly removed: Set<string>;
  /** What the writer named, by its path. */
  readonly named: Map<string, Named>;
  readonly taken: TakenAway[];
  /** The paths of rows that can't be used, each told of where it was given. */
  readonly unusable: Set<string>;
  /** Each entity that was given, one that holds others after them. */
  readonly entities: JudgedEntity[];
  readonly problems: InputProblem[];
  readonly links: LinkGiven[];
}

/** Asks field rules, told the language that is written, as the save tells them. */
export const inWriteLanguage = <T>(
  { locale }: Judging,
  ask: () => Promise<T>
): Promise<T> => withRuleLanguage(registeredWriteLanguagesFor(locale), ask);

/** Who the rules are asked about. */
export const writerOf = ({ grants, asked: { caller } }: Judging) => ({
  grants,
  ...(caller === undefined
    ? {}
    : { user: caller.user, authenticatedScope: caller.authenticatedScope }),
});

export const stepsTo = ({ entity, steps }: Place): Steps => [
  ...entity.at,
  ...steps,
];

export const absolute = (place: Place): string => pathOf(stepsTo(place));

export const beneath = (place: Place, step: string | number): Place => ({
  entity: place.entity,
  steps: [...place.steps, step],
});

export function problem(
  judging: Judging,
  path: string,
  code: string,
  message: string,
  needs?: string
): void {
  judging.problems.push({
    path,
    code,
    message,
    ...(needs === undefined ? {} : { needs }),
  });
}

/** The fields of `level` the writer is told of. */
export function fieldsOf(
  level: Level,
  { asked, levels }: Judging
): Promise<readonly Told[]> {
  const known = levels.get(level) ?? readableAt(level, asked.readable);
  levels.set(level, known);
  return known;
}

/** What the writer is told of `each`, and what is inside it. */
export function knownField(
  each: Told,
  { asked, fields }: Judging
): Promise<KnownField> {
  const known =
    fields.get(each) ??
    described(each, asked).then(told => {
      const inside = insideOf(each);
      const itemsSay = inside.kind === "level" ? inside.itemsSay : undefined;
      return {
        told,
        needs: needsOf(
          itemsSay === undefined ? told : { ...told, accepts: [itemsSay] }
        ),
        inside,
      };
    });
  fields.set(each, known);
  return known;
}
