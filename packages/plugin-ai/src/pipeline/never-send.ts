import { z } from "zod";

/**
 * One field the site's owner never sends to a model: a collection's field
 * by name, or a field inside one by its dotted path (`profile.phone`, a
 * field of a group, a component or a block), matched whatever its case.
 */
export interface NeverSendField {
  readonly collection: string;
  readonly field: string;
}

/** The most fields the never-send list holds: far more than a site names. */
const MAX_FIELDS = 500;

/**
 * The never-send list as the AI settings send and store it. Parsed on the
 * way in and again on the way out, so a row edited by hand into another
 * shape is refused when saved and, read back, sends nothing it can't parse:
 * a stored list that fails here is read as unreadable, never as empty.
 */
export const NEVER_SEND_LIST: z.ZodType<NeverSendField[]> = z
  .array(
    z.strictObject({
      collection: z.string().trim().min(1).max(100),
      field: z
        .string()
        .trim()
        .min(1)
        .max(200)
        .regex(/^[^.]+(\.[^.]+)*$/),
    })
  )
  .max(MAX_FIELDS);

/**
 * The collection core keeps people's accounts in, whose `email` field is
 * never sent (as any email-like name is not).
 */
export const USERS_COLLECTION = "users";

/** The plugin whose submissions collection holds what visitors sent. */
const FORM_BUILDER = "@nextlyhq/plugin-form-builder";

/**
 * Whether a collection holds form submissions, whose every field is never
 * sent: the form builder's submissions collection, known by what the plugin
 * registers (a collection of its own with the `submittedAt` every submission
 * carries) under whatever slug the site gave it, and any collection whose
 * slug says it holds submissions.
 */
export function holdsSubmissions(
  slug: string,
  source: string | null,
  fieldNames: readonly string[]
): boolean {
  return (
    slug.toLowerCase().includes("submission") ||
    (source === `plugin:${FORM_BUILDER}` && fieldNames.includes("submittedAt"))
  );
}

/**
 * Words that mark a password, a key, a token or what signs someone in. A
 * name is split into its words (camelCase, snake_case, kebab-case and
 * digits), and any one of them, or its plural, holds the field back:
 * `stripeKey`, `passwordHash`, `sessionId` and `recoveryCodes` are held back,
 * `keywords`, `monkey`, `author`, `recover` and `title` are not. Deliberately wide: a field wrongly held back
 * costs a task some context, one wrongly sent can't be taken back.
 */
const SECRET_WORDS: ReadonlySet<string> = new Set([
  "password",
  "passwd",
  "pwd",
  "pass",
  "passphrase",
  "secret",
  "token",
  "key",
  "apikey",
  "credential",
  "credentials",
  "otp",
  "pin",
  "hash",
  "salt",
  "session",
  "cookie",
  "signature",
  "auth",
  "authorization",
  "bearer",
  "jwt",
  "passcode",
  "privkey",
  "mfa",
  "recovery",
]);

/**
 * Names written as one word that still name a secret (`apikey`,
 * `clientsecret`, `refreshtoken`): matched anywhere in the name lowered with
 * everything but letters and digits removed.
 */
const SECRET_COMPOUND =
  /pass(word|wd|phrase|code)|secret|token|apikey|accesskey|accesscode|privatekey|privkey|credential|authorization/;

/** A name's words, lowered: `contactEmail` is `contact`, `email`. */
function wordsOf(name: string): string[] {
  return name
    .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
    .replace(/([A-Z]+)([A-Z][a-z])/g, "$1 $2")
    .replace(/([a-zA-Z])([0-9])|([0-9])([a-zA-Z])/g, "$1$3 $2$4")
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter(word => word !== "");
}

/** Whether a word, or the word it is the plural of, is in `words`. */
function hasWord(words: readonly string[], set: ReadonlySet<string>): boolean {
  return words.some(
    word => set.has(word) || (word.endsWith("s") && set.has(word.slice(0, -1)))
  );
}

/** Whether a field's name marks it as a password, a key, a token or the like. */
function isSecretName(name: string): boolean {
  return (
    hasWord(wordsOf(name), SECRET_WORDS) ||
    SECRET_COMPOUND.test(name.toLowerCase().replace(/[^a-z0-9]/g, ""))
  );
}

/**
 * Whether a field's name marks it as an email address, by its words:
 * `email`, `contactEmail`, `e_mail`, `e-mail`, `workEmails`. People's email
 * addresses are never sent, wherever they appear: on a user, inside a group,
 * on a related entry.
 */
function isEmailName(name: string): boolean {
  const words = wordsOf(name);
  return words.some(
    (word, at) =>
      word === "email" ||
      word === "emails" ||
      (word === "e" && /^mails?$/.test(words[at + 1] ?? ""))
  );
}

/** What the site's rules say about one collection, read before a run gathers. */
export interface CollectionRules {
  /** The owner's never-send paths for this collection, lowered and dotted. */
  readonly listed: ReadonlySet<string>;
  /**
   * The paths, lowered and dotted, of fields held back by their type
   * (password, email) or because what is in them can't be judged.
   */
  readonly heldBackPaths: ReadonlySet<string>;
  /** Whether the collection holds form submissions: nothing of it is sent. */
  readonly holdsSubmissions: boolean;
}

/**
 * The rules for `collection` from the owner's list and what the site says
 * of the collection: the fields held back by their type, and whether it
 * holds what visitors sent through forms.
 */
export function rulesFor(
  collection: string,
  neverSend: readonly NeverSendField[],
  facts: {
    readonly heldBackPaths: ReadonlySet<string>;
    readonly holdsSubmissions: boolean;
  }
): CollectionRules {
  const lowered = collection.toLowerCase();
  return {
    listed: new Set(
      neverSend
        .filter(each => each.collection.toLowerCase() === lowered)
        .map(each => each.field.toLowerCase())
    ),
    heldBackPaths: new Set(
      [...facts.heldBackPaths].map(path => path.toLowerCase())
    ),
    holdsSubmissions: facts.holdsSubmissions,
  };
}

/**
 * Whether a field at `path` (its names from the top, with no list indexes)
 * is one the site never sends: a secret or email-like name, a field held
 * back by its type, or one on the owner's list.
 */
function heldBack(path: readonly string[], rules: CollectionRules): boolean {
  const name = path.at(-1) ?? "";
  const dotted = path.join(".").toLowerCase();
  return (
    isSecretName(name) ||
    isEmailName(name) ||
    rules.heldBackPaths.has(dotted) ||
    rules.listed.has(dotted)
  );
}

/**
 * Which of a task's declared fields may be sent, and which the site never
 * sends, decided by name and path before the entry is read. The entry is
 * read whole, as its caller may read it, and a field left out here goes no
 * further than that read; a collection of form submissions sends nothing at
 * all, and isn't read when nothing of it may be sent.
 */
export function declaredFieldsToSend(
  reads: readonly string[],
  rules: CollectionRules
): { send: string[]; leftOut: string[] } {
  const send: string[] = [];
  const leftOut: string[] = [];
  for (const field of new Set(reads)) {
    const never = rules.holdsSubmissions || heldBack([field], rules);
    (never ? leftOut : send).push(field);
  }
  return { send, leftOut };
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  if (typeof value !== "object" || value === null) return false;
  const prototype: unknown = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
}

/** An email address, written alone. */
const EMAIL_ADDRESS = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

/**
 * Whether a value is an email address, or a list of nothing but email
 * addresses (chips of them): held back whatever the field's name, since an
 * address says who someone is wherever it is kept.
 */
function isEmailValue(value: unknown): boolean {
  if (typeof value === "string") return EMAIL_ADDRESS.test(value.trim());
  return (
    Array.isArray(value) &&
    value.length > 0 &&
    value.every(
      (item: unknown) =>
        typeof item === "string" && EMAIL_ADDRESS.test(item.trim())
    )
  );
}

/**
 * Whether a value is plain data a request can carry: text, a number, a
 * boolean, null, a date, a list or a plain object. Anything else (a class
 * instance, a map, a function) says nothing a model should be sent as it
 * is, and is left out rather than guessed at.
 */
function isPlainData(value: unknown): boolean {
  return (
    value === null ||
    ["string", "number", "boolean"].includes(typeof value) ||
    value instanceof Date ||
    Array.isArray(value) ||
    isPlainObject(value)
  );
}

/** Whether a value at `path` is left out, by its path or by what it is. */
function leftOutAt(
  path: readonly string[],
  value: unknown,
  rules: CollectionRules
): boolean {
  return heldBack(path, rules) || isEmailValue(value) || !isPlainData(value);
}

/**
 * `value` with every part the site never sends left out, at any depth, and
 * where each was (`entry.profile.contactEmail`); `path` holds the names
 * above it. A list's items are walked under the list's own name, so a rule
 * for a field of a repeater holds for every item. A date goes as its ISO
 * text, as JSON writes it, not as an empty object.
 */
export function withoutHeldBack(
  value: unknown,
  path: readonly string[],
  rules: CollectionRules,
  shown: string
): { value: unknown; leftOut: string[] } {
  // The value itself is judged too, not only what it holds: a caller may
  // hand a bare value (a task's input that is one email address, say), and
  // a check left to each caller is one a caller can miss. Values walked from
  // inside an object or a list were judged already and always pass here.
  if (value !== undefined && (isEmailValue(value) || !isPlainData(value))) {
    return { value: undefined, leftOut: [shown] };
  }
  if (value instanceof Date) return { value: value.toISOString(), leftOut: [] };
  if (Array.isArray(value)) {
    const leftOut: string[] = [];
    const items: unknown[] = [];
    value.forEach((item: unknown, index) => {
      if (isEmailValue(item) || !isPlainData(item)) {
        leftOut.push(`${shown}.${index}`);
        return;
      }
      const walked = withoutHeldBack(item, path, rules, `${shown}.${index}`);
      items.push(walked.value);
      leftOut.push(...walked.leftOut);
    });
    return { value: items, leftOut };
  }
  if (!isPlainObject(value)) return { value, leftOut: [] };
  const kept: Record<string, unknown> = {};
  const leftOut: string[] = [];
  for (const [key, inner] of Object.entries(value)) {
    const at = [...path, key];
    if (leftOutAt(at, inner, rules)) {
      leftOut.push(`${shown}.${key}`);
      continue;
    }
    const walked = withoutHeldBack(inner, at, rules, `${shown}.${key}`);
    kept[key] = walked.value;
    leftOut.push(...walked.leftOut);
  }
  return { value: kept, leftOut };
}

/**
 * The value of one declared top-level field, as `withoutHeldBack` walks a
 * field inside one: left out whole when it is an email address or not plain
 * data.
 */
export function fieldToSend(
  field: string,
  value: unknown,
  rules: CollectionRules
): { value: unknown; leftOut: string[]; sent: boolean } {
  if (leftOutAt([field], value, rules)) {
    return { value: undefined, leftOut: [`entry.${field}`], sent: false };
  }
  return {
    ...withoutHeldBack(value, [field], rules, `entry.${field}`),
    sent: true,
  };
}
