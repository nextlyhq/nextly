import { z } from "zod";

/** One field the site's owner never sends to a model: a collection's field, by name. */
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
      field: z.string().trim().min(1).max(100),
    })
  )
  .max(MAX_FIELDS);

/**
 * Names that mark a password, a key or a token, matched on the name lowered
 * with everything but letters and digits removed, so `apiKey`, `api_key` and
 * `API-KEY` are one name. Deliberately wide: a field wrongly held back costs
 * a task some context, one wrongly sent can't be taken back.
 */
const SECRET_NAME =
  /pass(word|wd|phrase)|secret|token|apikey|accesskey|privatekey|credential/;

/** Whether a field's name marks it as a password, a key or a token. */
function isSecretName(name: string): boolean {
  return SECRET_NAME.test(name.toLowerCase().replace(/[^a-z0-9]/g, ""));
}

/**
 * The collection core keeps people's accounts in, whose `email` field is
 * never sent. Excluded by name until fields can be marked personal.
 */
export const USERS_COLLECTION = "users";

/**
 * Whether a collection holds form submissions, whose every field is never
 * sent: the form builder's `form-submissions`, under any slug a site gives
 * it, and the collections it keeps beside it. Excluded by name until fields
 * can be marked personal.
 */
function holdsSubmissions(collection: string): boolean {
  return collection.toLowerCase().includes("submission");
}

/** What the site's rules know of one collection, read before a run gathers. */
export interface CollectionRules {
  /** The owner's never-send list. */
  readonly neverSend: readonly NeverSendField[];
  /** The collection's fields of the password type, as its code declares them. */
  readonly passwordFields: ReadonlySet<string>;
}

/**
 * Which of a task's declared fields of `collection` may be sent, and which
 * the site never sends. Decided by name before the entry is read, so a field
 * left out is never even read into the run.
 */
export function declaredFieldsToSend(
  collection: string,
  reads: readonly string[],
  rules: CollectionRules
): { send: string[]; leftOut: string[] } {
  const listed = new Set(
    rules.neverSend
      .filter(each => each.collection === collection)
      .map(each => each.field)
  );
  const send: string[] = [];
  const leftOut: string[] = [];
  for (const field of new Set(reads)) {
    const never =
      holdsSubmissions(collection) ||
      (collection === USERS_COLLECTION && field === "email") ||
      rules.passwordFields.has(field) ||
      isSecretName(field) ||
      listed.has(field);
    (never ? leftOut : send).push(field);
  }
  return { send, leftOut };
}

/**
 * `value` with every key whose name marks a password, a key or a token left
 * out, at any depth, and where each was (`input.profile.apiKey`). A field the
 * task declares may be a group whose parts are secrets, and a run's input is
 * the caller's, so both are walked before anything is sent.
 */
export function withoutSecrets(
  value: unknown,
  path: string
): { value: unknown; leftOut: string[] } {
  if (Array.isArray(value)) {
    const leftOut: string[] = [];
    const items = value.map((item: unknown, index) => {
      const walked = withoutSecrets(item, `${path}.${index}`);
      leftOut.push(...walked.leftOut);
      return walked.value;
    });
    return { value: items, leftOut };
  }
  if (typeof value !== "object" || value === null) {
    return { value, leftOut: [] };
  }
  const kept: Record<string, unknown> = {};
  const leftOut: string[] = [];
  for (const [key, inner] of Object.entries(value)) {
    if (isSecretName(key)) {
      leftOut.push(`${path}.${key}`);
      continue;
    }
    const walked = withoutSecrets(inner, `${path}.${key}`);
    kept[key] = walked.value;
    leftOut.push(...walked.leftOut);
  }
  return { value: kept, leftOut };
}
