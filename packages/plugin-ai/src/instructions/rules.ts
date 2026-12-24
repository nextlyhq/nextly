/**
 * What the owner's instructions may hold, as plain rules over values in
 * hand: one brand voice, one list of protected terms, and one instruction
 * per collection or Single and per field of one. The routes check a change
 * with these before anything is stored, and the collection's own field
 * checks call the same ones, so a write that reaches the collection another
 * way is held to the same limits with the same words.
 */
import {
  AI_INSTRUCTION_MAX_LENGTH,
  AI_PROTECTED_TERM_MAX_LENGTH,
  AI_PROTECTED_TERMS_MAX_LENGTH,
  characterCount,
  grouped,
} from "./limits";

/** What a stored row is: the brand voice, the protected terms, or an instruction. */
export type InstructionKind = "brand-voice" | "protected-terms" | "instruction";

/** Every kind, in the order the owner reads them. */
export const INSTRUCTION_KINDS: readonly InstructionKind[] = [
  "brand-voice",
  "protected-terms",
  "instruction",
];

/** The one brand voice's key. */
export const BRAND_VOICE_KEY = "brand-voice";

/** The one list of protected terms' key. */
export const PROTECTED_TERMS_KEY = "protected-terms";

/**
 * What an instruction is for: a collection or Single, by slug, and one of
 * its top-level fields, or the whole collection or Single when `field` is
 * null.
 */
export interface InstructionTarget {
  readonly collection: string;
  readonly field: string | null;
}

/**
 * How a slug or a field name may be spelled here: letters, digits, `_` and
 * `-`, as the site's own slugs and field names are. Nothing that could be
 * read as a key's separator, a line break or an instruction of its own.
 */
const NAME = /^[A-Za-z][A-Za-z0-9_-]{0,99}$/;

/**
 * A field name, spelled the same way and as long as core lets a field be
 * named: up to 255 characters, as a component field, which keeps no
 * column, may be. Its instruction's key must still fit
 * {@link INSTRUCTION_KEY_MAX_LENGTH} with its collection's slug.
 */
const FIELD_NAME = /^[A-Za-z][A-Za-z0-9_-]{0,254}$/;

/**
 * An instruction's key: one per collection or Single and per field of one.
 * The collection holds it in a unique column, so two saves at once can
 * never leave two instructions for one target.
 */
export function instructionKey(target: InstructionTarget): string {
  return `instruction:${target.collection}:${target.field ?? ""}`;
}

/**
 * The longest key the collection keeps: its key column is a bounded string
 * on MySQL (255), which a unique index needs, so a target whose key would
 * be longer is refused before a save rather than failing on one database.
 */
const INSTRUCTION_KEY_MAX_LENGTH = 255;

/**
 * An instruction's target as sent, or the problem with it: a missing or
 * empty field is the whole collection or Single, and both names must be
 * well formed.
 */
export function parseTarget(sent: {
  readonly collection: unknown;
  readonly field: unknown;
}):
  | { readonly target: InstructionTarget; readonly problem: null }
  | { readonly target: null; readonly problem: string } {
  const { collection, field } = sent;
  if (typeof collection !== "string" || !NAME.test(collection)) {
    return {
      target: null,
      problem:
        "Name the collection or Single the instruction is for, by its slug.",
    };
  }
  if (field === undefined || field === null || field === "") {
    return { target: { collection, field: null }, problem: null };
  }
  if (typeof field !== "string" || !FIELD_NAME.test(field)) {
    return {
      target: null,
      problem:
        "Name the field the instruction is for, or leave it out for the whole collection.",
    };
  }
  const over =
    instructionKey({ collection, field }).length - INSTRUCTION_KEY_MAX_LENGTH;
  if (over > 0) {
    return {
      target: null,
      problem: `The names of ${JSON.stringify(collection)} and its field are too long together for an instruction, by ${String(over)} ${over === 1 ? "character" : "characters"}.`,
    };
  }
  return { target: { collection, field }, problem: null };
}

/**
 * A text as it is stored: line breaks written one way and the ends trimmed,
 * so the same words are always the same stored text and the same request.
 */
export function storedText(text: string): string {
  return text.replace(/\r\n?/g, "\n").trim();
}

/** What a text is, as its messages name it. */
const TEXT_NAMES = {
  "brand-voice": "Brand voice",
  instruction: "An instruction",
  // A write that changes the text alone (an update naming no kind), as the
  // collection's own check sees one: named without guessing which it is.
  text: "The text",
} as const;

/**
 * The brand voice or an instruction refused, in the words a person reads,
 * or null when it may be stored. An instruction says what to do, so it may
 * not be empty; an empty brand voice is no brand voice.
 */
export function textProblem(
  kind: keyof typeof TEXT_NAMES,
  text: unknown
): string | null {
  const what = TEXT_NAMES[kind];
  if (typeof text !== "string") return `${what} must be text.`;
  const stored = storedText(text);
  if (kind === "instruction" && stored === "") {
    return "An instruction can't be empty. Remove it instead.";
  }
  const over = characterCount(stored) - AI_INSTRUCTION_MAX_LENGTH;
  if (over > 0) {
    return `${what} can be at most ${grouped(AI_INSTRUCTION_MAX_LENGTH)} characters. Shorten it by ${grouped(over)}.`;
  }
  return null;
}

/** The first characters of a term, for a message that names it. */
function quoted(term: string): string {
  const shown = [...term].slice(0, 40).join("");
  return JSON.stringify(shown === term ? term : `${shown}…`);
}

/**
 * Protected terms as they are stored, or the first problem with them. Each
 * is trimmed and written in one Unicode form (NFC), so a term typed on two
 * keyboards is one term; their order is the owner's.
 */
export function protectedTerms(
  input: unknown
):
  | { readonly terms: readonly string[]; readonly problem: null }
  | { readonly terms: null; readonly problem: string } {
  const refuse = (problem: string) => ({ terms: null, problem }) as const;
  if (!Array.isArray(input)) {
    return refuse("Protected terms must be a list of words or phrases.");
  }
  const terms: string[] = [];
  const seen = new Set<string>();
  let total = 0;
  for (const each of input) {
    if (typeof each !== "string") {
      return refuse("Each protected term must be text.");
    }
    const term = each.trim().normalize("NFC");
    if (term === "") return refuse("A protected term can't be empty.");
    // A term is one word or phrase: a line break or another control
    // character in it would start a line of its own in the request.
    if (/\p{Cc}/u.test(term)) {
      return refuse(`The protected term ${quoted(term)} must be on one line.`);
    }
    const length = characterCount(term);
    if (length > AI_PROTECTED_TERM_MAX_LENGTH) {
      return refuse(
        `The protected term ${quoted(term)} can be at most ${grouped(AI_PROTECTED_TERM_MAX_LENGTH)} characters. Shorten it by ${grouped(length - AI_PROTECTED_TERM_MAX_LENGTH)}.`
      );
    }
    const folded = term.toLocaleLowerCase("en-US");
    if (seen.has(folded)) {
      return refuse(`The protected term ${quoted(term)} is listed twice.`);
    }
    seen.add(folded);
    total += length;
    terms.push(term);
  }
  if (total > AI_PROTECTED_TERMS_MAX_LENGTH) {
    return refuse(
      `The protected terms can be at most ${grouped(AI_PROTECTED_TERMS_MAX_LENGTH)} characters together. Shorten them by ${grouped(total - AI_PROTECTED_TERMS_MAX_LENGTH)}.`
    );
  }
  return { terms, problem: null };
}

/**
 * A field as the owner named it, spelled as the collection or Single
 * declares it, or why it can't be. A run asks for a field's instruction by
 * the name the task reads, which is the declared one, so an instruction
 * saved under another spelling would never be sent. A name that differs
 * from one declared field only in case is that field; one that matches two
 * fields differing only in case is refused, rather than guessed.
 */
export function declaredField(
  declared: readonly string[],
  collection: string,
  field: string
):
  | { readonly field: string; readonly problem: null }
  | { readonly field: null; readonly problem: string } {
  if (declared.includes(field)) return { field, problem: null };
  const folded = field.toLowerCase();
  const alike = declared.filter(name => name.toLowerCase() === folded);
  if (alike.length === 1 && alike[0] !== undefined) {
    return { field: alike[0], problem: null };
  }
  return {
    field: null,
    problem:
      alike.length === 0
        ? `${JSON.stringify(collection)} has no field named ${JSON.stringify(field)}.`
        : `${JSON.stringify(collection)} has fields named ${alike.map(name => JSON.stringify(name)).join(" and ")}, which differ only in case. Name the field exactly as it is spelled.`,
  };
}
