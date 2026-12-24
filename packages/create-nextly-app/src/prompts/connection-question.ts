/**
 * The connection-string question: the local address it starts on, how the
 * string is shown while it is typed, and when an answer can be used. A
 * connection string can hold a user name, a password and secret query
 * values, none of which is ever printed: they are masked as they are typed,
 * in the answered line and on the review, one "•" per character, so the
 * cursor stays where the person is typing.
 */
import { connectionSecrets } from "../lib/connection-string";
import type { PlanDatabase } from "../plan/values";

const MASK = "•";

/** The database's name in a starting address: the project's, in underscores. */
function databaseNameOf(projectName: string): string {
  return (
    projectName
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "_")
      .replace(/^_+|_+$/g, "") || "my_nextly_site"
  );
}

/** A local server's address for the project, to start the question on. */
export function localConnectionString(
  db: Exclude<PlanDatabase, "sqlite">,
  projectName: string
): string {
  const name = databaseNameOf(projectName);
  return db === "mysql"
    ? `mysql://root@localhost:3306/${name}`
    : `postgres://localhost:5432/${name}`;
}

/** Whether a string is a starting local address, as `localConnectionString` writes one. */
export function isLocalConnectionString(text: string): boolean {
  return /^(postgres:\/\/localhost:5432|mysql:\/\/root@localhost:3306)\/[a-z0-9_]+$/.test(
    text
  );
}

/** The database's own name, for the question's title and its messages. */
export function serverDatabaseLabel(
  db: Exclude<PlanDatabase, "sqlite">
): string {
  return db === "mysql" ? "MySQL" : "PostgreSQL";
}

/**
 * The string with its user name, password and query masked, at the same
 * length. What is secret is what the installer's connection-string reader
 * (`connectionSecrets`) says is, wherever it stands, so the two can't
 * disagree on where a login ends: a password holding "/", "@" or "?", or a
 * login whose "@" was deleted, reads as secret there. While the string is
 * typed (`typing`), all of the part after "://" is masked, since what reads
 * as a host may still be a login; submitted, the host and database show.
 */
export function maskConnectionString(text: string, typing = false): string {
  const scheme = text.indexOf("://");
  if (scheme === -1) return maskedUnparsed(text);
  const start = scheme + 3;
  // One entry per UTF-16 unit, as `indexOf` and `length` count, so every
  // offset below lands on the character it names.
  const shown = text.split("");
  const hide = (from: number, to: number) => {
    for (let i = from; i < to; i++) if (text[i] !== ":") shown[i] = MASK;
  };
  // A secret is a whole part of the string (a user name, a password, a query
  // value), so it is masked where it stands as one, between delimiters or an
  // end, and not where its letters sit inside a longer word: a password or
  // query value of "x" leaves the "x" of "db.example.com" shown.
  const whole = (at: number, length: number) =>
    PART_EDGE.test(text[at - 1] ?? "") &&
    (at + length === text.length || PART_EDGE.test(text[at + length]));
  for (const secret of connectionSecrets(text)) {
    if (secret === text) continue;
    for (
      let at = text.indexOf(secret, start);
      at !== -1;
      at = text.indexOf(secret, at + 1)
    ) {
      if (whole(at, secret.length)) hide(at, at + secret.length);
    }
  }
  const rest = text.slice(start);
  // With no "@" yet, a part right after "://" that the reader calls secret
  // (no plain host[:port], as "alice:sec" is) may be a login still being
  // written, a "/" in its password included: all of it is masked.
  const loginSoFar =
    !rest.includes("@") &&
    connectionSecrets(text).some(
      secret =>
        secret !== text && secret.length > 0 && text.startsWith(secret, start)
    );
  // While it is typed, where a login ends can't be known: an "@" or a "/"
  // may still be part of the password, and "alice:123" reads as a host and
  // port. So all of it after "://" is masked, as a password field would.
  if (loginSoFar || typing) hide(start, text.length);
  return shown.join("");
}

/**
 * What can stand either side of a part of a connection string: its
 * delimiters, and the space or separators a mistyped one may hold. A secret
 * whose neighbours are other letters is inside a longer word, not one of the
 * string's parts.
 */
const PART_EDGE = /^[:/@?&=#;,\s]$/;

/** The schemes a connection string here may start with. */
const KNOWN_SCHEMES = ["postgresql", "postgres", "mysql"];

/**
 * A string with no "://" can't be read for where its login is (part-typed,
 * or its "://" broken while it is edited), so all of it is masked but a
 * scheme being typed at its start.
 */
function maskedUnparsed(text: string): string {
  const lead = /^[a-z]+/i.exec(text)?.[0] ?? "";
  const isScheme = KNOWN_SCHEMES.some(scheme =>
    scheme.startsWith(lead.toLowerCase())
  );
  const shown = lead && isScheme ? lead : "";
  return shown + MASK.repeat(text.length - shown.length);
}

const SCHEMES: Record<Exclude<PlanDatabase, "sqlite">, readonly string[]> = {
  postgres: ["postgres", "postgresql"],
  mysql: ["mysql"],
};

/**
 * Why an answer can't be used, or nothing when it can. An empty answer takes
 * `DATABASE_URL`, when that is a string for this database.
 */
export function connectionProblem(
  value: string,
  db: Exclude<PlanDatabase, "sqlite">,
  environmentUrl: string | undefined
): string | undefined {
  const label = serverDatabaseLabel(db);
  const text = value.trim();
  if (!text) {
    return environmentUrl !== undefined &&
      connectionProblem(environmentUrl, db, undefined) === undefined
      ? undefined
      : `Type a ${label} connection string, or set DATABASE_URL.`;
  }
  const scheme = /^([a-z][a-z0-9+.-]*):\/\//i.exec(text)?.[1]?.toLowerCase();
  if (!scheme || !SCHEMES[db].includes(scheme)) {
    return `A ${label} connection string starts with ${SCHEMES[db].map(s => `${s}://`).join(" or ")}.`;
  }
  return undefined;
}

/** The string to use for an answer: the answer, or `DATABASE_URL` when it was left empty. */
export function connectionStringOf(
  value: string,
  environmentUrl: string | undefined
): string {
  return value.trim() || environmentUrl?.trim() || "";
}
