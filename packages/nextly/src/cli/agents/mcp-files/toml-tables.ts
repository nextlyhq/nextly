/**
 * Just enough of TOML to find a file's tables and change Nextly's own, leaving every other byte of
 * the file as it was. Core carries no TOML library, and Nextly needs none: it edits only the
 * tables it writes, and leaves a file alone wherever the person's own layout could hide Nextly's
 * entry from this reading.
 *
 * A file is read line by line into the lines before its first table and its tables, each a header
 * line and the lines up to the next header. A header is a line that starts with `[` outside a
 * string; strings, including multi-line ones, are followed across lines so a line inside one is
 * never taken for a header or a key.
 *
 * @module cli/agents/mcp-files/toml-tables
 * @experimental
 */

/** One table: its header's line, its key path, and its lines after the header. */
export interface TomlTable {
  readonly path: readonly string[];
  /** Whether it is an array of tables (`[[…]]`). */
  readonly array: boolean;
  readonly header: string;
  readonly body: string[];
}

/** A file as tables: the lines before the first table, then each table in order. */
export interface TomlFile {
  readonly preamble: string[];
  readonly tables: TomlTable[];
  /** The line ending the file uses, kept when it is written back. */
  readonly eol: "\n" | "\r\n";
}

/** Where a scan stands at the end of a line: in a multi-line string or not. */
type Carry = "none" | '"""' | "'''";

/** What opens a string or a comment, outside any string. */
const OPENING = /#|"""|'''|"|'/g;

/**
 * Where `quote`, opened before `from`, closes in `line`: the index after it, or -1 where it stays
 * open. A basic string's backslash escapes the next character; a literal string has no escapes.
 */
function closeOf(line: string, from: number, quote: string): number {
  if (quote.startsWith("'")) {
    const end = line.indexOf(quote, from);
    return end === -1 ? -1 : end + quote.length;
  }
  for (let i = from; i < line.length; i++) {
    if (line[i] === "\\") i += 1;
    else if (line.startsWith(quote, i)) return i + quote.length;
  }
  return -1;
}

/** Where a scan stands after the next string opened outside any string at `at`. */
type Step =
  | { readonly state: Carry; readonly at: number }
  | { readonly state: "end" };

/**
 * The next step of a scan outside any string, from `at`: the multi-line string that opens there,
 * past a one-line string that closes on the line, or the end of what the line holds of strings.
 */
function stepFrom(line: string, at: number): Step {
  OPENING.lastIndex = at;
  const open = OPENING.exec(line);
  const token = open?.[0];
  // The rest of the line is a comment, or holds no string.
  if (open === null || token === undefined || token === "#") {
    return { state: "end" };
  }
  const after = open.index + token.length;
  if (token === '"""' || token === "'''") return { state: token, at: after };
  // A one-line string that never closes ends with its line.
  const closed = closeOf(line, after, token);
  return closed === -1 ? { state: "end" } : { state: "none", at: closed };
}

/** Where a scan of `line` that began in `carry` ends: inside a multi-line string, or not. */
function carryAfter(line: string, carry: Carry): Carry {
  let state: Carry = carry;
  let at = 0;
  for (;;) {
    if (state === "none") {
      const step = stepFrom(line, at);
      if (step.state === "end") return "none";
      ({ state, at } = step);
      continue;
    }
    const end = closeOf(line, at, state);
    if (end === -1) return state;
    state = "none";
    at = end;
  }
}

/** One part of a header's key path: a quoted key or a bare one, with the space around it. */
const KEY_PART = /\s*(?:"((?:[^"\\]|\\.)*)"|'([^']*)'|([A-Za-z0-9_-]+))\s*/y;

/** The dotted key path starting at `at` in `text`, and where it ends, or undefined. */
function keyPathAt(
  text: string,
  at: number
): { readonly path: string[]; readonly end: number } | undefined {
  const path: string[] = [];
  let from = at;
  for (;;) {
    KEY_PART.lastIndex = from;
    const part = KEY_PART.exec(text);
    if (part === null) return undefined;
    path.push(part[1] ?? part[2] ?? part[3] ?? "");
    from = KEY_PART.lastIndex;
    if (text[from] !== ".") return { path, end: from };
    from += 1;
  }
}

/**
 * The key path a header names (`[mcp_servers."nextly"]` → `["mcp_servers", "nextly"]`), and
 * whether it is an array of tables, or undefined where the header can't be read as one.
 */
function headerPath(
  line: string
): { readonly path: string[]; readonly array: boolean } | undefined {
  const trimmed = line.trimStart();
  const array = trimmed.startsWith("[[");
  const keys = keyPathAt(trimmed, array ? 2 : 1);
  const close = array ? "]]" : "]";
  if (keys === undefined || !trimmed.startsWith(close, keys.end)) {
    return undefined;
  }
  const rest = trimmed.slice(keys.end + close.length).trim();
  return rest === "" || rest.startsWith("#")
    ? { path: keys.path, array }
    : undefined;
}

/** `text` read as tables, or undefined where a header can't be read. */
export function readTomlFile(text: string): TomlFile | undefined {
  const eol = text.includes("\r\n") ? "\r\n" : "\n";
  const lines = text.split(/\r?\n/);
  // A final newline leaves an empty last line, which writing back restores.
  if (lines[lines.length - 1] === "") lines.pop();
  const preamble: string[] = [];
  const tables: TomlTable[] = [];
  let carry: Carry = "none";
  for (const line of lines) {
    // A header starts its line outside any string; a line inside one is never taken for it.
    if (carry === "none" && line.trimStart().startsWith("[")) {
      const header = headerPath(line);
      if (header === undefined) return undefined;
      tables.push({ ...header, header: line, body: [] });
    } else {
      (tables[tables.length - 1]?.body ?? preamble).push(line);
    }
    carry = carryAfter(line, carry);
  }
  // A file ending inside a multi-line string is not one this reading can trust.
  if (carry !== "none") return undefined;
  return { preamble, tables, eol };
}

/** `file` as text, ending with its line ending. */
export function tomlFileText(file: TomlFile): string {
  const lines = [
    ...file.preamble,
    ...file.tables.flatMap(table => [table.header, ...table.body]),
  ];
  return lines.length === 0 ? "" : `${lines.join(file.eol)}${file.eol}`;
}

/** Whether `path` is `[mcp_servers, nextly, …]`-shaped: starts with `prefix`, key for key. */
export function pathStartsWith(
  path: readonly string[],
  prefix: readonly string[]
): boolean {
  return prefix.every((key, i) => path[i] === key);
}

/** A TOML string holding `value`: a basic string, escaped as JSON escapes it, which TOML reads alike. */
export function tomlString(value: string): string {
  return JSON.stringify(value);
}

/** A key as a header or a key line writes it: bare where TOML allows, quoted otherwise. */
export function tomlKey(key: string): string {
  return /^[A-Za-z0-9_-]+$/.test(key) ? key : tomlString(key);
}

/**
 * The strings a one-line TOML array of strings holds (`["--no", 'nextly']`), or undefined where
 * the value is anything else: another type, a nested array, or an array that goes on past the line.
 */
export function stringArrayValue(value: string): string[] | undefined {
  const text = value.trim();
  if (!text.startsWith("[") || !text.endsWith("]")) return undefined;
  const items: string[] = [];
  let i = 1;
  let expectItem = true;
  while (i < text.length - 1) {
    const char = text[i] ?? "";
    if (char.trim() === "") {
      i += 1;
      continue;
    }
    if (char === "," && !expectItem) {
      expectItem = true;
      i += 1;
      continue;
    }
    if (!expectItem) return undefined;
    const read = stringValueAt(text, i);
    if (read === undefined) return undefined;
    items.push(read.value);
    i = read.end;
    expectItem = false;
  }
  return items;
}

/** A one-line basic string, and a one-line literal string, read where they start. */
const BASIC_STRING = /"(?:[^"\\]|\\.)*"/y;
const LITERAL_STRING = /'([^']*)'/y;

/** The value of the basic string `quoted`, its escapes read as JSON reads them, or undefined. */
function basicValue(quoted: string): string | undefined {
  try {
    const value: unknown = JSON.parse(quoted);
    return typeof value === "string" ? value : undefined;
  } catch {
    return undefined;
  }
}

/** The one-line string starting at `start` in `text`, and where it ends, or undefined. */
function stringValueAt(
  text: string,
  start: number
): { value: string; end: number } | undefined {
  // A multi-line string is never one Nextly reads on its line.
  if (text.startsWith('"""', start) || text.startsWith("'''", start)) {
    return undefined;
  }
  BASIC_STRING.lastIndex = start;
  const basic = BASIC_STRING.exec(text);
  if (basic !== null) {
    const value = basicValue(basic[0]);
    return value === undefined
      ? undefined
      : { value, end: BASIC_STRING.lastIndex };
  }
  LITERAL_STRING.lastIndex = start;
  const literal = LITERAL_STRING.exec(text);
  return literal === null
    ? undefined
    : { value: literal[1] ?? "", end: LITERAL_STRING.lastIndex };
}

/** The value of a one-line string (`"npx"` or `'npx'`), or undefined for anything else. */
export function stringValue(value: string): string | undefined {
  const text = value.trim();
  const read = stringValueAt(text, 0);
  return read !== undefined && read.end === text.length
    ? read.value
    : undefined;
}

/**
 * A key line (`key = value # comment`) split into its key and value, without the comment, or
 * undefined for a line that is blank, a comment, or not one key.
 */
export function keyLine(
  line: string
): { readonly key: string; readonly value: string } | undefined {
  const match = /^\s*([A-Za-z0-9_-]+|"[^"]*"|'[^']*')\s*=\s*(.*)$/.exec(line);
  if (match === null) return undefined;
  const rawKey = match[1] ?? "";
  const key = /^["']/.test(rawKey) ? rawKey.slice(1, -1) : rawKey;
  return { key, value: withoutComment(match[2] ?? "") };
}

/** `value` without a trailing comment outside its strings. */
function withoutComment(value: string): string {
  let state: "none" | '"' | "'" = "none";
  for (let i = 0; i < value.length; i++) {
    const char = value[i];
    if (state === "none") {
      if (char === "#") return value.slice(0, i).trimEnd();
      if (char === '"' || char === "'") state = char;
      continue;
    }
    if (state === '"' && char === "\\") {
      i += 1;
      continue;
    }
    if (char === state) state = "none";
  }
  return value.trimEnd();
}

/** Whether `line` is blank or only a comment. */
export function isBlankOrComment(line: string): boolean {
  const trimmed = line.trim();
  return trimmed === "" || trimmed.startsWith("#");
}

/** One key of a dotted key path: bare, or quoted either way. */
const ONE_KEY = String.raw`(?:[A-Za-z0-9_-]+|"(?:[^"\\]|\\.)*"|'[^']*')`;

/** A dotted key path, its parts joined by dots with any space around them. */
const KEY_PATH = String.raw`${ONE_KEY}(?:\s*\.\s*${ONE_KEY})*`;

/** The key path a line starts with: a header's, or a key line's before its `=`. */
const LINE_KEYS = new RegExp(
  String.raw`^\s*(?:\[\[?\s*(${KEY_PATH})\s*\]|(${KEY_PATH})\s*=)`
);

/**
 * Whether a line that starts outside any string names a key in double quotes written with an
 * escape: in a header, or before a key line's `=`. A line that names no key (a value running on
 * from the line before, an array's next element) is not one, whatever strings it holds.
 */
function namesEscapedKey(line: string): boolean {
  const match = LINE_KEYS.exec(line);
  const keys = match?.[1] ?? match?.[2];
  const quoted = keys?.match(/"(?:[^"\\]|\\.)*"/g) ?? [];
  return quoted.some(key => key.includes("\\"));
}

/**
 * Whether any key in `file`, a table's or a line's, is a quoted key written with an escape
 * (`[mcp_servers."\u006eextly"]`, `"comm\u0061nd" = …`). Such a key names what its escapes spell,
 * which matching keys by their text would miss, then add the same key again and break the file;
 * so a file with one is left alone. Lines inside multi-line strings are not keys.
 */
export function hasEscapedKey(file: TomlFile): boolean {
  if (file.tables.some(table => namesEscapedKey(table.header))) return true;
  return [file.preamble, ...file.tables.map(table => table.body)].some(
    lines => {
      let carry: Carry = "none";
      return lines.some(line => {
        const escaped = carry === "none" && namesEscapedKey(line);
        carry = carryAfter(line, carry);
        return escaped;
      });
    }
  );
}

/**
 * The key lines of a table's `body`, one for each line: its key and value where the line starts
 * outside any string, and undefined for every other line, so a line inside a multi-line string
 * (an `env` value, say) is never read, or changed, as a key.
 */
export function keyLines(
  body: readonly string[]
): ({ readonly key: string; readonly value: string } | undefined)[] {
  let carry: Carry = "none";
  return body.map(line => {
    const read = carry === "none" ? keyLine(line) : undefined;
    carry = carryAfter(line, carry);
    return read;
  });
}
