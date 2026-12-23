/**
 * The Instructions page's draft and what saving it sends: the page holds
 * every part as typed, compares it with what was read, and sends each part
 * that changed to the route that owns it, nothing for a part left as it was.
 * The limits and the count are the server's own (`instructions/limits.ts`,
 * `instructions/rules.ts`), so the page and the server never disagree on
 * what fits.
 *
 * @module admin/client/instructions-model
 */
import { humanizeFieldName } from "@nextlyhq/plugin-sdk/admin";

import {
  AI_INSTRUCTION_MAX_LENGTH,
  characterCount,
  grouped,
} from "../../instructions/limits";
import { storedText } from "../../instructions/rules";
import type {
  ContentTypeView,
  InstructionsAnswer,
  InstructionTargetView,
  NeverSendEntry,
} from "../contract";

/** One instruction as the page holds it. */
export interface DraftInstruction extends InstructionTargetView {
  readonly text: string;
}

/** Every part the page edits, as typed. */
export interface InstructionsDraft {
  readonly brandVoice: string;
  readonly protectedTerms: readonly string[];
  readonly instructions: readonly DraftInstruction[];
  readonly neverSend: readonly NeverSendEntry[];
}

/** The parts a save sends, each to its own route. */
export type DraftPart =
  | "brand-voice"
  | "protected-terms"
  | "instructions"
  | "never-send";

/** The draft as first read: the instructions' parts and the never-send list. */
export function draftOf(
  instructions: InstructionsAnswer,
  neverSend: readonly NeverSendEntry[]
): InstructionsDraft {
  return {
    brandVoice: instructions.brandVoice,
    protectedTerms: instructions.protectedTerms,
    instructions: instructions.instructions.map(
      ({ collection, field, text }) => ({ collection, field, text })
    ),
    neverSend: neverSend.map(({ collection, field }) => ({
      collection,
      field,
    })),
  };
}

/** A text's length as the limits count it: as it would be stored, in code points. */
function typedLength(text: string): number {
  return characterCount(storedText(text));
}

/** How far over the limit a text is; 0 when it fits. */
export function overBy(text: string): number {
  return Math.max(0, typedLength(text) - AI_INSTRUCTION_MAX_LENGTH);
}

/** The counter's words: `163 / 2,000`, and by how much to shorten once over. */
export function counterWords(text: string): string {
  const length = typedLength(text);
  const over = overBy(text);
  const base = `${grouped(length)} / ${grouped(AI_INSTRUCTION_MAX_LENGTH)}`;
  return over > 0 ? `${base} · shorten it by ${grouped(over)}` : base;
}

/** Whether two instructions are for one target. */
export function sameTarget(
  a: InstructionTargetView,
  b: InstructionTargetView
): boolean {
  return a.collection === b.collection && a.field === b.field;
}

/** An instruction's key within the page: its target. */
export function targetKey(target: InstructionTargetView): string {
  return JSON.stringify([target.collection, target.field]);
}

/** Whether two never-send entries name one field, as a run matches them: whatever its case. */
function sameField(a: NeverSendEntry, b: NeverSendEntry): boolean {
  return (
    a.collection.toLowerCase() === b.collection.toLowerCase() &&
    a.field.toLowerCase() === b.field.toLowerCase()
  );
}

/** Whether `list` already names `entry`. */
export function listsField(
  list: readonly NeverSendEntry[],
  entry: NeverSendEntry
): boolean {
  return list.some(each => sameField(each, entry));
}

/** The writes an instruction change needs: one save per added or changed, one removal per removed. */
export interface InstructionWrites {
  readonly saves: readonly DraftInstruction[];
  readonly removals: readonly InstructionTargetView[];
}

/** What the instructions' draft changed since they were read. */
export function instructionWrites(
  read: readonly DraftInstruction[],
  draft: readonly DraftInstruction[]
): InstructionWrites {
  const saves = draft.filter(each => {
    const was = read.find(other => sameTarget(other, each));
    return was === undefined || storedText(was.text) !== storedText(each.text);
  });
  const removals = read
    .filter(each => !draft.some(other => sameTarget(other, each)))
    .map(({ collection, field }) => ({ collection, field }));
  return { saves, removals };
}

/** Whether two lists hold the same strings in the same order. */
function sameList(a: readonly string[], b: readonly string[]): boolean {
  return a.length === b.length && a.every((each, at) => each === b[at]);
}

/** A never-send entry's key, to compare two lists in order. */
function entryKey(entry: NeverSendEntry): string {
  return `${entry.collection}\u0000${entry.field}`;
}

/** Every part, in the order a save sends them. */
const PARTS: readonly DraftPart[] = [
  "brand-voice",
  "protected-terms",
  "instructions",
  "never-send",
];

/** Whether `part` holds the same in `a` and `b`, as a save compares them: as stored. */
function samePart(
  part: DraftPart,
  a: InstructionsDraft,
  b: InstructionsDraft
): boolean {
  switch (part) {
    case "brand-voice":
      return storedText(a.brandVoice) === storedText(b.brandVoice);
    case "protected-terms":
      return sameList(a.protectedTerms, b.protectedTerms);
    case "instructions": {
      const writes = instructionWrites(a.instructions, b.instructions);
      return writes.saves.length === 0 && writes.removals.length === 0;
    }
    case "never-send":
      return sameList(a.neverSend.map(entryKey), b.neverSend.map(entryKey));
  }
}

/** The parts of `draft` that differ from `read`, in the order a save sends them. */
export function changedParts(
  read: InstructionsDraft,
  draft: InstructionsDraft
): DraftPart[] {
  return PARTS.filter(part => !samePart(part, read, draft));
}

/** `draft` with `part` as `from` holds it. */
function withPart(
  draft: InstructionsDraft,
  part: DraftPart,
  from: InstructionsDraft
): InstructionsDraft {
  switch (part) {
    case "brand-voice":
      return { ...draft, brandVoice: from.brandVoice };
    case "protected-terms":
      return { ...draft, protectedTerms: from.protectedTerms };
    case "instructions":
      return { ...draft, instructions: from.instructions };
    case "never-send":
      return { ...draft, neverSend: from.neverSend };
  }
}

/** `base` with each of `parts` as `from` holds it. */
export function withParts(
  base: InstructionsDraft,
  from: InstructionsDraft,
  parts: readonly DraftPart[]
): InstructionsDraft {
  return parts.reduce((next, part) => withPart(next, part, from), base);
}

/**
 * `draft` brought up to date with a new `read` of `parts`: each part still as
 * `base` (what the draft was last brought up to date with) holds it takes the
 * read's value, so a change someone else saved is shown rather than undone
 * by the next save; each part edited here stays as typed.
 */
export function reconciled(
  base: InstructionsDraft,
  draft: InstructionsDraft,
  read: InstructionsDraft,
  parts: readonly DraftPart[]
): InstructionsDraft {
  return parts.reduce(
    (next, part) =>
      samePart(part, base, draft) ? withPart(next, part, read) : next,
    draft
  );
}

/** A collection's or Single's name, from the site's listing, else its slug. */
export function typeName(
  types: readonly ContentTypeView[],
  collection: string
): string {
  return types.find(each => each.slug === collection)?.label ?? collection;
}

/** A field's name as a person reads it: each step of a dotted path humanized. */
export function fieldName(field: string): string {
  return field
    .split(".")
    .map(step => humanizeFieldName(step))
    .join(" › ");
}

/** A target as the page writes it: `Menu items`, or `Blog posts › Excerpt`. */
export function targetName(
  types: readonly ContentTypeView[],
  target: { readonly collection: string; readonly field: string | null }
): string {
  const type = typeName(types, target.collection);
  return target.field === null ? type : `${type} › ${fieldName(target.field)}`;
}

/** Each target an instruction may be added for, in the site's order: each collection or Single, then each of its fields. */
export function instructionTargets(
  types: readonly ContentTypeView[]
): InstructionTargetView[] {
  return types.flatMap(type => [
    { collection: type.slug, field: null },
    ...type.fields.map(field => ({ collection: type.slug, field })),
  ]);
}

/** Each field the never-send list may name, in the site's order. */
export function neverSendFields(
  types: readonly ContentTypeView[]
): NeverSendEntry[] {
  return types.flatMap(type =>
    type.fields.map(field => ({ collection: type.slug, field }))
  );
}
