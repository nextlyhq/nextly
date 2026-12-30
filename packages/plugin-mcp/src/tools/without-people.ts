/**
 * What the review tools tell an AI app of the people and roles a document's
 * review names: that there is one, and whether it is a person or a role, and
 * never which. An app is let into content, and who works on a site isn't
 * content.
 *
 * The service answers with who a part is assigned to, whom it waits for, who
 * moved it and who approved it, each under a key of its own, wherever in the
 * answer it stands. What people wrote, such as a comment, is left as it is.
 *
 * @module tools/without-people
 */

/** The keys an answer names a person or a role under. */
const WHO: ReadonlySet<string> = new Set([
  "actor",
  "assignee",
  "by",
  "enteredBy",
  "reviewer",
  "waitingFor",
]);

/** A plain object, as an answer nests its data; a date isn't one. */
function isPlain(value: unknown): value is Record<string, unknown> {
  if (typeof value !== "object" || value === null) return false;
  const prototype: unknown = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
}

/** `who`, told by its kind alone; nothing of a bare id. */
function kindOf(who: unknown): { kind: unknown } | null | undefined {
  if (who === null) return null;
  return isPlain(who) && "kind" in who ? { kind: who.kind } : undefined;
}

/** `value` with everybody it names told by their kind alone. */
function strip(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(strip);
  if (!isPlain(value)) return value;
  return Object.fromEntries(
    Object.entries(value).flatMap(([key, each]) => {
      if (!WHO.has(key)) return [[key, strip(each)]];
      const kind = kindOf(each);
      return kind === undefined ? [] : [[key, kind]];
    })
  );
}

/** The data of an answer, as an AI app is given it. */
export function withoutPeople(
  data: Record<string, unknown>
): Record<string, unknown> {
  return strip(data) as Record<string, unknown>;
}
