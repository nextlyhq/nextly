/**
 * Which characters a text column's character set has.
 *
 * PostgreSQL and SQLite store text as UTF-8, which has every character. A MySQL column has its own
 * character set, which an older database or an explicit connection setting can make narrower:
 * `utf8mb3` has no character past U+FFFF (an emoji), `latin1` has about two hundred. How many bytes
 * a value takes in a set is a different question, answered once for MySQL's `text` columns by
 * `byteLengthIn` (`domains/schema/value-conversion/value-readings.ts`).
 */

/** A character set, as a "can it store this character" check reads it. */
export interface CharacterSet {
  /** The set's name, as a message shows it and as `byteLengthIn` takes it. */
  readonly name: string;
  /** Whether Nextly knows this set's characters, or only that it keeps ASCII. */
  readonly known: boolean;
  /** Whether the set has the character at `codePoint`. */
  has(codePoint: number): boolean;
}

/** UTF-8 in full: what PostgreSQL, SQLite and MySQL's `utf8mb4` store. */
export const UTF8: CharacterSet = {
  name: "utf8mb4",
  known: true,
  has: () => true,
};

// MySQL's `latin1` is Windows-1252: Latin-1's printable range, the 27 characters Windows-1252
// puts at 0x80 to 0x9F, and its five unassigned bytes, which MySQL keeps as the controls they name.
const WINDOWS_1252_UPPER = new Set([
  0x20ac, 0x201a, 0x0192, 0x201e, 0x2026, 0x2020, 0x2021, 0x02c6, 0x2030,
  0x0160, 0x2039, 0x0152, 0x017d, 0x2018, 0x2019, 0x201c, 0x201d, 0x2022,
  0x2013, 0x2014, 0x02dc, 0x2122, 0x0161, 0x203a, 0x0153, 0x017e, 0x0178,
  0x0081, 0x008d, 0x008f, 0x0090, 0x009d,
]);

const inBasicPlane = (point: number) => point < 0x10000;

const KNOWN: Readonly<Record<string, CharacterSet>> = {
  utf8mb4: UTF8,
  utf8mb3: { name: "utf8mb3", known: true, has: inBasicPlane },
  latin1: {
    name: "latin1",
    known: true,
    has: point =>
      point < 0x80 ||
      (point >= 0xa0 && point <= 0xff) ||
      WINDOWS_1252_UPPER.has(point),
  },
  ascii: { name: "ascii", known: true, has: point => point < 0x80 },
  ucs2: { name: "ucs2", known: true, has: inBasicPlane },
  utf16: { name: "utf16", known: true, has: () => true },
  utf16le: { name: "utf16le", known: true, has: () => true },
  utf32: { name: "utf32", known: true, has: () => true },
};

/**
 * The character set a MySQL column reports. `utf8` is MySQL's older name for `utf8mb3`; no name
 * at all is the `utf8mb4` every Nextly table is created with on MySQL 8. A set Nextly does not
 * know is taken to keep ASCII (every set MySQL ships does) and nothing else, so text outside ASCII
 * is reported rather than passed on a guess.
 */
export function characterSetOf(name: string | undefined): CharacterSet {
  const key = name?.trim().toLowerCase();
  if (key === undefined || key === "") return UTF8;
  const known = KNOWN[key === "utf8" ? "utf8mb3" : key];
  if (known) return known;
  return { name: key, known: false, has: point => point < 0x80 };
}
