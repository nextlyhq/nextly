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

/** The parts of `draft` that differ from `read`, in the order a save sends them. */
export function changedParts(
  read: InstructionsDraft,
  draft: InstructionsDraft
): DraftPart[] {
  const parts: DraftPart[] = [];
  if (storedText(read.brandVoice) !== storedText(draft.brandVoice)) {
    parts.push("brand-voice");
  }
  if (!sameList(read.protectedTerms, draft.protectedTerms)) {
    parts.push("protected-terms");
  }
  const writes = instructionWrites(read.instructions, draft.instructions);
  if (writes.saves.length > 0 || writes.removals.length > 0) {
    parts.push("instructions");
  }
  const key = (each: NeverSendEntry) => `${each.collection}\u0000${each.field}`;
  if (!sameList(read.neverSend.map(key), draft.neverSend.map(key))) {
    parts.push("never-send");
  }
  return parts;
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
