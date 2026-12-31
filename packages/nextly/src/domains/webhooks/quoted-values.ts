/**
 * Known values taken out of text somebody else wrote.
 *
 * The writer of a reply chooses how it writes what it quotes: as it is, inside
 * a JSON string, inside an address, on a page, or one of those inside another.
 * So the text is not searched for a list of spellings. It is read as written,
 * and again with its escapes undone, one layer at a time, and each value is
 * looked for in every reading. What a reading finds is taken out of the text
 * as written, so the rest of it stays exactly as it came.
 *
 * Every match is found before anything is taken out, and matches that overlap
 * go as one: no order of the values can leave a part of one behind.
 *
 * The text is untrusted. Each layer is one pass over it, their number is fixed,
 * and a text that has more is not kept at all.
 *
 * @module domains/webhooks/quoted-values
 */

/** Values to look for, and what stands in the text where one was. */
export interface QuotedValues {
  values: readonly string[];
  by: string;
}

/**
 * Characters a part of a value needs before it is taken out on its own. A key
 * is long; a shorter part (`in`, `v2`) is no secret, and taking it out would
 * garble unrelated words in the text.
 */
export const KEY_PART_MIN_LENGTH = 8;

/** How many layers of escapes are undone. A reply holds one, or two where it quotes another. */
const MAX_LAYERS = 6;

/**
 * One escape: a JSON or JavaScript string's, a percent-encoded byte or run of
 * bytes, or a character reference. Each alternative is told by its first
 * character and none can match the same text two ways, so a pass is linear.
 */
const ESCAPE =
  /\\(?:u([0-9a-f]{4})|x([0-9a-f]{2})|(["'\\/bfnrt]))|%([0-7][0-9a-f])|((?:%[89a-f][0-9a-f])+)|&(?:#x([0-9a-f]{1,6})|#([0-9]{1,7})|(amp|lt|gt|quot|apos));/gi;

/** A string's escapes that are not the character itself. */
const CONTROL: Readonly<Record<string, string>> = {
  b: "\b",
  f: "\f",
  n: "\n",
  r: "\r",
  t: "\t",
};

/** The character references that have a name in every page. */
const NAMED: Readonly<Record<string, string>> = {
  amp: "&",
  lt: "<",
  gt: ">",
  quot: '"',
  apos: "'",
};

/** The highest code point there is. */
const LAST_CODE_POINT = 0x10ffff;

function characterAt(code: number): string {
  return code <= LAST_CODE_POINT ? String.fromCodePoint(code) : "";
}

/** A run of percent-encoded bytes as UTF-8, or byte by byte where it is not. */
function percentRun(run: string): string {
  try {
    return decodeURIComponent(run);
  } catch {
    return run.replace(/%(..)/g, (_, byte: string) =>
      String.fromCharCode(parseInt(byte, 16))
    );
  }
}

/** What one match of `ESCAPE` stands for. */
function unescaped(match: RegExpMatchArray): string {
  const [, unit, byte, letter, ascii, run, hex, decimal, name] = match;
  const code = unit ?? byte ?? ascii ?? hex;
  if (code !== undefined) return characterAt(parseInt(code, 16));
  if (decimal !== undefined) return characterAt(parseInt(decimal, 10));
  if (letter !== undefined) return CONTROL[letter.toLowerCase()] ?? letter;
  if (run !== undefined) return percentRun(run);
  return NAMED[(name ?? "").toLowerCase()] ?? "";
}

/**
 * A reading of the text: its characters, and for each where what it was read
 * from starts and ends in the text as written. Characters read from one escape
 * all point at the whole of it, so taking one out takes the escape.
 */
interface Reading {
  text: string;
  starts: readonly number[];
  ends: readonly number[];
}

/** The text as written, each character standing for itself. */
function asWritten(text: string): Reading {
  const starts = Array.from({ length: text.length }, (_, at) => at);
  return { text, starts, ends: starts.map(at => at + 1) };
}

/** `reading` with one layer of escapes undone, or undefined where it has none. */
function nextReading(reading: Reading): Reading | undefined {
  const parts: string[] = [];
  const starts: number[] = [];
  const ends: number[] = [];
  const keep = (from: number, to: number): void => {
    parts.push(reading.text.slice(from, to));
    for (let at = from; at < to; at += 1) {
      starts.push(reading.starts[at]);
      ends.push(reading.ends[at]);
    }
  };
  let from = 0;
  for (const match of reading.text.matchAll(ESCAPE)) {
    const to = match.index + match[0].length;
    keep(from, match.index);
    const read = unescaped(match);
    parts.push(read);
    for (let unit = 0; unit < read.length; unit += 1) {
      starts.push(reading.starts[match.index]);
      ends.push(reading.ends[to - 1]);
    }
    from = to;
  }
  if (from === 0) return undefined;
  keep(from, reading.text.length);
  return { text: parts.join(""), starts, ends };
}

/** Every reading of `text`, as written first; undefined where it has more layers than are read. */
function readingsOf(text: string): Reading[] | undefined {
  const readings = [asWritten(text)];
  for (let layer = 0; layer <= MAX_LAYERS; layer += 1) {
    const next = nextReading(readings[readings.length - 1]);
    if (next === undefined) return readings;
    readings.push(next);
  }
  return undefined;
}

/** A stretch of the text as written to take out: from `start` up to `end`. */
interface Found {
  start: number;
  end: number;
  /** The place in `kinds` of the values it was found by. */
  kind: number;
}

/** Every place `value` stands in `reading`, those that overlap each other included. */
function placesOf(value: string, reading: Reading, kind: number): Found[] {
  const found: Found[] = [];
  for (
    let at = reading.text.indexOf(value);
    at !== -1;
    at = reading.text.indexOf(value, at + 1)
  ) {
    found.push({
      start: reading.starts[at],
      end: reading.ends[at + value.length - 1],
      kind,
    });
  }
  return found;
}

/** `found` with those that overlap joined, each joined one of the first kind in it. */
function joined(found: readonly Found[]): Found[] {
  const out: Found[] = [];
  for (const each of [...found].sort((a, b) => a.start - b.start)) {
    const last = out[out.length - 1];
    if (last === undefined || each.start >= last.end) {
      out.push({ ...each });
      continue;
    }
    last.end = Math.max(last.end, each.end);
    last.kind = Math.min(last.kind, each.kind);
  }
  return out;
}

/**
 * `value`, and as it reads once every escape in it is undone, as a reading of the text undoes them,
 * where that is still long enough to be told from an ordinary word.
 */
function readingsOfValue(value: string): string[] {
  const readings = readingsOf(value) ?? [];
  const last = readings[readings.length - 1]?.text ?? "";
  return last.length < KEY_PART_MIN_LENGTH ? [value] : [value, last];
}

/**
 * `text` with each of the values of `kinds` replaced, however the text writes
 * it. Where values of two kinds overlap, the earlier kind's stand-in is used.
 * Undefined where the text has more layers of escapes than are read, so what
 * it holds cannot be told: the caller keeps nothing of it.
 */
export function withoutQuotedValues(
  text: string,
  kinds: readonly QuotedValues[]
): string | undefined {
  const readings = readingsOf(text);
  if (readings === undefined) return undefined;
  const found = kinds.flatMap(({ values }, kind) => {
    const sought = new Set(
      values.flatMap(readingsOfValue).filter(value => value !== "")
    );
    return [...sought].flatMap(value =>
      readings.flatMap(reading => placesOf(value, reading, kind))
    );
  });
  const parts: string[] = [];
  let from = 0;
  for (const { start, end, kind } of joined(found)) {
    parts.push(text.slice(from, start), kinds[kind].by);
    from = end;
  }
  parts.push(text.slice(from));
  return parts.join("");
}
