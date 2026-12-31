/**
 * What a save changed, for whoever asked for it: the fields whose content is another now, the looks
 * of a rich text that its Markdown could not carry over, and the blocks that were removed.
 *
 * Told from the entry as they read it before the save and after it, never from what they sent: a
 * hook may have changed more, and a value sent as it was changes nothing.
 *
 * @module operations/core/content/saved-changes
 * @experimental
 */
import { printable } from "../../../cli/render/printable";
import { readFieldGroupType } from "../../../domains/field-groups/storage/field-group-type-key";
import type { RichTextChange } from "../../../domains/rich-text/change-rich-text";
import type { ChangedText } from "../../../domains/schema/describe/given-texts";
import type { SensitiveFieldSource } from "../../../domains/webhooks/sensitive-fields";
import { canonicalJson } from "../../../shared/lib/canonical-json";

import type { ContentItem, SavedOutput } from "./input";

type Fields = readonly SensitiveFieldSource[];

/** A text that was changed, as far as what became of it goes. */
type TextOfChange = Pick<ChangedText, "field"> & {
  readonly change: Pick<ChangedText["change"], "lost" | "removed">;
};

/** A look that was in a stored text and is not in the new one. */
export type LostFormatting = { readonly field: string } & Extract<
  RichTextChange,
  { ok: true }
>["lost"][number];

/** A block that a change took out of a text, by its number in the Markdown it was read as. */
export type RemovedBlock = { readonly field: string } & Extract<
  RichTextChange,
  { ok: true }
>["removed"][number];

const isRecord = (value: unknown): value is ContentItem =>
  typeof value === "object" && value !== null && !Array.isArray(value);

/** Whether `value` is none: a field left empty is kept as an empty text or as nothing at all. */
const isNothing = (value: unknown): boolean =>
  value === undefined || value === null || value === "";

/** The name `field` keeps its value under; none for a group that keeps its fields where it sits. */
const nameOf = ({ name }: SensitiveFieldSource): string | undefined =>
  name === undefined || name === "" ? undefined : name;

/**
 * What `item` holds of `fields`: their values alone, without what the site keeps beside them (the
 * ID of a row, the time an instance was saved), and nothing for one that is empty.
 */
function heldOf(item: ContentItem, fields: Fields): ContentItem {
  const held = Object.create(null) as ContentItem;
  for (const field of fields) {
    const name = nameOf(field);
    const inner = field.fields ?? [];
    if (name === undefined) {
      Object.assign(held, heldOf(item, inner));
    } else if (name.startsWith("#")) {
      // One of the field groups a value here may be of: its fields are the value's own.
      if (readFieldGroupType(item) !== name.slice(1)) continue;
      Object.assign(held, heldOf(item, inner), { [name]: true });
    } else if (!isNothing(item[name])) {
      held[name] = valueOf(item[name], field);
    }
  }
  return held;
}

function valueOf(value: unknown, { fields }: SensitiveFieldSource): unknown {
  if (fields === undefined) return value;
  const inside = (row: unknown) => (isRecord(row) ? heldOf(row, fields) : row);
  return Array.isArray(value) ? value.map(inside) : inside(value);
}

/** The names of an entry's own fields, in the order they are declared. */
const namesOf = (fields: Fields): string[] =>
  fields.flatMap(field => nameOf(field) ?? namesOf(field.fields ?? []));

/**
 * The fields of an entry whose content differs between `before` and `after`, two reads of it by one
 * person in one language; `before` is empty for a new entry. By name, in the order of `fields`.
 */
export function changedFields(
  fields: Fields,
  before: ContentItem,
  after: ContentItem
): string[] {
  const was = heldOf(before, fields);
  const is = heldOf(after, fields);
  return namesOf(fields).filter(
    name => canonicalJson(was[name]) !== canonicalJson(is[name])
  );
}

/** Every look the changes of an entry's texts could not carry over, each with its field. */
export const lostFormatting = (
  texts: readonly TextOfChange[]
): LostFormatting[] =>
  texts.flatMap(({ field, change }) =>
    change.lost.map(loss => ({ field, ...loss }))
  );

/** Every block the changes of an entry's texts removed, each with its field. */
export const removedBlocks = (texts: readonly TextOfChange[]): RemovedBlock[] =>
  texts.flatMap(({ field, change }) =>
    change.removed.map(block => ({ field, ...block }))
  );

/** How many of one kind the text names; the JSON holds them all. */
const TOLD = 10;

/** `lines` under `title`, set in, and how many more there are. */
function under(title: string, lines: readonly string[]): string[] {
  if (lines.length === 0) return [];
  const more = lines.length - TOLD;
  return [
    title,
    ...lines.slice(0, TOLD).map(line => `  ${printable(line)}`),
    ...(more > 0 ? [`  and ${more} more`] : []),
  ];
}

/** Where a look went from: its words and their line, or in how many places. */
function whereLost({ words, line, count }: LostFormatting): string {
  if (words === undefined) return count === 1 ? "" : `, in ${count} places`;
  return ` on "${words}"${line === undefined ? "" : ` (line ${line})`}`;
}

/** One look that is gone, with where it was. */
export const lostLine = (loss: LostFormatting): string =>
  `${loss.formatting}${whereLost(loss)}`;

/** What a save changed, as lines: the fields, the looks that are gone and the blocks removed. */
export function changeLines({
  changed,
  lost,
  removed,
}: {
  readonly changed: readonly string[];
  readonly lost: readonly LostFormatting[];
  readonly removed: readonly RemovedBlock[];
}): string[] {
  return [
    changed.length === 0
      ? "Nothing changed: the entry says this already."
      : `Changed: ${printable(changed.join(", "))}.`,
    ...under(
      "Removed:",
      removed.map(
        ({ field, number, kind, words }) =>
          `${field}: block ${number} (${kind}${words === "" ? "" : `, "${words}"`})`
      )
    ),
    ...under(
      "Formatting that is gone:",
      lost.map(loss => `${loss.field}: ${lostLine(loss)}`)
    ),
  ];
}

/** The fields that need a value before publishing, in a line where there are any. */
export const missingLines = ({
  missing,
}: Pick<SavedOutput, "missing">): string[] =>
  missing.length === 0
    ? []
    : [`Still needed before publishing: ${printable(missing.join(", "))}.`];

/**
 * When visitors see a draft: once a person publishes it, or at the time of a release that is planned
 * already and holds the entry.
 */
export const whenSeen = ({
  goesLiveAt,
}: Pick<SavedOutput, "goesLiveAt">): string =>
  goesLiveAt === undefined
    ? "Visitors don't see it until a person publishes it."
    : `A release planned for ${goesLiveAt.slice(0, 10)} ${goesLiveAt.slice(11, 16)} UTC publishes it: visitors see it once that has run, unless somebody changes that.`;

/** What a person reads of a save that is done. */
export function savedLines(result: SavedOutput): string[] {
  const { saved, locale, changed, missing, lost, removed, adminPath } = result;
  const language = locale === undefined ? "" : ` in ${locale}`;
  return [
    ...(saved === "draft"
      ? [
          `Saved ${result.single ?? result.id} as a draft${language}. ${whenSeen(result)}`,
        ]
      : []),
    ...changeLines({ changed, lost, removed }),
    ...missingLines({ missing }),
    `Open it in the admin: ${adminPath}`,
  ];
}
