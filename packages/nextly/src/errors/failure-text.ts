/**
 * What a failure says, without the values of the statement that failed.
 *
 * Drizzle words a failed statement as the statement, then on a line of its own every value it was
 * sent with. The database's own words can hold a value as well: they are told by the words where
 * these are known (`DRIVER_WORDS`), and by the code where they are not (`CODES_WITH_A_VALUE`). The
 * statement, the reason and the names in it are what an operator needs; the values are content.
 * Every writer of a failure's text goes through this module: the walk every log line takes
 * (`observability/mask-emails`), the description of an error (`describeError`), and each place that
 * stores or shows why something failed (a job, a data run, a delivery, a schema change).
 *
 * Imports nothing, so it can be asked from anywhere.
 *
 * @module errors/failure-text
 */

/** What Drizzle writes before the statement. */
const STATEMENT = "Failed query: ";
/** What it writes between the statement and its values, which run to the end of its message. */
const VALUES = "\nparams: ";
/** How far a chain of causes is followed. */
const MAX_DEPTH = 10;
/** How much is kept of a value that is itself the reason, such as one of the wrong type. */
const REASON_LIMIT = 100;
/** What stands for values left out. */
const LEFT_OUT = "[values left out]";
/** What stands for the end of a text cut inside a value, where nothing says where the value ends. */
const REST_LEFT_OUT = "… [the rest is left out]";

/** One form in which a database's own words hold a value, told by the words around it. */
interface DriverWords {
  /** The server whose words they are, or whose documentation alone they are known by. */
  readonly from: "PostgreSQL" | "MySQL" | "PostgreSQL, by its documentation";
  /** The words up to the value; where there are two, the first is followed by the second. */
  readonly before: readonly [string] | readonly [string, string];
  /** What follows the value, the first of them that stands; none where it runs to the text's end. */
  readonly after?: readonly string[];
  /** Whether the value is the reason itself, and so is kept, up to `REASON_LIMIT` characters. */
  readonly isReason?: true;
}

/**
 * The known forms, the one list of them. Each server's are caused on PostgreSQL 17 and MySQL 8.0 by
 * `observability/failed-statements-of-each-server.integration.test.ts`, except those marked as
 * known by the documentation alone.
 */
const DRIVER_WORDS: readonly DriverWords[] = [
  {
    from: "PostgreSQL",
    before: ["Key (", ")=("],
    after: [") already exists", ") is not present in table"],
  },
  {
    from: "PostgreSQL, by its documentation",
    before: ["Key (", ")=("],
    after: [
      ") is still referenced from table",
      ") conflicts with existing key",
    ],
  },
  {
    from: "PostgreSQL, by its documentation",
    before: ["conflicts with existing key (", ")=("],
    after: [")."],
  },
  { from: "PostgreSQL", before: ["Failing row contains ("] },
  {
    from: "PostgreSQL",
    before: ["invalid input syntax for type ", ': "'],
    after: ['"'],
    isReason: true,
  },
  {
    from: "PostgreSQL, by its documentation",
    before: ["invalid input value for enum ", ': "'],
    after: ['"'],
    isReason: true,
  },
  {
    from: "PostgreSQL",
    before: ['value "'],
    after: ['" is out of range for type '],
    isReason: true,
  },
  {
    from: "PostgreSQL",
    before: ['date/time field value out of range: "'],
    after: ['"'],
    isReason: true,
  },
  {
    from: "PostgreSQL",
    before: ['Token "'],
    after: ['" is invalid'],
    isReason: true,
  },
  {
    from: "PostgreSQL",
    before: [', but found "'],
    after: ['".'],
    isReason: true,
  },
  {
    from: "MySQL",
    before: ["Duplicate entry '"],
    after: ["' for key '"],
  },
  {
    from: "MySQL",
    before: ["Incorrect ", " value: '"],
    after: ["' for column ", "' for function ", "'"],
    isReason: true,
  },
  {
    from: "MySQL",
    before: ["Truncated incorrect ", " value: '"],
    after: ["'"],
    isReason: true,
  },
];

/**
 * The codes whose message holds a value, each with its symbolic name: MySQL's by number and
 * PostgreSQL's by SQLSTATE. Where the message is in none of the known forms, another language's
 * (`lc_messages`) or another version's, the code and this name stand in its place.
 */
const CODES_WITH_A_VALUE: ReadonlyMap<string, string> = new Map([
  ["1062", "ER_DUP_ENTRY"],
  ["1292", "ER_TRUNCATED_WRONG_VALUE"],
  ["1366", "ER_TRUNCATED_WRONG_VALUE_FOR_FIELD"],
  ["1411", "ER_WRONG_VALUE_FOR_TYPE"],
  ["1525", "ER_WRONG_VALUE"],
  ["1586", "ER_DUP_ENTRY_WITH_KEY_NAME"],
  ["22003", "numeric_value_out_of_range"],
  ["22007", "invalid_datetime_format"],
  ["22008", "datetime_field_overflow"],
  ["22P02", "invalid_text_representation"],
]);
/** The numbers of the codes a driver gives by name, as mysql2 does. */
const NUMBERS_BY_NAME: ReadonlyMap<string, string> = new Map(
  [...CODES_WITH_A_VALUE].map(([number, name]) => [name, number])
);

/** Messages and details of those codes that hold no value. */
const WITHOUT_A_VALUE: readonly string[] = [
  "invalid input syntax for type json",
  "integer out of range",
  "bigint out of range",
  "smallint out of range",
  "numeric field overflow",
  "A field with precision ",
  "The input string ended unexpectedly",
];

/** Where the value of `form` begins in `text` from `at` on; -1 where the words before it aren't there. */
function valueStart(text: string, form: DriverWords, at: number): number {
  let start = at;
  for (const words of form.before) {
    const found = text.indexOf(words, start);
    if (found === -1) return -1;
    start = found + words.length;
  }
  return start;
}

/**
 * Where the value of `form` stands in `text` from `at` on, and whether that is known to be the whole
 * of it; undefined where the text isn't in that form.
 */
function valueIn(
  text: string,
  form: DriverWords,
  { at = 0, alone }: { at?: number; alone: boolean }
): { start: number; end: number; isWhole?: boolean } | undefined {
  const start = valueStart(text, form, at);
  if (start === -1) return undefined;
  if (form.after === undefined) return { start, end: text.length };
  for (const words of form.after) {
    // The last place its end stands at, since a value may hold those very words.
    const end = text.lastIndexOf(words);
    if (end < start) continue;
    if (!form.isReason || alone) return { start, end };
    // Shortened already, with the error at hand: what the text goes on with stays.
    const shortened = start + REASON_LIMIT;
    if (text.startsWith(`…${words}`, shortened)) {
      return { start, end: shortened, isWhole: true };
    }
    const first = text.indexOf(words, start);
    return { start, end, isWhole: first === end };
  }
  return undefined;
}

/**
 * `text` without the values the known forms hold in it, each shortened where it is the reason.
 *
 * `alone` says that `text` is one message and nothing more, whose last quote is its own. Where a
 * text may go on after the message and the words that end the value stand in it more than once,
 * nothing says which of them ends it: the text is then kept up to `REASON_LIMIT` characters of the
 * value, whatever follows.
 */
function withoutDriverValues(text: string, alone: boolean): string {
  return DRIVER_WORDS.reduce((said, form) => {
    let kept = "";
    let from = 0;
    for (
      let value = valueIn(said, form, { alone });
      value !== undefined;
      value = valueIn(said, form, { at: value.end, alone })
    ) {
      const { start, end, isWhole = true } = value;
      kept += said.slice(from, start);
      if (!form.isReason) kept += LEFT_OUT;
      else if (!isWhole && said.length - start > REASON_LIMIT) {
        return `${kept}${said.slice(start, start + REASON_LIMIT)}${REST_LEFT_OUT}`;
      } else if (end - start <= REASON_LIMIT) kept += said.slice(start, end);
      else kept += `${said.slice(start, start + REASON_LIMIT)}…`;
      from = end;
    }
    return kept + said.slice(from);
  }, text);
}

/** A field of an error or of what was thrown, `undefined` where reading it throws. */
function read(holder: unknown, key: string): unknown {
  try {
    return (holder as Record<string, unknown> | null | undefined)?.[key];
  } catch {
    return undefined;
  }
}

/** `error` and the causes under it, at most `MAX_DEPTH` of them. */
function chainOf(error: unknown): object[] {
  const chain: object[] = [];
  let at = error;
  while (
    typeof at === "object" &&
    at !== null &&
    chain.length < MAX_DEPTH &&
    !chain.includes(at)
  ) {
    chain.push(at);
    at = read(at, "cause");
  }
  return chain;
}

/** Whether `holder` is an error a database's own driver made, by the fields only those have. */
function isDriverError(holder: object): boolean {
  return (
    typeof read(holder, "sqlMessage") === "string" ||
    typeof read(holder, "sqlState") === "string" ||
    isPostgresError(holder)
  );
}

/** The code of a driver's error whose message holds a value, by its number; else undefined. */
function codeWithAValue(error: object): string | undefined {
  return [read(error, "code"), read(error, "errno")]
    .map(each => String(each))
    .map(each => NUMBERS_BY_NAME.get(each) ?? each)
    .find(each => CODES_WITH_A_VALUE.has(each));
}

/** What stands for a message in no known form, whose code says that it holds a value. */
function wordsForCode(code: string): string {
  return `The database refused the statement with ${CODES_WITH_A_VALUE.get(code)} (${code}). Its message can hold a value, so it is left out.`;
}

/** What is kept of `words`, a database's own message, whose code may say that it holds a value. */
function keptOf(words: string, code: string | undefined): string {
  return code !== undefined && !isKnown(words)
    ? wordsForCode(code)
    : withoutDriverValues(words, true);
}

/**
 * `text`, of `error` or of an error around it, with each message of a database that stands in it
 * without the value it holds: as `withoutDriverValues` leaves the message, or, where its code says
 * it holds one and its words are not known, `wordsForCode` in its place.
 */
function withKnownWords(text: string, error: object): string {
  let said = text;
  for (const link of chainOf(error)) {
    if (!isDriverError(link)) continue;
    const code = codeWithAValue(link);
    for (const words of [read(link, "sqlMessage"), read(link, "message")]) {
      if (typeof words !== "string" || words === "") continue;
      said = said.split(words).join(keptOf(words, code));
    }
  }
  return said;
}

/** Whether a database's message is in a form this module knows, or already in its own words. */
function isKnown(message: string): boolean {
  return (
    DRIVER_WORDS.some(
      form => valueIn(message, form, { alone: true }) !== undefined
    ) ||
    WITHOUT_A_VALUE.some(words => message.includes(words)) ||
    [...CODES_WITH_A_VALUE.keys()].some(code =>
      message.includes(wordsForCode(code))
    )
  );
}

/**
 * `text` up to the values Drizzle writes after a failed statement, whatever stands before the
 * statement, and without a value the database's own words hold in a known form (`DRIVER_WORDS`);
 * any other text as it is, byte for byte. For a text alone, stored before or handed on without its
 * error: with the error at hand, `messageWithoutQueryValues` asks its code as well.
 *
 * Cut to the end of the text, since a value may hold line breaks of its own and nothing marks where
 * the last one ends. Plain searches, no pattern, so a long text costs its length and no more.
 */
export function withoutQueryValues(text: string): string {
  return withoutDriverValues(withoutStatementValues(text), false);
}

/** `text` up to the values Drizzle writes after a failed statement. */
function withoutStatementValues(text: string): string {
  const statement = text.indexOf(STATEMENT);
  if (statement === -1) return text;
  const values = text.indexOf(VALUES, statement + STATEMENT.length);
  return values === -1 ? text : text.slice(0, values);
}

/** `error`'s message without those values, its database's words told by their code where they aren't known. */
export function messageWithoutQueryValues(error: Error): string {
  return withoutQueryValues(withKnownWords(error.message, error));
}

/**
 * `error`'s stack without those values. Its message stands in it whole, so the message is taken
 * out where it stands and the frames after it are kept; a stack that no longer holds the message
 * is cut as any text is.
 */
export function stackWithoutQueryValues(error: Error): string | undefined {
  const { stack, message } = error;
  if (typeof stack !== "string") return undefined;
  const kept = messageWithoutQueryValues(error);
  const at = kept === message ? -1 : stack.indexOf(message);
  return at === -1
    ? withoutQueryValues(withKnownWords(stack, error))
    : `${stack.slice(0, at)}${kept}${stack.slice(at + message.length)}`;
}

/**
 * The reason the database itself gave, from the deepest cause of `error`: its message, and nothing
 * else the driver's error carries. The one place that decides what of a driver's error is kept
 * beside a statement.
 */
function databaseReason(error: Error): string | undefined {
  let reason: string | undefined;
  for (const link of chainOf(error).slice(1)) {
    if (!(link instanceof Error)) break;
    const message = messageWithoutQueryValues(link).trim();
    if (message !== "") reason = message;
  }
  return reason;
}

/**
 * What to store or show of a thrown value: its message, or its text where it is no error. Where the
 * message is a failed statement's, the values are left out and the database's reason, which stands
 * in its cause alone, is added on a line after it.
 */
export function failureText(error: unknown): string {
  if (!(error instanceof Error)) return withoutQueryValues(String(error));
  const kept = messageWithoutQueryValues(error);
  if (withoutStatementValues(error.message) === error.message) return kept;
  const reason = databaseReason(error);
  return reason === undefined || kept.includes(reason)
    ? kept
    : `${kept}\nreason: ${reason}`;
}

/** Whether `holder` is Drizzle's error for a failed statement, or its fields: told by its class's name or by its own words. */
function isFailedStatement(holder: object): boolean {
  if (typeof read(holder, "query") !== "string") return false;
  const message = read(holder, "message");
  return (
    read(holder, "name") === "DrizzleQueryError" ||
    (typeof message === "string" && message.includes(STATEMENT))
  );
}

/** Whether `holder` is PostgreSQL's own error, by the fields its protocol gives every one. */
function isPostgresError(holder: object): boolean {
  return (
    typeof read(holder, "code") === "string" &&
    typeof read(holder, "severity") === "string"
  );
}

/**
 * The place PostgreSQL's `where` names, without the content it quotes there: `JSON data, line 1`,
 * `SQL statement`, a function and its line, and, known by the documentation alone, `COPY pages, line
 * 1, column title`. Lines are kept up to the first that quotes something, since what it quotes may
 * hold line breaks of its own.
 */
function placeOf(where: string): string {
  const places: string[] = [];
  for (const line of where.split("\n")) {
    const ends = [": ", ' "', " = '"]
      .map(quote => line.indexOf(quote))
      .filter(at => at !== -1);
    if (ends.length === 0) places.push(line);
    else {
      places.push(`${line.slice(0, Math.min(...ends))} ${LEFT_OUT}`);
      break;
    }
  }
  return places.join("\n");
}

/** A broken constraint, by its class of codes, whatever language the server answers in. */
const BROKEN_CONSTRAINT = "23";

/**
 * What is kept of `detail`, PostgreSQL's own words beside a message, where the code says that they
 * quote content: a known form without it, and nothing of any other.
 */
function detailOf(error: object, detail: string): string | undefined {
  const code = String(read(error, "code"));
  if (!code.startsWith(BROKEN_CONSTRAINT) && !CODES_WITH_A_VALUE.has(code)) {
    return undefined;
  }
  // One in no known form goes whole, unless an earlier walk of the line has been here.
  return isKnown(detail) || detail.includes(LEFT_OUT)
    ? withoutDriverValues(detail, true)
    : LEFT_OUT;
}

/** Whether `code` is PostgreSQL's for a constraint that broke. */
function saysConstraintBroke(code: unknown): boolean {
  return (
    typeof code === "string" &&
    code.length === 5 &&
    code.startsWith(BROKEN_CONSTRAINT)
  );
}

/** What is kept of `value`, a field PostgreSQL's own error has, or an error around it copied. */
function postgresField(
  holder: object,
  key: string,
  value: string
): string | undefined {
  for (const link of chainOf(holder)) {
    if (isPostgresError(link) && read(link, key) === value) {
      if (key === "detail") return detailOf(link, value);
      if (key === "where") return placeOf(value);
      if (key === "internalQuery") return LEFT_OUT;
    }
  }
  // An adapter's error whose cause is gone still says by its code that a constraint broke.
  return key === "detail" && saysConstraintBroke(read(holder, "code"))
    ? detailOf(holder, value)
    : undefined;
}

/**
 * What a log keeps of `value`, the field `key` of `holder`: a marker for the values a failed
 * statement was sent with, and for a statement with its values written into it, on the driver's
 * error itself or copied by an error that wraps it; and what PostgreSQL's own fields keep without
 * the content they quote. `undefined` for any other field, which is logged as every field is.
 */
export function queryFieldForLog(
  holder: object,
  key: string,
  value: unknown
): string | undefined {
  if (key === "params") return isFailedStatement(holder) ? LEFT_OUT : undefined;
  if (typeof value !== "string" || value === "") return undefined;
  // MySQL's `sql`: the statement with its values written into it.
  const isWritten = (link: object) =>
    typeof read(link, "sqlMessage") === "string" && read(link, "sql") === value;
  if (chainOf(holder).some(isWritten)) return LEFT_OUT;
  const field = postgresField(holder, key, value);
  if (field !== undefined) return field;
  // The driver's message in a field of its own (`sqlMessage`), or copied into one.
  const known = withKnownWords(value, holder);
  return known === value ? undefined : known;
}

/**
 * `value` as JSON, each text in it as `withoutQueryValues` leaves it and each field of an error's as
 * a log keeps it: asked before the text is made, since JSON writes a line break as two characters
 * and no form is known by it afterwards. `undefined` for what JSON has no form of.
 */
export function jsonWithoutQueryValues(value: unknown): string | undefined {
  return JSON.stringify(value, function (this: object, key: string, held) {
    const kept = queryFieldForLog(this, key, held) ?? (held as unknown);
    return typeof kept === "string" ? withoutQueryValues(kept) : kept;
  });
}

/**
 * An error kept as JSON, or about to be, or a document that quotes one, as `jsonWithoutQueryValues`
 * leaves it: what JSON has no form of is null.
 */
export function storableErrorOf<T>(error: T): T {
  return JSON.parse(jsonWithoutQueryValues(error) ?? "null") as T;
}
