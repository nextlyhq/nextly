/**
 * The setup card's image storage check: one small file written through the
 * storage images go to, read back and deleted, and the last success kept for
 * the whole site.
 *
 * Through the storage's public interface only (`upload`, then a read, then
 * `delete`), so a plugin's own storage is checked as the built-in ones are.
 * The file is a tiny image whose name says what it is, and is deleted at once,
 * whatever the read found. A failure names the variables the storage reads
 * that are not set, and never a value. The server log is told what kind of
 * failure it was (the error's name, code and HTTP status), never the storage's
 * own message, which may quote a key, an address or an account.
 *
 * @module storage/setup-check
 * @experimental The setup card is new, and these shapes may change before it settles.
 */

import { createHash, randomUUID } from "node:crypto";

import { getNextlyLogger } from "../observability/logger";

import { withDeadline } from "./fetch-stored-bytes";
import { readStoredMediaBytes } from "./read-stored-media";
import type { IStorageAdapter } from "./types";

/** The `nextly_meta` key holding the last successful check, for the whole site. */
export const STORAGE_CHECK_KEY = "setup.storage-check";

/**
 * Which storage a check went through: its type, and where it points (a digest
 * of the address it serves a file from), so moving to another bucket or
 * endpoint of the same type is a storage not yet checked.
 */
export interface StoragePlace {
  storage: string;
  place?: string;
}

/** What the last successful check recorded: the storage it went through, and when. */
interface StorageCheckRecord extends StoragePlace {
  at: string;
}

/** The path whose address says where a storage points; never written. */
const PLACE_PROBE = "nextly-storage-check";

/** The media storage's two answers a check's route is made of. */
interface MediaStorageRoutes {
  getAdapterForCollection(collection: string): IStorageAdapter;
  getCollectionConfig(collection: string): { prefix?: string } | undefined;
}

/** Where the media collection's uploads go: the storage, and its folder there. */
export interface MediaUploadRoute {
  adapter: IStorageAdapter;
  folder?: string;
}

/**
 * The storage and folder the media collection's uploads go to. The check
 * writes there and the card reads where it points from there, so both ask
 * this one question the same way.
 */
export function mediaUploadRoute(media: MediaStorageRoutes): MediaUploadRoute {
  const adapter = media.getAdapterForCollection("media");
  const folder = media.getCollectionConfig("media")?.prefix;
  return folder === undefined ? { adapter } : { adapter, folder };
}

/**
 * Where `adapter` points, for uploads under `folder`: its type, and a digest
 * of the address it would serve a file from (the bucket, region and endpoint
 * it is set up with) and the folder. A key may reach one folder of a bucket
 * and not another, so a new folder is a place not yet checked. No address
 * that can be formed says nothing of where it points, and only its type is kept.
 */
export function storagePlace(
  adapter: IStorageAdapter,
  folder?: string
): StoragePlace {
  const { type } = storageInUse(adapter);
  try {
    const address = adapter.getPublicUrl(PLACE_PROBE);
    const digest = createHash("sha256").update(address);
    // A NUL between them: no address or folder holds one, so no two pairs
    // run together into the same text.
    if (folder !== undefined) digest.update("\u0000").update(folder);
    return {
      storage: type,
      place: digest.digest("hex").slice(0, 16),
    };
  } catch {
    return { storage: type };
  }
}

/**
 * The variable each storage reads its key from by default, whatever the
 * project's config: Vercel Blob's and UploadThing's own SDKs read these names
 * when the project passes no key. S3 has none: its keys are named by the
 * project (`AWS_REGION`, `R2_*`, `MINIO_*` and others), so a failure there
 * names no variable rather than one the site may not use. A plugin's own
 * storage names none either.
 */
const STORAGE_KEY_VARIABLES: Readonly<Record<string, readonly string[]>> = {
  "vercel-blob": ["BLOB_READ_WRITE_TOKEN"],
  uploadthing: ["UPLOADTHING_TOKEN"],
};

/** The storage in use, by its type and, where it gives one, its own name. */
export interface StorageInUse {
  type: string;
  name?: string;
}

/** A storage that could not say what it is. */
const UNKNOWN_STORAGE: StorageInUse = { type: "unknown" };

/**
 * The storage `adapter` is, as it says itself. A storage that throws while
 * naming itself (a plugin's, checking its configuration as it does) is
 * `unknown`, never a throw: its message may quote a key, and a throw here
 * would carry it past the check to the route's error log.
 */
export function storageInUse(adapter: IStorageAdapter): StorageInUse {
  try {
    const info = adapter.getInfo?.();
    const type = info?.type ?? adapter.getType();
    return info?.name === undefined ? { type } : { type, name: info.name };
  } catch {
    return UNKNOWN_STORAGE;
  }
}

/**
 * Where a check stopped: writing the file, reading it back (or finding other
 * bytes than were written), or deleting it.
 */
export type StorageCheckStage = "write" | "read" | "delete";

/**
 * A check's outcome. A failure names the stage it stopped at and, for a write
 * that failed, the variables the storage reads its key from that are not set,
 * by name only: a read or a delete that fails got past the key, so naming a
 * variable then would send someone to change the wrong one.
 */
export type StorageCheckOutcome =
  | { ok: true }
  | { ok: false; stage: StorageCheckStage; missing: string[] };

/** At most this much is read back: the file is a line of text. */
const MAX_READ_BYTES = 1024;

/** How long each call to the storage may take before the check gives up on it. */
const CALL_DEADLINE_MS = 10_000;

/** Where the check writes, and how long it waits on each call. */
export interface StorageCheckOptions {
  /** The folder the media collection keeps its files in (its `prefix`), as an upload writes to. */
  folder?: string;
  /** How long each call may take; ten seconds unless a test says. */
  deadlineMs?: number;
}

/** The variables `type` reads that `env` does not set, in the order the storage reads them. */
export function missingKeyVariables(
  type: string,
  env: Readonly<Record<string, string | undefined>>
): string[] {
  // Only the storages listed: a type such as "constructor" names nothing.
  const names = Object.hasOwn(STORAGE_KEY_VARIABLES, type)
    ? STORAGE_KEY_VARIABLES[type]
    : undefined;
  return (names ?? []).filter(name => (env[name] ?? "").trim() === "");
}

/**
 * The check's own findings, in words this module wrote: the only failures whose
 * message is logged.
 */
const OWN_FINDINGS = new WeakSet<Error>();

/** A failure the check found itself, such as a file still there after its delete. */
function finding(words: string): Error {
  const found = new Error(words);
  OWN_FINDINGS.add(found);
  return found;
}

/**
 * The file the check writes: a valid 1×1 transparent PNG, sent as `image/png`
 * under a `.png` name, as an image upload is, so a storage or bucket policy that
 * admits files by type, extension or image bytes is checked on what images are.
 * Its name, `nextly-storage-check-<uuid>.png`, says what it is.
 */
const CHECK_IMAGE = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==",
  "base64"
);

/** A name or code as an SDK sets one: an identifier, never prose. */
const IDENTIFIER = /^[A-Za-z][A-Za-z0-9_.-]{0,63}$/;

/** An HTTP status as a number in range, or nothing. */
function httpStatus(value: unknown): number | undefined {
  return typeof value === "number" &&
    Number.isInteger(value) &&
    value >= 100 &&
    value <= 599
    ? value
    : undefined;
}

/** An identifier, or nothing: a name or code a storage filled with prose is left out. */
function identifier(value: unknown): string | undefined {
  return typeof value === "string" && IDENTIFIER.test(value)
    ? value
    : undefined;
}

/** The fields of a storage's error an SDK sets as identifiers and numbers. */
interface ErrorFields {
  name?: unknown;
  code?: unknown;
  status?: unknown;
  statusCode?: unknown;
  $metadata?: { httpStatusCode?: unknown };
}

/** The HTTP status a storage's error carries, wherever its SDK puts it. */
function statusOf(fields: ErrorFields): number | undefined {
  return (
    httpStatus(fields.$metadata?.httpStatusCode) ??
    httpStatus(fields.status) ??
    httpStatus(fields.statusCode)
  );
}

/**
 * What the server log may hold of a storage's failure: the kind of failure it
 * was, from fields an SDK sets as identifiers and numbers (the error's name, its
 * code, its HTTP status), never its message. A storage's message may quote a
 * key of any length or shape, so no rule for finding one in prose is complete;
 * leaving the prose out is. The check's own findings keep their words.
 */
function failureFields(error: unknown): Record<string, string | number> {
  if (error instanceof Error && OWN_FINDINGS.has(error)) {
    return { finding: error.message };
  }
  if (typeof error !== "object" || error === null) {
    return { error: typeof error };
  }
  const fields: ErrorFields = error;
  const code = identifier(fields.code) ?? httpStatus(fields.code);
  const status = statusOf(fields);
  return {
    error: identifier(fields.name) ?? "unnamed",
    ...(code === undefined ? {} : { code }),
    ...(status === undefined ? {} : { status }),
  };
}

/** Logs what kind of failure a stage met, for the operator: never sent to the browser. */
function logFailure(
  storage: StorageInUse,
  stage: StorageCheckStage,
  error: unknown
): void {
  getNextlyLogger().warn({
    kind: "storage-setup-check-failed",
    storage: storage.type,
    stage,
    ...failureFields(error),
  });
}

/**
 * Whether the file at `path` is still there after its delete. Asked through
 * the storage's own `read` where it has one, which says missing only when the
 * store says so and rejects for anything else: the built-in cloud storages'
 * `exists` answers false for any failed lookup, so an outage would pass for a
 * deletion. A storage without `read` is asked through `exists`.
 */
async function stillThere(
  adapter: IStorageAdapter,
  path: string
): Promise<boolean> {
  if (typeof adapter.read !== "function") return adapter.exists(path);
  return (await readStoredMediaBytes(adapter, path, MAX_READ_BYTES)) !== null;
}

/**
 * Writes one small file through `adapter`, under the media collection's own
 * folder as an upload is, reads it back and deletes it. Succeeds only when the
 * bytes read back are the ones written and the file is gone afterwards. The
 * file is deleted whatever the read found. Each call is given up on after a
 * deadline, so a storage that hangs fails the check rather than holding it.
 */
export async function checkStorage(
  adapter: IStorageAdapter,
  env: Readonly<Record<string, string | undefined>> = process.env,
  { folder, deadlineMs = CALL_DEADLINE_MS }: StorageCheckOptions = {}
): Promise<StorageCheckOutcome> {
  const storage = storageInUse(adapter);
  const bounded = <T>(work: Promise<T>): Promise<T> =>
    withDeadline(work, AbortSignal.timeout(deadlineMs));
  const failed = (
    stage: StorageCheckStage,
    error: unknown
  ): StorageCheckOutcome => {
    logFailure(storage, stage, error);
    return {
      ok: false,
      stage,
      missing: stage === "write" ? missingKeyVariables(storage.type, env) : [],
    };
  };

  const id = randomUUID();
  const body = CHECK_IMAGE;
  let path: string;
  // Called inside an async function, so a storage that throws before it
  // returns a promise (checking its keys first, say) fails as a rejection
  // does: through `failed`, logged by its kind alone, never past the check.
  const uploading = (async () =>
    adapter.upload(body, {
      filename: `nextly-storage-check-${id}.png`,
      mimeType: "image/png",
      // Named as every image upload names it, so a storage that picks its
      // namespace or policy by collection is checked on the path images take.
      collection: "media",
      ...(folder === undefined ? {} : { folder }),
    }))();
  try {
    ({ path } = await bounded(uploading));
  } catch (error) {
    // Given up on, the upload may still land: its file is deleted once it does,
    // so a slow storage is never left holding one.
    void uploading
      .then(landed => adapter.delete(landed.path))
      .catch(() => undefined);
    return failed("write", error);
  }

  let readError: unknown;
  try {
    const read = await bounded(
      readStoredMediaBytes(adapter, path, MAX_READ_BYTES)
    );
    if (read === null || !read.equals(body)) {
      readError = finding(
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
    await bounded(adapter.delete(path));
    if (await bounded(stillThere(adapter, path))) {
      deleteError = finding("the file is still there after it was deleted");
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

/** Records a successful check through `checked` at `now`, for the whole site. */
export async function recordStorageCheck(
  meta: Pick<MetaStore, "set">,
  checked: StoragePlace,
  now: Date
): Promise<void> {
  const record: StorageCheckRecord = { ...checked, at: now.toISOString() };
  await meta.set(STORAGE_CHECK_KEY, record);
}

/**
 * The storage the last successful check went through, or `undefined` when no
 * check has succeeded (or the record is not one this release wrote).
 */
export async function lastCheckedStorage(
  meta: Pick<MetaStore, "get">
): Promise<StoragePlace | undefined> {
  const record = await meta.get<Partial<StorageCheckRecord>>(STORAGE_CHECK_KEY);
  if (typeof record?.storage !== "string") return undefined;
  return typeof record.place === "string"
    ? { storage: record.storage, place: record.place }
    : { storage: record.storage };
}
