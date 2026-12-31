/**
 * The record of who the command line acts as on each project and database, chosen with
 * `nextly whoami --set`.
 *
 * It is the person's own, so it is kept in their Nextly settings folder (`local-settings`) and
 * never in the project: a teammate who clones the project acts as themselves, and `git status`
 * stays clean. Each choice is a file of its own in the `local-owners` folder there, private to
 * the person and written whole, named by a hash of its key. One file per choice means two
 * processes choosing at once, for two projects, never write over each other's choice: a record
 * shared by every choice would let the later write put back what it read before the earlier one
 * landed.
 *
 * The key is the project folder's real path with the database's credential-free target (the
 * words the run's line names it with) and, for PostgreSQL, the schema the configuration names
 * where it is not the default: two checkouts sharing one database choose apart, a link to
 * the folder is the same project, and no secret of the database URL is ever written. Each file
 * repeats its key, so a file is only ever read as the choice it was written for.
 *
 * A file that exists and cannot be read is refused, never read as "nobody chosen": that reading
 * would act as the default administrator in place of the person chosen.
 *
 * @module cli/local-owner/choice-store
 * @experimental
 */
import { createHash } from "node:crypto";
import { realpathSync } from "node:fs";
import { realpath } from "node:fs/promises";
import { join, resolve } from "node:path";

import { z } from "zod";

import {
  activePostgresSchema,
  DEFAULT_POSTGRES_SCHEMA,
} from "../../domains/schema/services/postgres-schema";
import { schemaDatabaseUrl } from "../../shared/lib/database-url";
import type { DatabaseTarget } from "../database-target";
import { databaseTarget, databaseText } from "../database-target";
import { localOwnerSettingsUnreadable } from "../errors/areas/local-owner";
import {
  readPrivateFile,
  settingsFolder,
  writePrivateFile,
} from "../local-settings";

import type { StoredOwnerChoice } from "./resolve";

/** The folder in the settings folder that holds the choices. */
export const LOCAL_OWNERS_FOLDER = "local-owners";

/** The version of a choice's shape this release writes and reads. */
const LOCAL_OWNERS_VERSION = 1;

const ChoiceSchema = z.object({
  version: z.literal(LOCAL_OWNERS_VERSION),
  key: z.string(),
  userId: z.string().min(1),
  email: z.string(),
});

/** Where the choices live: a folder of their own in the person's settings folder. */
export function localOwnersFolder(): string {
  return join(settingsFolder(), LOCAL_OWNERS_FOLDER);
}

/** The file `key`'s choice is kept in: named by a hash, so no path or target reaches a name. */
function choiceFile(folder: string, key: string): string {
  const name = createHash("sha256").update(key).digest("hex").slice(0, 32);
  return join(folder, `${name}.json`);
}

/**
 * The run's database as it is found from `folder`, the project the run works in: a relative SQLite
 * path is that project's file, as the connection made from inside it opens. Read from the
 * environment by the one reading the run's line uses (`databaseTarget`); for a run in the folder it
 * started in, the line's own answer. `identity` is the database a choice is kept for
 * (`databaseIdentity`).
 */
export function databaseIn(
  folder: string
): DatabaseTarget & { identity: string } {
  let real = folder;
  try {
    // The folder's real path, as the key's project part is, so a link to the project finds the
    // same SQLite file under the same name.
    real = realpathSync.native(folder);
  } catch {
    // A folder that cannot be resolved (removed under the run) is read as given.
  }
  // The URL a command connects with, as the run's line names its database.
  const url = schemaDatabaseUrl(process.env)?.url;
  const target = databaseTarget({
    url,
    dialect: process.env.DB_DIALECT,
    env: process.env,
    folder: real,
  });
  return {
    ...target,
    identity: databaseIdentity(target, url, real),
  };
}

/**
 * The database a choice is kept for, as its driver opens it: for SQLite the file the adapter opens,
 * its URL without `file:` taken literally against `folder` (as the driver takes it, `@` and `?`
 * included), so two files are never one key; for a server the address the run's line names. The
 * line withholds a SQLite path it cannot read plainly, and two such files would otherwise share
 * its text. For any file the line does print, the two are the same, so a key kept already stands.
 */
function databaseIdentity(
  target: DatabaseTarget,
  url: string | undefined,
  folder: string
): string {
  if (target.kind !== "sqlite" || url === undefined) {
    return databaseText(target);
  }
  const path = url.replace(/^file:/, "");
  const file =
    path === "" || path === ":memory:" ? ":memory:" : resolve(folder, path);
  return databaseText({ target: file, dialect: target.dialect });
}

/** A SQLite URL that reaches its database over a network, by its scheme. */
const NETWORK_SQLITE = /^(?:libsql|https?|wss?):/i;

/**
 * Whether the gate holds a run on `database`, reached by `url`, to a person: a server where its
 * place is this machine; a SQLite database unless its URL names a network scheme (`libsql:`,
 * `http:`, `https:`, `ws:`, `wss:`), since the driver opens a file here otherwise. The run's line
 * calls a SQLite path it cannot read plainly (one holding `@`, or a `?mode=` parameter) live, to
 * warn safely; read here as somewhere else, it would let such a path skip the gate.
 *
 * @experimental
 */
export function heldOnThisMachine(
  database: Pick<DatabaseTarget, "kind" | "place"> | undefined,
  url: string | undefined
): boolean {
  if (database?.kind === "server") return database.place === "local";
  if (database?.kind === "sqlite") return !NETWORK_SQLITE.test(url ?? "");
  return false;
}

/**
 * The key a choice is kept under: the project folder's real path, then the database it is for, by
 * its `identity` where given (`databaseIn`), else as the run's line names it. A folder that cannot
 * be resolved (it was removed under the run) keys by its absolute path.
 */
export async function ownerKey(
  projectFolder: string,
  database: Pick<DatabaseTarget, "target" | "dialect"> & { identity?: string }
): Promise<string> {
  const absolute = resolve(projectFolder);
  const real = await realpath(absolute).catch(() => absolute);
  // Two installations in one PostgreSQL database, in different schemas, have different people:
  // the schema the loaded configuration names is part of the key. The default schema adds
  // nothing, so a key made before it was read stays the same.
  const schema =
    database.dialect === "PostgreSQL" ? activePostgresSchema() : undefined;
  const inSchema =
    schema === undefined || schema === DEFAULT_POSTGRES_SCHEMA
      ? ""
      : ` · schema ${schema}`;
  return `${real} · ${database.identity ?? databaseText(database)}${inSchema}`;
}

/** The version a parsed file states, if it states one. */
function versionOf(parsed: unknown): unknown {
  return typeof parsed === "object" && parsed !== null && "version" in parsed
    ? parsed.version
    : undefined;
}

/** `text`, the contents of `file`, read as the choice for `key`; refused where it is not one. */
function parseChoice(
  text: string,
  file: string,
  key: string
): StoredOwnerChoice {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    throw localOwnerSettingsUnreadable(file, "It is not valid JSON.");
  }
  const version = versionOf(parsed);
  if (typeof version === "number" && version > LOCAL_OWNERS_VERSION) {
    throw localOwnerSettingsUnreadable(
      file,
      `A newer version of Nextly wrote it (version ${version}; this one reads version ${LOCAL_OWNERS_VERSION}).`
    );
  }
  const checked = ChoiceSchema.safeParse(parsed);
  if (!checked.success) {
    throw localOwnerSettingsUnreadable(
      file,
      "It is not in the shape Nextly writes."
    );
  }
  if (checked.data.key !== key) {
    throw localOwnerSettingsUnreadable(
      file,
      "It holds the choice for another project or database."
    );
  }
  return { userId: checked.data.userId, email: checked.data.email };
}

/**
 * The choice in `file` for `key`, or undefined where there is no file; refused where the file
 * cannot be read as that choice.
 */
async function readChoiceFile(
  file: string,
  key: string
): Promise<StoredOwnerChoice | undefined> {
  let text: string | null;
  try {
    text = await readPrivateFile(file);
  } catch (error) {
    // Anything but "no file" (a folder in its place, no right to read it) is refused as a damaged
    // file is: no command guesses who to act as from a record it could not read.
    const code = (error as NodeJS.ErrnoException).code;
    throw localOwnerSettingsUnreadable(
      file,
      `It could not be opened${typeof code === "string" ? ` (${code})` : ""}.`
    );
  }
  return text === null ? undefined : parseChoice(text, file, key);
}

/** The choice kept under `key` in `folder`, or undefined where none was made. */
export function readOwnerChoice(
  folder: string,
  key: string
): Promise<StoredOwnerChoice | undefined> {
  return readChoiceFile(choiceFile(folder, key), key);
}

/**
 * Keeps `choice` under `key` in `folder`, touching no other choice. A file this version cannot
 * read is refused, not replaced, so a newer version's choice is never lost.
 */
export async function writeOwnerChoice(
  folder: string,
  key: string,
  choice: StoredOwnerChoice
): Promise<void> {
  const file = choiceFile(folder, key);
  await readChoiceFile(file, key);
  const next = {
    version: LOCAL_OWNERS_VERSION,
    key,
    userId: choice.userId,
    email: choice.email,
  };
  await writePrivateFile(file, `${JSON.stringify(next, null, 2)}\n`);
}
