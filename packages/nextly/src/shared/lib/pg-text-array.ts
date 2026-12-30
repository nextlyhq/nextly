/**
 * A PostgreSQL `text[]` read from the literal it is written as.
 *
 * @module shared/lib/pg-text-array
 */

/**
 * The texts of a PostgreSQL array literal (`{a,"b c"}`), or null for a value that is none.
 *
 * Two readers meet the literal as a string: the introspection, whose `array_agg` of column names
 * carries no parser the `pg` driver knows, and a field group's text list that an earlier save left
 * in a text column in this form. Spread as it stands, the string gives one entry per character.
 *
 * An array is still accepted, because a driver or a double may hand one over already parsed.
 *
 * The literal's own rules: members are comma-separated, and a member is
 * double-quoted when it contains a comma, a brace, whitespace or a quote,
 * with backslash escapes inside the quotes. An unquoted `NULL` reads as that
 * word: neither a column name nor an item of a text list is ever null.
 */
export function parsePgTextArray(value: unknown): string[] | null {
  if (Array.isArray(value)) return value.map(String);
  if (typeof value !== "string") return null;
  const body = value.trim();
  if (!body.startsWith("{") || !body.endsWith("}")) return null;
  const inner = body.slice(1, -1);
  return inner === "" ? [] : splitPgArrayMembers(inner);
}

/**
 * The members of an array literal's body, split at commas outside double
 * quotes, with the quotes removed and backslash escapes applied.
 */
function splitPgArrayMembers(inner: string): string[] {
  const out: string[] = [];
  let current = "";
  let quoted = false;
  let escaped = false;
  for (const ch of inner) {
    if (escaped) {
      current += ch;
      escaped = false;
    } else if (ch === "\\") {
      escaped = true;
    } else if (ch === '"') {
      quoted = !quoted;
    } else if (ch === "," && !quoted) {
      out.push(current);
      current = "";
    } else {
      current += ch;
    }
  }
  out.push(current);
  return out;
}
