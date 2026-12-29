/**
 * The texts of an input as the fields a save takes: each rich text that is given as Markdown, and
 * each part of one that is given as words to find and to put in their place, read into the rich
 * text it changes. What the change doesn't touch stays the node that is stored.
 *
 * Only fields the person is told of are looked at (`describe-source`). Any other name is left as it
 * was given, for the check of the whole input to refuse as it refuses a name there isn't.
 *
 * Every problem is told by its place in the input, and `placesGiven` turns the places a later check
 * tells of into those as well.
 *
 * @module operations/core/content/given-texts
 * @experimental
 */
import type { RichTextValue } from "@nextlyhq/blocks-engine";

import type {
  ChangeProblem,
  editRichText,
  replaceRichText,
  RichTextChange,
} from "../../../domains/rich-text/change-rich-text";
import {
  insideOf,
  readableAt,
  type Asked,
  type Level,
  type Told,
} from "../../../domains/schema/describe/describe-source";
import type { InputProblem } from "../../../domains/schema/describe/judge-input";
import type { MarkdownBudget } from "../../../shared/lib/rich-text-from-markdown-parse";
import type { writeRichTextMarkdown } from "../../../shared/lib/rich-text-markdown";

import type { ContentItem } from "./input";
import type { ChangedText } from "./saved-changes";

/** One part of a text to change: words that stand in it once, and what to put there. */
export interface TextEdit {
  /** The text, by its path as a read gives the entry: `body`, `seo.intro`, `rows[0].words`. */
  readonly field: string;
  readonly find: string;
  readonly replace: string;
}

/** A block to take out of a text, by its number in the text's Markdown. */
export interface BlockToRemove {
  readonly field: string;
  readonly number: number;
}

/** What was given, and what it is given for. */
export interface GivenTexts {
  /** The fields to save, by name. */
  readonly fields: ContentItem;
  readonly edits: readonly TextEdit[];
  readonly removeBlocks: readonly BlockToRemove[];
  /** Whether the rich text among `fields` is as it is stored, and not Markdown. */
  readonly asStored: boolean;
  /** The entry as the person reads it, in the language that is written; empty for a new one. */
  readonly entry: ContentItem;
  /** The entry's fields, and which of them the person is told of. */
  readonly top: Level;
  readonly readable: Asked["readable"];
}

/** The fields to save, what became of each text in them, and what is wrong with what was given. */
export interface ReadTexts {
  readonly fields: ContentItem;
  readonly texts: readonly ChangedText[];
  readonly problems: readonly InputProblem[];
  /** `problems` of the fields to save, each by the place in the input it comes from. */
  readonly placesGiven: (problems: readonly InputProblem[]) => InputProblem[];
}

/** A place in an entry: the names and list positions that lead to it. */
type Steps = readonly (string | number)[];

const isItem = (value: unknown): value is ContentItem =>
  typeof value === "object" && value !== null && !Array.isArray(value);

/** `steps` as a path writes them: `rows[0].word`. */
const pathOf = (steps: Steps): string =>
  steps.reduce<string>((path, step) => {
    if (typeof step === "number") return `${path}[${step}]`;
    return path === "" ? step : `${path}.${step}`;
  }, "");

/** The places a path names; none for one that isn't written as a path is. */
function stepsOf(path: string): Steps | undefined {
  const steps = [...path.matchAll(/([^.[\]]+)|\[(\d{1,6})\]/g)].map(
    ([, name, at]) => name ?? Number(at)
  );
  return pathOf(steps) === path && typeof steps[0] === "string"
    ? steps
    : undefined;
}

/** A text the input changes: where it is, and its value in the entry. */
interface TextAt {
  readonly steps: Steps;
  readonly stored: RichTextValue | null | undefined;
}

/** The changes asked of one text by `text_edits` and `remove_blocks`, each with its place there. */
interface Asking {
  readonly text: TextAt;
  readonly edits: { readonly edit: TextEdit; readonly at: number }[];
  readonly blocks: { readonly number: number; readonly at: number }[];
}

/** What changes a stored text, loaded only for an input that is to be saved. */
interface Editor {
  readonly replaceRichText: typeof replaceRichText;
  readonly editRichText: typeof editRichText;
  readonly writeRichTextMarkdown: typeof writeRichTextMarkdown;
}

/** Reads the texts of one input. */
class TextsReader {
  readonly problems: InputProblem[] = [];
  readonly texts: ChangedText[] = [];
  readonly #levels = new Map<Level, Promise<readonly Told[]>>();
  /** The blocks to remove that a whole text took, by their places in `remove_blocks`. */
  readonly #taken = new Set<number>();

  constructor(
    readonly given: GivenTexts,
    readonly editor: Editor,
    /** What the texts of one input may hold together. */
    readonly budget: MarkdownBudget
  ) {}

  #told(level: Level): Promise<readonly Told[]> {
    const known =
      this.#levels.get(level) ?? readableAt(level, this.given.readable);
    this.#levels.set(level, known);
    return known;
  }

  /** The fields inside `field` for one item of it, by the kind the item, or the stored one, says. */
  #levelIn(field: Told, ...items: unknown[]): Level | undefined {
    const inside = insideOf(field);
    if (inside.kind === "nothing") return undefined;
    if (inside.kind === "level") return inside.level;
    const typed = items.find(
      item => isItem(item) && typeof item._componentType === "string"
    ) as ContentItem | undefined;
    return inside.members.get(String(typed?._componentType));
  }

  #problem(path: string, code: string, message: string, needs?: string): void {
    this.problems.push({
      path,
      code,
      message,
      ...(needs === undefined ? {} : { needs }),
    });
  }

  // ------------------------------------------------------------
  // Whole texts, among the fields
  // ------------------------------------------------------------

  /** `given`, the fields of one level, with each Markdown in it read over what `held` has there. */
  async fieldsOf(
    given: ContentItem,
    held: unknown,
    level: Level,
    at: Steps
  ): Promise<ContentItem> {
    const fields = await this.#told(level);
    const stored = isItem(held) ? held : {};
    const read = new Map<string, unknown>();
    for (const [name, value] of Object.entries(given)) {
      const field = fields.find(each => each.field.name === name);
      read.set(
        name,
        field === undefined
          ? value
          : await this.#valueOf(value, stored[name], field, [...at, name])
      );
    }
    // Every name as it was given, `__proto__` among them, for the check to refuse; a text that was
    // refused here is left out, so that it isn't refused twice.
    return Object.fromEntries(
      [...read].filter(([, value]) => value !== undefined)
    );
  }

  async #valueOf(
    value: unknown,
    held: unknown,
    field: Told,
    at: Steps
  ): Promise<unknown> {
    if (field.field.type === "richText") return this.#whole(value, held, at);
    if (Array.isArray(value)) {
      const byId = new Map(
        (Array.isArray(held) ? held : []).flatMap(row =>
          isItem(row) && typeof row.id === "string" ? [[row.id, row]] : []
        )
      );
      const rows: unknown[] = [];
      for (const [index, row] of value.entries()) {
        const known = isItem(row) ? byId.get(String(row.id)) : undefined;
        rows.push(await this.#itemOf(row, known, field, [...at, index]));
      }
      return rows;
    }
    return this.#itemOf(value, held, field, at);
  }

  async #itemOf(
    item: unknown,
    held: unknown,
    field: Told,
    at: Steps
  ): Promise<unknown> {
    const level = this.#levelIn(field, item, held);
    return isItem(item) && level !== undefined
      ? await this.fieldsOf(item, held, level, at)
      : item;
  }

  /** One whole text: its Markdown read, or an empty value and one as it is stored left so. */
  async #whole(value: unknown, held: unknown, at: Steps): Promise<unknown> {
    if (this.given.asStored || value === null) return value;
    const field = pathOf(at);
    const path = `fields.${field}`;
    if (typeof value !== "string") {
      this.#problem(
        path,
        "INVALID_TYPE",
        "This text is given as Markdown.",
        "Markdown, as text"
      );
      return undefined;
    }
    const blocks = this.#blocksOf(field);
    const change = await this.editor.replaceRichText(
      held as RichTextValue | null | undefined,
      value,
      {
        removeBlocks: blocks.map(({ number }) => number),
        budget: this.budget,
      }
    );
    return this.#made(change, field, problem => ({
      path,
      ...said(problem, field),
    }));
  }

  // ------------------------------------------------------------
  // Parts of texts, and blocks to remove
  // ------------------------------------------------------------

  #blocksOf(field: string): Asking["blocks"] {
    return this.given.removeBlocks.flatMap((block, at) => {
      if (block.field !== field) return [];
      this.#taken.add(at);
      return [{ number: block.number, at }];
    });
  }

  /** The text `path` names in the entry; undefined where the person is told of none there. */
  async #textAt(path: string): Promise<TextAt | undefined> {
    const steps = stepsOf(path);
    let level: Level | undefined = this.given.top;
    let held: unknown = this.given.entry;
    for (let at = 0; steps !== undefined && at < steps.length; at += 1) {
      const name = steps[at];
      if (level === undefined || !isItem(held)) return undefined;
      const field: Told | undefined = (await this.#told(level)).find(
        each => each.field.name === name
      );
      if (field === undefined) return undefined;
      held = held[field.field.name];
      if (field.field.type === "richText") {
        return at === steps.length - 1
          ? { steps, stored: held as RichTextValue | null | undefined }
          : undefined;
      }
      if (Array.isArray(held)) {
        at += 1;
        const row = steps[at];
        held = typeof row === "number" ? held[row] : undefined;
      }
      level = this.#levelIn(field, held);
    }
    return undefined;
  }

  /** What is asked of each text by parts, in the order the texts are first named. */
  async askings(): Promise<Asking[]> {
    const { edits, removeBlocks, fields } = this.given;
    const byField = new Map<string, Asking | undefined>();
    const asked = async (field: string, place: string) => {
      const [top] = stepsOf(field) ?? [];
      if (typeof top === "string" && Object.hasOwn(fields, top)) {
        this.#problem(
          `${place}.field`,
          "FIELD_GIVEN_TWICE",
          `${top} is given in fields too. Change it in one of the two.`
        );
        return undefined;
      }
      if (!byField.has(field)) {
        const text = await this.#textAt(field);
        byField.set(field, text && { text, edits: [], blocks: [] });
      }
      const asking = byField.get(field);
      if (asking === undefined) {
        this.#problem(
          `${place}.field`,
          "UNKNOWN_FIELD",
          "There is no rich text here that you can use.",
          "the path of a rich text as a read gives the entry, such as body or rows[0].text"
        );
      }
      return asking;
    };
    for (const [at, edit] of edits.entries()) {
      (await asked(edit.field, `text_edits[${at}]`))?.edits.push({ edit, at });
    }
    for (const [at, { field, number }] of removeBlocks.entries()) {
      if (this.#taken.has(at)) continue;
      (await asked(field, `remove_blocks[${at}]`))?.blocks.push({ number, at });
    }
    return [...byField.values()].flatMap(asking => asking ?? []);
  }

  /** The text `asking` is about with everything asked of it done; undefined where it can't be. */
  async partsOf({ text, edits, blocks }: Asking): Promise<unknown> {
    const field = pathOf(text.steps);
    const { placeholders = [] } =
      this.editor.writeRichTextMarkdown(text.stored) ?? {};
    const unknown = blocks.filter(
      ({ number }) => !placeholders.some(each => each.number === number)
    );
    for (const { number, at } of unknown) {
      this.#problem(
        `remove_blocks[${at}].number`,
        "TEXT_PLACEHOLDER",
        `The text has no block ${number}.`,
        placeholders.length === 0
          ? undefined
          : `a number from 1 to ${placeholders.length}`
      );
    }
    if (unknown.length > 0) return undefined;
    // A block that is named goes, its line with it, unless an edit takes the line out itself.
    const lines = blocks.flatMap(({ number, at }) => {
      const block = placeholders.find(each => each.number === number);
      const start = `<nextly-block number="${number}"`;
      return block === undefined || edits.some(e => e.edit.find.includes(start))
        ? []
        : [{ edit: { find: block.tag, replace: "" }, at }];
    });
    const change = await this.editor.editRichText(
      text.stored,
      [...edits, ...lines].map(({ edit }) => edit),
      {
        removeBlocks: blocks.map(({ number }) => number),
        budget: this.budget,
      }
    );
    return this.#made(change, field, problem => {
      const { edit } = problem;
      const told = said(problem, field);
      const own = edit === undefined ? undefined : edits[edit - 1];
      if (own !== undefined) {
        const part = problem.code === "find" ? "find" : "replace";
        return { path: `text_edits[${own.at}].${part}`, ...told };
      }
      const block =
        edit === undefined ? undefined : lines[edit - 1 - edits.length];
      if (block !== undefined) {
        return { path: `remove_blocks[${block.at}]`, ...told };
      }
      // Of the text as all of it leaves it: by the one part that was given, or by all.
      const [only, ...others] = edits;
      if (only !== undefined && others.length === 0) {
        return { path: `text_edits[${only.at}]`, ...told };
      }
      const [first] = blocks;
      return {
        path:
          only === undefined && first !== undefined
            ? `remove_blocks[${first.at}]`
            : "text_edits",
        ...told,
      };
    });
  }

  /** What a change made of the text `field`, or undefined where it was refused. */
  #made(
    change: RichTextChange,
    field: string,
    told: (problem: ChangeProblem) => InputProblem
  ): RichTextValue | undefined {
    if (change.ok) {
      this.texts.push({ field, change });
      return change.value;
    }
    this.problems.push(...change.problems.map(told));
    return undefined;
  }

  /**
   * Puts `value` where `steps` lead in `fields`, among as little as says where it is: a group's one
   * part, and every row of a list by its ID, so that none counts as left out.
   */
  place(fields: ContentItem, steps: Steps, value: unknown): boolean {
    let held: unknown = this.given.entry;
    let into: ContentItem = fields;
    for (let at = 0; at < steps.length; at += 1) {
      const name = String(steps[at]);
      held = isItem(held) ? held[name] : undefined;
      if (at === steps.length - 1) {
        into[name] = value;
        return true;
      }
      if (Array.isArray(held)) {
        at += 1;
        const row = Number(steps[at]);
        const ids = held.map(each => (isItem(each) ? each.id : undefined));
        if (ids.some(id => typeof id !== "string" || id === "")) return false;
        into[name] ??= ids.map(id => ({ id }));
        into = (into[name] as ContentItem[])[row];
        held = held[row];
      } else {
        into[name] ??= {};
        into = into[name] as ContentItem;
      }
    }
    return false;
  }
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
          needs: `to remove a block, name it in remove_blocks: [{"field": "${field}", "number": <its number>}]`,
        }
      : {}),
  };
}

/** Reads the texts of `given`: see the module. */
export async function readTexts(given: GivenTexts): Promise<ReadTexts> {
  // Loaded only for an input that is to be saved, and the parser only where a text is read.
  const [changing, writing, { createMarkdownBudget }] = await Promise.all([
    import("../../../domains/rich-text/change-rich-text"),
    import("../../../shared/lib/rich-text-markdown"),
    import("../../../shared/lib/rich-text-from-markdown-parse"),
  ]);
  const reader = new TextsReader(
    given,
    { ...changing, ...writing },
    createMarkdownBudget()
  );
  const fields = await reader.fieldsOf(
    given.fields,
    given.entry,
    given.top,
    []
  );
  /** The place of the first part asked of each text that was put among the fields. */
  const origins = new Map<string, string>();
  for (const asking of await reader.askings()) {
    const { text, edits, blocks } = asking;
    const [first] = edits;
    const origin =
      first === undefined
        ? `remove_blocks[${blocks[0]?.at ?? 0}].field`
        : `text_edits[${first.at}].field`;
    const value = await reader.partsOf(asking);
    if (value === undefined) continue;
    if (reader.place(fields, text.steps, value)) {
      origins.set(pathOf(text.steps), origin);
      continue;
    }
    reader.problems.push({
      path: origin,
      code: "FIELD_NOT_SET_HERE",
      message:
        "The rows of this list have no IDs to tell them apart, so it can only be changed in the admin.",
    });
  }
  return {
    fields,
    texts: reader.texts,
    problems: reader.problems,
    placesGiven: problems =>
      problems.map(problem => ({
        ...problem,
        path: placeGiven(problem.path, fields, given.fields, origins),
      })),
  };
}

/** Where in the input the place `path` of the fields to save comes from. */
function placeGiven(
  path: string,
  fields: ContentItem,
  given: ContentItem,
  origins: ReadonlyMap<string, string>
): string {
  if (path.startsWith("removeRows[")) {
    return path.replace("removeRows", "remove_rows");
  }
  const [top] = stepsOf(path) ?? [path];
  const made = Object.hasOwn(fields, top) && !Object.hasOwn(given, top);
  if (!made) return `fields.${path}`;
  // The text itself, or what it stands in: the first text that was put there.
  return (
    origins.get(path) ??
    [...origins].find(([text]) => text.startsWith(path))?.[1] ??
    "text_edits"
  );
}
