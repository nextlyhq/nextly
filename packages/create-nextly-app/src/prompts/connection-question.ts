/**
 * The connection-string question: the local address it starts on, how the
 * string is shown while it is typed, and when an answer can be used. A
 * connection string can hold a user name, a password and secret query
 * values, none of which is ever printed: they are masked as they are typed,
 * in the answered line and on the review, one "•" per character, so the
 * cursor stays where the person is typing.
 */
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

/** The database's own name, for the question's title and its messages. */
export function serverDatabaseLabel(
  db: Exclude<PlanDatabase, "sqlite">
): string {
  return db === "mysql" ? "MySQL" : "PostgreSQL";
}

const masked = (text: string) => text.replace(/[^:]/g, MASK);

/**
 * The string with its user name, password and query values masked, at the
 * same length. While it is being typed (`typing`), the part after "://" is
 * masked whole until an "@" or a "/" says what it is: until then it may be
 * a user name and a password rather than a host and a port.
 */
export function maskConnectionString(text: string, typing = false): string {
  const scheme = text.indexOf("://");
  if (scheme === -1) return maskedUnparsed(text);
  const start = scheme + 3;
  const rest = text.slice(start);
  const end = rest.search(/[/?#]/);
  const authority = end === -1 ? rest : rest.slice(0, end);
  const after = end === -1 ? "" : rest.slice(end);
  const at = authority.lastIndexOf("@");
  let shownAuthority = authority;
  if (at !== -1) {
    shownAuthority = masked(authority.slice(0, at)) + authority.slice(at);
  } else if (typing && end === -1) {
    shownAuthority = masked(authority);
  }
  const query = after.indexOf("?");
  const shownAfter =
    query === -1
      ? after
      : after.slice(0, query + 1) +
        after
          .slice(query + 1)
          .replace(
            /=([^&#]*)/g,
            (_match, value: string) => `=${MASK.repeat(value.length)}`
          );
  return text.slice(0, start) + shownAuthority + shownAfter;
}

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
