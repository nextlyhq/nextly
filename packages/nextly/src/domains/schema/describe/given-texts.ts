/**
 * The texts of an input as the fields a save takes. A rich text is given among the fields, as it is
 * stored or as Markdown, or by its path in `richText`: the whole of it, or parts to find and what to
 * put in their place, with the blocks it may lose. What a change doesn't touch stays the node that
 * is stored.
 *
 * Only fields the person is told of are looked at (`./describe-source`). Any other name is left as
 * it was given, for the check of the whole input to refuse as it refuses a name there isn't.
 *
 * Every problem is told by its place in the input, and `placesGiven` turns the places a later check
 * tells of into those as well.
 *
 * @module domains/schema/describe/given-texts
 * @experimental
 */
import type { RichTextValue } from "@nextlyhq/blocks-engine";

import type { MarkdownBudget } from "../../../shared/lib/rich-text-from-markdown-parse";
import type { writeRichTextMarkdown } from "../../../shared/lib/rich-text-markdown";
import { sameStoredValue } from "../../../shared/lib/same-stored-value";
import { readFieldGroupType } from "../../field-groups/storage/field-group-type-key";
import type {
  ChangeProblem,
  editRichText,
  replaceRichText,
  RichTextChange,
  RichTextEdit,
} from "../../rich-text/change-rich-text";

import {
  holdsRows,
  insideOf,
  readableAt,
  type Asked,
  type Level,
  type Told,
} from "./describe-source";
import {
  isItem,
  pathOf,
  rowId,
  type InputProblem,
  type Item,
  type Steps,
} from "./input-places";

/**
 * What to do with one rich text: its whole new Markdown, or parts of it to change. A block Markdown
 * can't hold, a video or a gallery, goes only where its number is given.
 *
 * @experimental
 */
export type RichTextToChange =
  | {
      readonly markdown: string;
      readonly edits?: never;
      readonly removeBlocks?: readonly number[];
    }
  | {
      readonly markdown?: never;
      /** In their order, all or none; each `find` stands in the text exactly once. */
      readonly edits: readonly RichTextEdit[];
      readonly removeBlocks?: readonly number[];
    }
  | {
      readonly markdown?: never;
      readonly edits?: never;
      readonly removeBlocks: readonly number[];
    };

/** One rich text that was changed: its field, by its path (`seo.intro`), and what the change did. */
export interface ChangedText {
  readonly field: string;
  /** Where it was given in the input. */
  readonly place: string;
  /** What is stored there. */
  readonly before: RichTextValue | null | undefined;
  /** Whether all of it was given anew, as Markdown, rather than parts of it. */
  readonly isWhole: boolean;
  /** Whether it says anything else now. */
  readonly isChanged: boolean;
  readonly change: Pick<
    Extract<RichTextChange, { ok: true }>,
    "lost" | "removed" | "value"
  >;
}

/** What was given, and what it is given for. */
export interface GivenTexts {
  /** The fields to save, by name. */
  readonly fields: Item;
  /** Changes of texts, by the path of each. */
  readonly richText: Readonly<Record<string, RichTextToChange>>;
  /** The entry as the person reads it, in the language that is written; empty for a new one. */
  readonly entry: Item;
  /** The entry's fields, and which of them the person is told of. */
  readonly top: Level;
  readonly readable: Asked["readable"];
}

/** The fields to save, what became of each text in them, and what is wrong with what was given. */
export interface ReadTexts {
  readonly fields: Item;
  readonly texts: readonly ChangedText[];
  readonly problems: readonly InputProblem[];
  /** `problems` of the fields to save, each by the place in the input it comes from. */
  readonly placesGiven: (problems: readonly InputProblem[]) => InputProblem[];
}

/** Where the change of the text at `path` stands in the input. */
const placeOf = (path: string, part = ""): string =>
  `richText[${JSON.stringify(path)}]${part}`;

/** The places a path names; none for one that isn't written as a path is. */
function stepsOf(path: string): Steps | undefined {
  const steps = [...path.matchAll(/([^.[\]]+)|\[(\d{1,6})\]/g)].map(
    ([, name, at]) => name ?? Number(at)
  );
  return pathOf(steps) === path && typeof steps[0] === "string"
    ? steps
    : undefined;
}

/** A text a path names: what is stored there, and how to put its new value among the fields. */
interface TextAt {
  readonly stored: RichTextValue | null | undefined;
  readonly put: (value: unknown) => void;
}

type Found = { readonly text: TextAt } | { readonly refusal: Refusal };

interface Refusal {
  readonly code: string;
  readonly message: string;
  readonly needs?: string;
}

const NO_TEXT: Refusal = {
  code: "UNKNOWN_FIELD",
  message: "There is no rich text here that you can use.",
  needs:
    "the path of a rich text as a read gives the entry, such as body or rows[0].text",
};
const GIVEN_TWICE: Refusal = {
  code: "FIELD_GIVEN_TWICE",
  message:
    "This text is given among the fields too. Change it in one of the two.",
};
const CLEARED: Refusal = {
  code: "FIELD_GIVEN_TWICE",
  message:
    "This text is in something the fields clear. Change it, or clear what it is in.",
};
const NO_ROW_IDS: Refusal = {
  code: "FIELD_NOT_SET_HERE",
  message:
    "The rows of this list have no IDs to tell them apart, so it can only be changed in the admin.",
};

/** What changes a stored text, loaded only for an input that has one to change. */
interface Editor {
  readonly replaceRichText: typeof replaceRichText;
  readonly editRichText: typeof editRichText;
  readonly writeRichTextMarkdown: typeof writeRichTextMarkdown;
}

/** The rows of a stored list by their IDs. */
const byId = (rows: unknown): ReadonlyMap<string, Item> =>
  new Map(
    (Array.isArray(rows) ? rows : []).flatMap((row: unknown) => {
      const id = rowId(row);
      return id !== undefined && isItem(row) ? [[id, row] as const] : [];
    })
  );

/** Reads the texts of one input. */
class TextsReader {
  readonly problems: InputProblem[] = [];
  readonly texts: ChangedText[] = [];
  readonly #levels = new Map<Level, Promise<readonly Told[]>>();

  constructor(
    readonly readable: Asked["readable"],
    readonly editor: Editor,
    /** What the texts of one input may hold together. */
    readonly budget: MarkdownBudget
  ) {}

  #told(level: Level): Promise<readonly Told[]> {
    const known = this.#levels.get(level) ?? readableAt(level, this.readable);
    this.#levels.set(level, known);
    return known;
  }

  async #fieldAt(level: Level, name: unknown): Promise<Told | undefined> {
    return (await this.#told(level)).find(({ field }) => field.name === name);
  }

  /** The fields inside `field` for one item of it, by the kind the item, or the stored one, says. */
  #levelIn(field: Told, ...items: unknown[]): Level | undefined {
    const inside = insideOf(field);
    if (inside.kind === "nothing") return undefined;
    if (inside.kind === "level") return inside.level;
    const kind = items
      .map(item => readFieldGroupType(item))
      .find(each => each !== undefined);
    return kind === undefined ? undefined : inside.members.get(kind);
  }

  // ------------------------------------------------------------
  // Texts among the fields
  // ------------------------------------------------------------

  /** A copy of `given`, the fields of one level, with each Markdown in it read over what `held` has. */
  async fieldsOf(
    given: Item,
    held: unknown,
    level: Level,
    at: Steps
  ): Promise<Item> {
    const stored = isItem(held) ? held : {};
    const read: [string, unknown][] = [];
    for (const [name, value] of Object.entries(given)) {
      const field = await this.#fieldAt(level, name);
      const now =
        field === undefined
          ? value
          : await this.#valueOf(value, stored[name], field, [...at, name]);
      // One that was refused here is left out, so that it isn't refused twice.
      if (now !== undefined) read.push([name, now]);
    }
    // Every name as it was given, `__proto__` among them, for the check to refuse.
    return Object.fromEntries(read);
  }

  async #valueOf(
    value: unknown,
    held: unknown,
    field: Told,
    at: Steps
  ): Promise<unknown> {
    if (field.field.type === "richText") {
      // No rich text is stored as text, so text is Markdown.
      return typeof value === "string"
        ? this.#changed(
            pathOf(at),
            held as RichTextValue | null | undefined,
            { markdown: value },
            pathOf(at)
          )
        : value;
    }
    if (!Array.isArray(value)) {
      return this.#itemOf(value, theOneOf(held), field, at);
    }
    const known = byId(held);
    const rows: unknown[] = [];
    for (const [index, row] of value.entries()) {
      const stored = known.get(rowId(row) ?? "");
      rows.push(await this.#itemOf(row, stored, field, [...at, index]));
    }
    return rows;
  }

  #itemOf(
    item: unknown,
    held: unknown,
    field: Told,
    at: Steps
  ): Promise<unknown> {
    const level = this.#levelIn(field, item, held);
    return isItem(item) && level !== undefined
      ? this.fieldsOf(item, held, level, at)
      : Promise.resolve(item);
  }

  // ------------------------------------------------------------
  // Texts by their path
  // ------------------------------------------------------------

  /** Changes the text at `path` as asked, and puts it among `fields`, a copy of those given. */
  async change(
    path: string,
    asked: RichTextToChange,
    { fields, entry, top }: Pick<GivenTexts, "fields" | "entry" | "top">
  ): Promise<void> {
    const refusal = wrongShape(asked);
    const found: Found =
      refusal === undefined
        ? await this.#textAt(stepsOf(path) ?? [], fields, entry, top)
        : { refusal };
    if ("refusal" in found) {
      this.problems.push({ path: placeOf(path), ...found.refusal });
      return;
    }
    const { stored, put } = found.text;
    const value = await this.#changed(path, stored, asked, placeOf(path));
    if (value !== undefined) put(value);
  }

  /** The text `steps` lead to, through the fields given and the entry beside them. */
  async #textAt(
    steps: Steps,
    fields: Item,
    entry: Item,
    top: Level
  ): Promise<Found> {
    let into = fields;
    let held: unknown = entry;
    // What the text stands in that isn't given, put there with it alone.
    const holders: (() => void)[] = [];
    let level: Level | undefined = top;
    for (let at = 0; at < steps.length; at += 1) {
      const field: Told | undefined =
        level && (await this.#fieldAt(level, steps[at]));
      if (field === undefined) break;
      const { name } = field.field;
      const stored: unknown = isItem(held) ? held[name] : undefined;
      const isGiven = Object.hasOwn(into, name);
      if (field.field.type === "richText") {
        if (at !== steps.length - 1) break;
        if (isGiven || this.#isRefused(steps)) return { refusal: GIVEN_TWICE };
        const last = into;
        return {
          text: {
            stored: stored as RichTextValue | null | undefined,
            put: value => {
              for (const place of holders) place();
              last[name] = value;
            },
          },
        };
      }
      if (isGiven && into[name] === null) return { refusal: CLEARED };
      const next: unknown = steps[at + 1];
      const isRow = typeof next === "number";
      const isList = holdsRows(field);
      // One item that may be of several field groups is read as a list of it, so its path has a place.
      if (isList ? !isRow : isRow && next !== 0) break;
      const step =
        isRow && isList
          ? rowAt(into, name, stored, next)
          : groupAt(into, name, stored);
      if ("refusal" in step) return step;
      if (isRow) at += 1;
      level = this.#levelIn(field, step.into, step.held);
      ({ into, held } = step);
      if (step.place) holders.push(step.place);
    }
    return { refusal: NO_TEXT };
  }

  /** Whether the text at `steps` was given among the fields, and refused there. */
  #isRefused(steps: Steps): boolean {
    const path = pathOf(steps);
    return this.problems.some(problem => problem.path === path);
  }

  // ------------------------------------------------------------
  // One text
  // ------------------------------------------------------------

  /** The text `field` with a change made, or undefined where it was refused, told at `place`. */
  async #changed(
    field: string,
    stored: RichTextValue | null | undefined,
    { markdown, edits = [], removeBlocks = [] }: RichTextToChange,
    place: string
  ): Promise<RichTextValue | undefined> {
    const options = { removeBlocks, budget: this.budget };
    if (markdown !== undefined) {
      const change = await this.editor.replaceRichText(
        stored,
        markdown,
        options
      );
      const part = place === field ? "" : ".markdown";
      const text = { field, place, before: stored, isWhole: true };
      return this.#made(change, text, () => place + part);
    }
    const lines = this.#linesOf(stored, edits, removeBlocks);
    const change = await this.editor.editRichText(
      stored,
      [...edits, ...lines],
      options
    );
    const text = { field, place, before: stored, isWhole: false };
    return this.#made(change, text, ({ code, edit }) => {
      if (edit === undefined) return place;
      return edit <= edits.length
        ? `${place}.edits[${edit - 1}].${code === "find" ? "find" : "replace"}`
        : `${place}.removeBlocks`;
    });
  }

  /** An edit for each block to take out, its line with it, unless an edit takes the line itself. */
  #linesOf(
    stored: RichTextValue | null | undefined,
    edits: readonly RichTextEdit[],
    removeBlocks: readonly number[]
  ): RichTextEdit[] {
    if (removeBlocks.length === 0) return [];
    const { placeholders = [] } =
      this.editor.writeRichTextMarkdown(stored) ?? {};
    return placeholders.flatMap(({ number, tag }) =>
      removeBlocks.includes(number) &&
      !edits.some(({ find }) =>
        find.includes(`<nextly-block number="${number}"`)
      )
        ? [{ find: tag, replace: "" }]
        : []
    );
  }

  /** What a change made of `text`, or undefined where it was refused. */
  #made(
    change: RichTextChange,
    text: Omit<ChangedText, "change" | "isChanged">,
    placeFor: (problem: ChangeProblem) => string
  ): RichTextValue | undefined {
    if (change.ok) {
      const isChanged = !sameStoredValue(text.before, change.value, "json");
      this.texts.push({ ...text, isChanged, change });
      return change.value;
    }
    for (const problem of change.problems) {
      this.problems.push({
        path: placeFor(problem),
        ...said(problem, text.field),
      });
    }
    return undefined;
  }
}

/** Why a change that came from outside is none, whatever its type said. */
function wrongShape(asked: unknown): Refusal | undefined {
  const needs =
    '{"markdown": "<all of it>"} or {"edits": [{"find": "...", "replace": "..."}]}, each with removeBlocks where a block goes, or removeBlocks alone';
  const refused = (message: string): Refusal => ({
    code: "INVALID_TYPE",
    message,
    needs,
  });
  if (!isItem(asked)) return refused("This says what to do with a text.");
  const { markdown, edits, removeBlocks } = asked;
  if (markdown !== undefined && edits !== undefined) {
    return refused(
      "A text is given whole, as markdown, or changed in part, with edits: not both."
    );
  }
  if (
    markdown === undefined &&
    edits === undefined &&
    removeBlocks === undefined
  ) {
    return refused("This changes nothing.");
  }
  const isEdit = (edit: unknown): boolean =>
    isItem(edit) &&
    typeof edit.find === "string" &&
    typeof edit.replace === "string";
  const isRight =
    (markdown === undefined || typeof markdown === "string") &&
    (edits === undefined || (Array.isArray(edits) && edits.every(isEdit))) &&
    (removeBlocks === undefined ||
      (Array.isArray(removeBlocks) &&
        removeBlocks.every(each => Number.isInteger(each))));
  return isRight ? undefined : refused("This isn't written as a change is.");
}

/** Something on the way to a text: what of it is given, and what is stored of it. */
type Step =
  | {
      readonly into: Item;
      readonly held: unknown;
      /** Puts it where it belongs, where it isn't given. */
      readonly place?: () => void;
    }
  | { readonly refusal: Refusal };

/** The one item of a field that holds one, which is read as a list of it where it may be of several field groups. */
const theOneOf = (held: unknown): unknown =>
  Array.isArray(held) ? held[0] : held;

/** The group `name` of `into`: a part of one is given as it is. */
function groupAt(into: Item, name: string, value: unknown): Step {
  const held = theOneOf(value);
  if (Object.hasOwn(into, name)) {
    const given = into[name];
    return isItem(given) ? { into: given, held } : { refusal: NO_TEXT };
  }
  const made: Item = {};
  return {
    into: made,
    held,
    place: () => {
      into[name] = made;
    },
  };
}

/**
 * The row `at` of the list `name` of `into`: of the rows given, or, where none are, of those stored,
 * each of which is then given by its ID, so that none counts as left out.
 */
function rowAt(into: Item, name: string, held: unknown, at: number): Step {
  const stored: unknown[] = Array.isArray(held) ? held : [];
  if (Object.hasOwn(into, name)) {
    const given = into[name];
    const row: unknown = Array.isArray(given) ? given[at] : undefined;
    if (!isItem(row)) return { refusal: NO_TEXT };
    return { into: row, held: byId(stored).get(rowId(row) ?? "") };
  }
  if (at >= stored.length) return { refusal: NO_TEXT };
  const ids = stored.map(rowId);
  if (ids.includes(undefined)) return { refusal: NO_ROW_IDS };
  const rows: Item[] = ids.map(id => ({ id }));
  return {
    into: rows[at],
    held: stored[at],
    place: () => {
      into[name] = rows;
    },
  };
}

/** What a problem with a text says, with the line where it has one. */
function said(
  { code, message, line }: ChangeProblem,
  field: string
): Omit<InputProblem, "path"> {
  return {
    code: `TEXT_${code.toUpperCase()}`,
    message: line === undefined ? message : `Line ${line}: ${message}`,
    ...(code === "placeholder"
      ? {
          needs: `to take a block out, its number: richText: {${JSON.stringify(field)}: {..., "removeBlocks": [<its number>]}}`,
        }
      : {}),
  };
}

/** Whether `value`, the fields given, may hold a text that is Markdown. */
const holdsText = (value: unknown): boolean =>
  typeof value === "string" ||
  (typeof value === "object" &&
    value !== null &&
    Object.values(value).some(holdsText));

/** Reads the texts of `given`: see the module. */
export async function readTexts(given: GivenTexts): Promise<ReadTexts> {
  const { fields: asGiven, richText, entry, top } = given;
  const paths = Object.keys(richText);
  if (paths.length === 0 && !holdsText(asGiven)) {
    return {
      fields: asGiven,
      texts: [],
      problems: [],
      placesGiven: problems => [...problems],
    };
  }
  // Loaded only for an input that may have a text to read, and the parser where one is read.
  const [changing, writing, { createMarkdownBudget }] = await Promise.all([
    import("../../rich-text/change-rich-text"),
    import("../../../shared/lib/rich-text-markdown"),
    import("../../../shared/lib/rich-text-from-markdown-parse"),
  ]);
  const reader = new TextsReader(
    given.readable,
    { ...changing, ...writing },
    createMarkdownBudget()
  );
  const fields = await reader.fieldsOf(asGiven, entry, top, []);
  for (const path of paths) {
    await reader.change(path, richText[path], { fields, entry, top });
  }
  return {
    fields,
    texts: reader.texts,
    problems: reader.problems,
    placesGiven: problems =>
      problems.map(problem => ({
        ...problem,
        path: placeGiven(problem.path, fields, asGiven, paths),
      })),
  };
}

/** Where in what was given the place `path` of the fields to save comes from. */
function placeGiven(
  path: string,
  fields: Item,
  given: Item,
  paths: readonly string[]
): string {
  if (paths.includes(path)) return placeOf(path);
  const [top] = stepsOf(path) ?? [path];
  if (!Object.hasOwn(fields, top) || Object.hasOwn(given, top)) return path;
  // Something that is only there to hold a text: the first one that was put in it.
  const first = paths.find(each => each.startsWith(path)) ?? paths[0];
  return placeOf(first);
}
