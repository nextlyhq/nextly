/**
 * A PostgreSQL `text[]` read from the literal it is written as.
 *
 * @module shared/lib/pg-text-array
 */

/** The members of a literal's body: each in double quotes with its escapes, or bare. */
const MEMBERS = /"(?:[^"\\]|\\[\s\S])*"|[^",]+/g;

const quoted = (item: string) => `"${item.replace(/["\\]/g, "\\$&")}"`;

/**
 * How a list of texts is written as a literal: the `pg` driver quotes every member, PostgreSQL
 * itself those that are empty, read as NULL, or hold a comma, a brace, a quote, a backslash or one
 * of its six spaces. Any other space, a no-break one say, it leaves bare.
 */
const WRITERS: readonly ((item: string) => string)[] = [
  quoted,
  item =>
    item === "" || /^null$/i.test(item) || /[ \t\n\r\v\f{}",\\]/.test(item)
      ? quoted(item)
      : item,
];

/**
 * The texts of a PostgreSQL array literal (`{a,"b c"}`), or null for a value that is none.
 *
 * Two readers meet the literal as a string: the introspection, whose `array_agg` of column names
 * carries no parser the `pg` driver knows, and a field group's text list that an earlier save left
 * in a text column in this form. Spread as it stands, the string gives one entry per character.
 *
 * A text is a literal only where one of its writers writes the texts read from it as that very
 * text again. Any other text in braces (`{"a":1}`, `{"a", "b"}`) is one somebody typed. A bare
 * `NULL` reads as that word: neither a column name nor an item of a text list is ever null.
 *
 * An array is still accepted, because a driver or a double may hand one over already parsed.
 */
export function parsePgTextArray(value: unknown): string[] | null {
  if (Array.isArray(value)) return value.map(String);
  if (typeof value !== "string" || !/^\{[\s\S]*\}$/.test(value)) return null;
  const members = value.slice(1, -1).match(MEMBERS) ?? [];
  const items = members.map(member =>
    member.startsWith('"')
      ? member.slice(1, -1).replace(/\\([\s\S])/g, "$1")
      : member
  );
  const written = WRITERS.some(
    write =>
      value ===
      `{${items.map((item, at) => (members[at] === "NULL" ? "NULL" : write(item))).join(",")}}`
  );
  return written ? items : null;
}
