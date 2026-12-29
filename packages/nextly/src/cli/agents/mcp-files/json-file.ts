/**
 * Reading and writing a coding tool's JSON settings file without losing what the person put in it.
 *
 * A file is read only as plain JSON holding one object. Anything else (comments, a trailing comma,
 * an array at the top) is reported as unreadable and the file is never written: writing it back
 * from a parse that dropped its comments would lose the person's own text. The written file keeps
 * every key in its order, in the indentation the file already used, and ends with a newline.
 *
 * @module cli/agents/mcp-files/json-file
 * @experimental
 */

/** What a JSON settings file holds, as Nextly can edit it. */
export type JsonObjectFile =
  | { readonly kind: "absent" }
  | {
      readonly kind: "object";
      readonly value: Record<string, unknown>;
      /** The indentation of the file's own lines, for writing it back alike. */
      readonly indent: string;
    }
  | { readonly kind: "unreadable"; readonly reason: string };

/** The indentation a new file is written with. */
const DEFAULT_INDENT = "  ";

/** The indentation of `text`'s first indented line, or two spaces where it has none. */
function indentOf(text: string): string {
  const match = /^([ \t]+)\S/m.exec(text);
  return match?.[1] ?? DEFAULT_INDENT;
}

/** Whether `value` is a plain JSON object (not an array, not null). */
export function isJsonObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * The file `text` holds, as Nextly can edit it: absent (no file), one object, or unreadable with a
 * reason a person can act on.
 */
export function readJsonObjectFile(text: string | undefined): JsonObjectFile {
  if (text === undefined) return { kind: "absent" };
  if (text.trim() === "")
    return { kind: "object", value: {}, indent: DEFAULT_INDENT };
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    return {
      kind: "unreadable",
      reason:
        "it is not plain JSON (it may hold comments or a trailing comma), so Nextly can't change it without losing what you wrote",
    };
  }
  if (!isJsonObject(parsed)) {
    return {
      kind: "unreadable",
      reason: "it holds no JSON object at the top",
    };
  }
  return { kind: "object", value: parsed, indent: indentOf(text) };
}

/** `value` as the file's text: indented as `indent`, with a newline at the end. */
export function jsonFileText(
  value: Record<string, unknown>,
  indent: string = DEFAULT_INDENT
): string {
  return `${JSON.stringify(value, null, indent)}\n`;
}
