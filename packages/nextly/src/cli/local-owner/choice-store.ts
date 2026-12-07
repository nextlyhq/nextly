/**
 * The record of who the command line acts as on each project and database, chosen with
 * `nextly whoami --set`.
 *
 * It is the person's own, so it is kept in their Nextly settings folder (`local-settings`) and
 * never in the project: a teammate who clones the project acts as themselves, and `git status`
 * stays clean. One file, `local-owners.json`, private to the person and written whole, holds a
 * choice per key.
 *
 * The key is the project folder's real path with the database's credential-free target (the
 * words the run's line names it with): two checkouts sharing one database choose apart, a link to
 * the folder is the same project, and no secret of the database URL is ever written.
 *
 * A file that exists and cannot be read is refused whole, never read as "nobody chosen": that
 * reading would act as the default administrator in place of the person chosen.
 *
 * @module cli/local-owner/choice-store
 * @experimental
 */
import { realpath } from "node:fs/promises";
import { join, resolve } from "node:path";

import { z } from "zod";

import type { DatabaseTarget } from "../database-target";
import { databaseText } from "../database-target";
import { localOwnerSettingsUnreadable } from "../errors/areas/local-owner";
import {
  readPrivateFile,
  settingsFolder,
  writePrivateFile,
} from "../local-settings";

import type { StoredOwnerChoice } from "./resolve";

/** The record's file name in the settings folder. */
export const LOCAL_OWNERS_FILE = "local-owners.json";

/** The version of the record's shape this release writes and reads. */
const LOCAL_OWNERS_VERSION = 1;

const ChoiceSchema = z.object({
  userId: z.string().min(1),
  email: z.string(),
});

const RecordSchema = z.object({
  version: z.literal(LOCAL_OWNERS_VERSION),
  owners: z.record(z.string(), ChoiceSchema),
});

type OwnersRecord = z.infer<typeof RecordSchema>;

/** Where the record lives: in the person's settings folder. */
export function localOwnersFile(): string {
  return join(settingsFolder(), LOCAL_OWNERS_FILE);
}

/**
 * The key a choice is kept under: the project folder's real path, then the database as the run's
 * line names it. A folder that cannot be resolved (it was removed under the run) keys by its
 * absolute path.
 */
export async function ownerKey(
  projectFolder: string,
  database: Pick<DatabaseTarget, "target" | "dialect">
): Promise<string> {
  const absolute = resolve(projectFolder);
  const real = await realpath(absolute).catch(() => absolute);
  return `${real} · ${databaseText(database)}`;
}

/** The whole record, empty where there is no file; refused where the file cannot be read. */
async function readRecord(file: string): Promise<OwnersRecord> {
  const text = await readPrivateFile(file);
  if (text === null) return { version: LOCAL_OWNERS_VERSION, owners: {} };
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    throw localOwnerSettingsUnreadable(file, "It is not valid JSON.");
  }
  const version =
    typeof parsed === "object" && parsed !== null && "version" in parsed
      ? parsed.version
      : undefined;
  if (typeof version === "number" && version > LOCAL_OWNERS_VERSION) {
    throw localOwnerSettingsUnreadable(
      file,
      `A newer version of Nextly wrote it (version ${version}; this one reads version ${LOCAL_OWNERS_VERSION}).`
    );
  }
  const checked = RecordSchema.safeParse(parsed);
  if (!checked.success) {
    throw localOwnerSettingsUnreadable(
      file,
      "It is not in the shape Nextly writes."
    );
  }
  return checked.data;
}

/** The choice kept under `key`, or undefined where none was made. */
export async function readOwnerChoice(
  file: string,
  key: string
): Promise<StoredOwnerChoice | undefined> {
  const record = await readRecord(file);
  return Object.hasOwn(record.owners, key) ? record.owners[key] : undefined;
}

/**
 * Keeps `choice` under `key`, leaving every other choice as it was. A file this version cannot
 * read is refused, not replaced, so a newer version's record is never lost.
 */
export async function writeOwnerChoice(
  file: string,
  key: string,
  choice: StoredOwnerChoice
): Promise<void> {
  const record = await readRecord(file);
  const next: OwnersRecord = {
    version: LOCAL_OWNERS_VERSION,
    owners: {
      ...record.owners,
      [key]: { userId: choice.userId, email: choice.email },
    },
  };
  await writePrivateFile(file, `${JSON.stringify(next, null, 2)}\n`);
}
