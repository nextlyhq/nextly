/**
 * The setup card's image storage check: one small file written through the
 * storage images go to, read back and deleted, and the last success kept for
 * the whole site.
 *
 * Through the storage's public interface only (`upload`, then a read, then
 * `delete`), so a plugin's own storage is checked as the built-in ones are.
 * The file says what it is in its name and its text, and is deleted at once,
 * whatever the read found. A failure names the variables the storage reads
 * that are not set, and never a value: the reason a storage gave goes to the
 * server log, as it may carry an address or an account.
 *
 * @module storage/setup-check
 * @experimental The setup card is new, and these shapes may change before it settles.
 */

import { randomUUID } from "node:crypto";

import { getNextlyLogger } from "../observability/logger";

import { readStoredMediaBytes } from "./read-stored-media";
import type { IStorageAdapter } from "./types";

/** The `nextly_meta` key holding the last successful check, for the whole site. */
export const STORAGE_CHECK_KEY = "setup.storage-check";

/** What the last successful check recorded: which storage it went through, and when. */
export interface StorageCheckRecord {
  storage: string;
  at: string;
}

/**
 * The variables each built-in storage reads its keys from, as the project's
 * `.env` names them. A plugin's own storage names none: its failure is said
 * without them.
 */
export const STORAGE_KEY_VARIABLES: Readonly<
  Record<string, readonly string[]>
> = {
  "vercel-blob": ["BLOB_READ_WRITE_TOKEN"],
  s3: ["S3_BUCKET", "S3_REGION", "AWS_ACCESS_KEY_ID", "AWS_SECRET_ACCESS_KEY"],
  uploadthing: ["UPLOADTHING_TOKEN"],
};

/** The storage in use, by its type and, where it gives one, its own name. */
export interface StorageInUse {
  type: string;
  name?: string;
}

/** The storage `adapter` is, as it says itself. */
export function storageInUse(adapter: IStorageAdapter): StorageInUse {
  const info = adapter.getInfo?.();
  const type = info?.type ?? adapter.getType();
  return info?.name === undefined ? { type } : { type, name: info.name };
}

/**
 * Where a check stopped: writing the file, reading it back (or finding other
 * bytes than were written), or deleting it.
 */
export type StorageCheckStage = "write" | "read" | "delete";

/**
 * A check's outcome. A failure names the stage it stopped at and the
 * variables the storage reads that are not set, by name only.
 */
export type StorageCheckOutcome =
  | { ok: true }
  | { ok: false; stage: StorageCheckStage; missing: string[] };

/** At most this much is read back: the file is a line of text. */
const MAX_READ_BYTES = 1024;

/** The variables `type` reads that `env` does not set, in the order the storage reads them. */
export function missingKeyVariables(
  type: string,
  env: Readonly<Record<string, string | undefined>>
): string[] {
  return (STORAGE_KEY_VARIABLES[type] ?? []).filter(
    name => (env[name] ?? "").trim() === ""
  );
}

/** Logs why a stage failed, for the operator: never sent to the browser. */
function logFailure(
  storage: StorageInUse,
  stage: StorageCheckStage,
  error: unknown
): void {
  getNextlyLogger().warn({
    kind: "storage-setup-check-failed",
    storage: storage.type,
    stage,
    reason: error instanceof Error ? error.message : String(error),
  });
}

/**
 * Writes one small file through `adapter`, reads it back and deletes it.
 * Succeeds only when the bytes read back are the ones written and the file
 * is gone afterwards. The file is deleted whatever the read found.
 */
export async function checkStorage(
  adapter: IStorageAdapter,
  env: Readonly<Record<string, string | undefined>> = process.env
): Promise<StorageCheckOutcome> {
  const storage = storageInUse(adapter);
  const failed = (
    stage: StorageCheckStage,
    error: unknown
  ): StorageCheckOutcome => {
    logFailure(storage, stage, error);
    return {
      ok: false,
      stage,
      missing: missingKeyVariables(storage.type, env),
    };
  };

  const id = randomUUID();
  const body = Buffer.from(
    `Nextly checked this storage with this file (${id}). It is deleted at once; if it is still here, it is safe to delete.`
  );
  let path: string;
  try {
    ({ path } = await adapter.upload(body, {
      filename: `nextly-storage-check-${id}.txt`,
      mimeType: "text/plain",
    }));
  } catch (error) {
    return failed("write", error);
  }

  let readError: unknown;
  try {
    const read = await readStoredMediaBytes(adapter, path, MAX_READ_BYTES);
    if (read === null || !read.equals(body)) {
      readError = new Error(
        read === null
          ? "the file written could not be found"
          : "the file read back differs from the one written"
      );
    }
  } catch (error) {
    readError = error;
  }

  let deleteError: unknown;
  try {
    await adapter.delete(path);
    if (await adapter.exists(path)) {
      deleteError = new Error("the file is still there after it was deleted");
    }
  } catch (error) {
    deleteError = error;
  }
  if (deleteError !== undefined) {
    // A read that failed is the first thing to fix; the delete's failure is logged beside it.
    if (readError === undefined) return failed("delete", deleteError);
    logFailure(storage, "delete", deleteError);
  }
  return readError === undefined ? { ok: true } : failed("read", readError);
}

/** The meta store's two calls the check's record takes. */
interface MetaStore {
  get<T = unknown>(key: string): Promise<T | null>;
  set(key: string, value: unknown): Promise<void>;
}

/** Records a successful check through `storage` at `now`, for the whole site. */
export async function recordStorageCheck(
  meta: Pick<MetaStore, "set">,
  storage: string,
  now: Date
): Promise<void> {
  const record: StorageCheckRecord = { storage, at: now.toISOString() };
  await meta.set(STORAGE_CHECK_KEY, record);
}

/**
 * The storage the last successful check went through, or `undefined` when no
 * check has succeeded (or the record is not one this release wrote).
 */
export async function lastCheckedStorage(
  meta: Pick<MetaStore, "get">
): Promise<string | undefined> {
  const record = await meta.get<Partial<StorageCheckRecord>>(STORAGE_CHECK_KEY);
  return typeof record?.storage === "string" ? record.storage : undefined;
}
