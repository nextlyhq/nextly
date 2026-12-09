/**
 * Giving images uploaded before admin thumbnails existed their two admin
 * thumbnails and main color, from their originals: what
 * `nextly media make-thumbnails` does, run once by an operator after
 * upgrading.
 *
 * It pages through the image items that lack an admin thumbnail by id, a page
 * at a time, and works through one item at a time, so what it holds does not
 * grow with the library: one original at a time, read back from storage with
 * the bound the resized copies read under (an item's own recorded size, which
 * the upload's size limit already held, or the default read cap). It refuses one past the
 * copies' pixel limit, makes it as an upload makes it, and stores only the
 * admin thumbnails the item lacks: the 480 px thumbnail of an existing item is
 * never remade. It records them only if the item still holds the file it read
 * and still lacks them, in a transaction holding the item's row; otherwise
 * what it stored is removed again, so an item deleted or replaced meanwhile
 * keeps no file of this run. An item that cannot be done is left as it is and
 * named, with why, and the run goes on with the next. One whose file the
 * image library cannot read, cannot decode, or is past the pixel limit is
 * named apart, as skipped: the same file would stop every later run the same
 * way, so it does not fail the run. A run whose storage reads keep failing
 * stops early rather than trying every item against a storage that answers
 * none.
 *
 * Run again, it finds only the items still lacking them, so a stopped run
 * picks up where it left off and an item already done is never touched.
 *
 * @module domains/media/make-thumbnails
 */
import type { DrizzleAdapter } from "@nextlyhq/adapter-drizzle";

import {
  storeAdminThumbnails,
  type DerivedFileWording,
  type UploadDerivativesDeps,
} from "../../services/media/upload-derivatives";
import { DEFAULT_READ_MAX_BYTES } from "../../storage/fetch-stored-bytes";
import {
  ADMIN_THUMBNAIL_BOXES,
  COPY_PIXEL_LIMIT,
  type AdminThumbnailBox,
  type ImageProcessor,
} from "../../storage/image-processor";
import {
  readStoredMediaBytes,
  type StoredMediaSource,
} from "../../storage/read-stored-media";
import { SHARP_INSTALL_COMMAND } from "../../storage/sharp-loader";
import type { UploadResult } from "../../storage/types";
import { isImageMimeType } from "../../types/media";

import { errorForLog } from "./remove-stored-files";

/**
 * The most pixels an original may have to be made into thumbnails here: the
 * resized copies' limit, so one huge image cannot hold hundreds of megabytes
 * of a CLI process while it is decoded. An upload makes its thumbnails under
 * the image library's own, higher default (about 268 megapixels), so an
 * image between the two has thumbnails when uploaded now but is skipped
 * here, named with this limit as its reason.
 */
export const MAKE_THUMBNAILS_PIXEL_LIMIT = COPY_PIXEL_LIMIT;

/**
 * Storage reads that may fail in a row before the run stops: past this many,
 * the storage itself is the likelier cause (a wrong bucket, credentials or
 * address), and every further item would only fail the same way.
 */
export const MAKE_THUMBNAILS_STORAGE_FAILURES_TO_STOP = 20;

/** The most items each list of the report prints, the rest counted. */
export const MAKE_THUMBNAILS_LISTED = 50;

/**
 * Why an item was skipped, as the summary line counts it: its file has no
 * header the image library can read, is past the pixel limit, or could not be
 * decoded into thumbnails. Each is a fact of the file itself, so the same file
 * would be skipped by every later run.
 */
export type SkipKind = "can't read" | "over the pixel limit" | "can't decode";

/** The reason each kind of skip gives, in the list of skipped items. */
const SKIP_REASONS: Record<SkipKind, string> = {
  "can't read": "its file is not an image the image library can read",
  "over the pixel limit": `it is over the ${MAKE_THUMBNAILS_PIXEL_LIMIT / 1_000_000} MP limit for thumbnails`,
  "can't decode": "its file could not be decoded",
};

/**
 * How the image library refuses a header past its own pixel limit: such an
 * image is over this run's limit too, not unreadable.
 */
const PAST_THE_LIBRARYS_LIMIT = /exceeds pixel limit/i;

/** How this run's warnings name it, and what became of an item. */
const WORDING: DerivedFileWording = {
  source: "[media make-thumbnails]",
  outcome: "left it as it was",
};

/** Items read per page: a bounded read, worked through one item at a time. */
export const MAKE_THUMBNAILS_PAGE = 50;

/** A media item as this reads it: what working out its thumbnails needs. */
interface ItemToFill {
  id: string;
  filename: string;
  originalFilename: string | null;
  mimeType: string;
  size: number;
  thumbnail96Url: string | null;
  thumbnail320Url: string | null;
  mainColor: string | null;
}

/** What making thumbnails needs: the database, the storage and the image tools. */
export interface MakeThumbnailsDeps {
  adapter: Pick<DrizzleAdapter, "select" | "transaction">;
  /** Where the originals are read from, and the made files stored and removed. */
  storage: UploadDerivativesDeps["storage"] & {
    delete(filePath: string, collection?: string): Promise<void>;
  };
  /** The media collection's adapter, which can read a stored original back. */
  source: StoredMediaSource;
  images: Pick<
    ImageProcessor,
    "uploadDerivatives" | "getMetadata" | "canProcess"
  >;
  logger: UploadDerivativesDeps["logger"];
}

/** An item that could not be given its thumbnails, and why. */
export interface UnfilledItem {
  id: string;
  name: string;
  reason: string;
}

/** An item skipped for a fact of its file, and which. */
export interface SkippedItem extends UnfilledItem {
  kind: SkipKind;
}

/** What a run did. */
export interface MakeThumbnailsReport {
  /** Items given their admin thumbnails. */
  made: number;
  /** Items left as they were, each with why. */
  failed: UnfilledItem[];
  /**
   * Items whose file stops them (`SkipKind`), left as they were: not
   * failures, since the same file would stop every later run.
   */
  skipped: SkippedItem[];
  /** Items deleted or replaced while their thumbnails were made: nothing recorded. */
  changed: number;
  /**
   * Whether the run stopped early, after
   * `MAKE_THUMBNAILS_STORAGE_FAILURES_TO_STOP` storage reads failed in a row.
   */
  stopped: boolean;
}

/** The condition naming an image item that lacks an admin thumbnail. */
const LACKS_A_THUMBNAIL = {
  and: [
    { column: "mimeType", op: "LIKE" as const, value: "image/%" },
    {
      or: [
        { column: "thumbnail96Url", op: "IS NULL" as const },
        { column: "thumbnail320Url", op: "IS NULL" as const },
      ],
    },
  ],
};

const COLUMNS = [
  "id",
  "filename",
  "originalFilename",
  "mimeType",
  "size",
  "thumbnail96Url",
  "thumbnail320Url",
  "mainColor",
];

/**
 * The next page of media items lacking an admin thumbnail, after the id
 * `after`, in id order, with `columns`. Paged by id rather than by offset, so
 * an item done meanwhile (and so no longer lacking them) moves no later item;
 * the next page starts past the last id read, whatever became of it.
 */
function pageAfter<T>(
  adapter: MakeThumbnailsDeps["adapter"],
  after: string | undefined,
  limit: number,
  columns: readonly string[]
): Promise<T[]> {
  return adapter.select<T>("media", {
    columns: [...columns],
    where:
      after === undefined
        ? LACKS_A_THUMBNAIL
        : {
            and: [
              ...LACKS_A_THUMBNAIL.and,
              { column: "id", op: ">" as const, value: after },
            ],
          },
    orderBy: [{ column: "id", direction: "asc" }],
    limit,
  });
}

/**
 * Every page of media items lacking an admin thumbnail, in id order, each
 * narrowed to the image types an upload makes thumbnails for.
 */
async function* pagesOf<T extends { id: string; mimeType: string }>(
  adapter: MakeThumbnailsDeps["adapter"],
  pageSize: number,
  columns: readonly string[]
): AsyncGenerator<T[]> {
  let after: string | undefined;
  for (;;) {
    const page = await pageAfter<T>(adapter, after, pageSize, columns);
    // The types an upload makes thumbnails for, as the upload asks it.
    yield page.filter(row => isImageMimeType(row.mimeType));
    if (page.length < pageSize) return;
    after = String(page[page.length - 1].id);
  }
}

/**
 * How many image items lack an admin thumbnail: what `--dry-run` reports. Read
 * a page at a time, as the run itself reads them.
 */
export async function countItemsLackingThumbnails(
  adapter: MakeThumbnailsDeps["adapter"],
  pageSize: number = MAKE_THUMBNAILS_PAGE
): Promise<number> {
  let count = 0;
  for await (const page of pagesOf<{ id: string; mimeType: string }>(
    adapter,
    pageSize,
    ["id", "mimeType"]
  )) {
    count += page.length;
  }
  return count;
}

/** The squares an item lacks a thumbnail for. */
function missingBoxes(item: ItemToFill): AdminThumbnailBox[] {
  return ADMIN_THUMBNAIL_BOXES.filter(box =>
    box === 96 ? !item.thumbnail96Url : !item.thumbnail320Url
  );
}

/**
 * Whether `code` is a C0 or C1 control character, or DEL: printed, each acts
 * on the terminal (an escape sequence, a carriage return) rather than showing.
 */
function isControlCharacter(code: number): boolean {
  return code < 0x20 || (code >= 0x7f && code <= 0x9f);
}

/**
 * The item's name in a report: the name it was uploaded under, with any
 * control character left out. The name is whatever the uploader's file was
 * called, so it is never let act on the operator's terminal.
 */
function nameOf(item: ItemToFill): string {
  const name =
    item.originalFilename || item.filename.split("/").pop() || item.id;
  return Array.from(name)
    .filter(character => !isControlCharacter(character.codePointAt(0) ?? 0))
    .join("");
}

/** What making from an original came to: what was made, or why not. */
type Made =
  | {
      ok: true;
      made: NonNullable<
        Awaited<ReturnType<ImageProcessor["uploadDerivatives"]>>
      >;
    }
  | { ok: false; skip: SkipKind }
  | { ok: false; skip?: undefined; reason: string; storageRead?: true };

/** Skipped, for a fact of the file itself. */
const skippedFor = (kind: SkipKind): Made => ({ ok: false, skip: kind });

/**
 * The item's original, read back from storage under the bound the resized
 * copies read under; or why it could not be.
 */
async function readOriginal(
  deps: MakeThumbnailsDeps,
  item: ItemToFill
): Promise<Buffer | Made> {
  let bytes: Buffer | null;
  try {
    bytes = await readStoredMediaBytes(
      deps.source,
      item.filename,
      Math.max(DEFAULT_READ_MAX_BYTES, item.size)
    );
  } catch (error) {
    // The cause (a timeout, a refused address, the byte cap) goes to the log,
    // with any credential in it stripped; the report names only the item.
    deps.logger.warn(
      `[media make-thumbnails] Could not read the file of media item ${item.id}`,
      { mediaId: item.id, error: errorForLog(error) }
    );
    return {
      ok: false,
      reason: "its file could not be read from storage",
      storageRead: true,
    };
  }
  return bytes ?? { ok: false, reason: "its file is missing from storage" };
}

/**
 * Why the original's header stops it, read before anything is decoded: no
 * header the image library can read, or more pixels than the limit. Null when
 * it may be made.
 */
async function headerSkip(
  deps: MakeThumbnailsDeps,
  bytes: Buffer
): Promise<SkipKind | null> {
  let metadata: Awaited<ReturnType<ImageProcessor["getMetadata"]>>;
  try {
    metadata = await deps.images.getMetadata(bytes);
  } catch (error) {
    return PAST_THE_LIBRARYS_LIMIT.test(errorForLog(error))
      ? "over the pixel limit"
      : "can't read";
  }
  if (!metadata || !metadata.width || !metadata.height) return "can't read";
  return metadata.width * metadata.height > MAKE_THUMBNAILS_PIXEL_LIMIT
    ? "over the pixel limit"
    : null;
}

/**
 * Read the item's original, check its header is readable and within the pixel
 * limit, and make it as an upload makes it; or why it could not be.
 */
async function madeFromOriginal(
  deps: MakeThumbnailsDeps,
  item: ItemToFill
): Promise<Made> {
  const bytes = await readOriginal(deps, item);
  if (!Buffer.isBuffer(bytes)) return bytes;
  const skip = await headerSkip(deps, bytes);
  if (skip) return skippedFor(skip);
  // A decode can still fail past a header that read cleanly (a truncated or
  // corrupt file): the upload's maker leaves out every part it could not
  // make, and is caught here should it throw. Either way it is the file's.
  let made: Awaited<ReturnType<ImageProcessor["uploadDerivatives"]>>;
  try {
    made = await deps.images.uploadDerivatives(bytes);
  } catch (error) {
    deps.logger.warn(
      `[media make-thumbnails] Could not make thumbnails for media item ${item.id}`,
      { mediaId: item.id, error: errorForLog(error) }
    );
    return skippedFor("can't decode");
  }
  if (made === null) {
    return { ok: false, reason: "there is no image processing" };
  }
  if (missingBoxes(item).some(box => !made.adminThumbnails[box])) {
    return skippedFor("can't decode");
  }
  return { ok: true, made };
}

/** Remove files this run stored for an item, which no record will name. */
async function removeStored(
  deps: MakeThumbnailsDeps,
  item: ItemToFill,
  files: readonly UploadResult[]
): Promise<void> {
  for (const file of files) {
    try {
      await deps.storage.delete(file.path, "media");
    } catch {
      deps.logger.warn(
        `[media make-thumbnails] Could not remove a thumbnail made for media item ${item.id}`,
        { mediaId: item.id }
      );
    }
  }
}

/**
 * What recording an item's thumbnails came to: written; nothing to write, as
 * it had gained them all meanwhile; nothing written, as it was deleted or its
 * file replaced; or the database could not be asked.
 */
type Recorded = "recorded" | "had them" | "changed" | "failed";

/**
 * The fields of the row as it is now that this run may fill: only those still
 * empty, so a thumbnail or color it gained meanwhile is never overwritten.
 * `kept` lists the stored thumbnail URLs the record will name.
 */
function fieldsToFill(
  now: ItemToFill,
  urls: Partial<Record<AdminThumbnailBox, string>>,
  mainColor: string | null
): { changes: Record<string, unknown>; kept: string[] } {
  const changes: Record<string, unknown> = {};
  const kept: string[] = [];
  if (urls[96] && !now.thumbnail96Url) {
    changes.thumbnail96Url = urls[96];
    kept.push(urls[96]);
  }
  if (urls[320] && !now.thumbnail320Url) {
    changes.thumbnail320Url = urls[320];
    kept.push(urls[320]);
  }
  if (mainColor && !now.mainColor) changes.mainColor = mainColor;
  return { changes, kept };
}

/** The condition naming the one media item `id`. */
const itemWithId = (id: string) => ({
  and: [{ column: "id", op: "=" as const, value: id }],
});

/** What recording came to, and the files this run stored that no row names. */
interface RecordOutcome {
  recorded: Recorded;
  unused: readonly UploadResult[];
}

/**
 * What a failed record transaction came to, read back from the row itself.
 * An error can arrive after the commit reached the database (a connection
 * dropped while its answer was on the way), so the row may name this run's
 * files although the transaction reported failure. It is read again in a
 * transaction of its own that first takes the row's lock: a commit still on
 * its way holds that lock until it lands or is rolled back, so the read waits
 * for its outcome, where a plain read would see the row as it was before it
 * and take every file for unused. Only the files the row then does not name
 * are unused. A row that cannot be read (the lock wait times out, the
 * database is gone) keeps every file: a file no row names costs storage,
 * while one removed that a row names breaks the item's thumbnail for good,
 * since an item with both is never selected again.
 */
async function afterFailedRecord(
  deps: MakeThumbnailsDeps,
  item: ItemToFill,
  stored: readonly UploadResult[]
): Promise<RecordOutcome> {
  let now: ItemToFill | undefined;
  try {
    now = await deps.adapter.transaction(async tx => {
      await tx.lockRow("media", item.id);
      const [row] = await tx.select<ItemToFill>("media", {
        columns: COLUMNS,
        where: itemWithId(item.id),
      });
      return row;
    });
  } catch (error) {
    deps.logger.warn(
      `[media make-thumbnails] Could not read media item ${item.id} back after its record failed; kept the thumbnails made for it`,
      { mediaId: item.id, error: errorForLog(error) }
    );
    return { recorded: "failed", unused: [] };
  }
  const named = new Set([now?.thumbnail96Url, now?.thumbnail320Url]);
  const unused = stored.filter(file => !named.has(file.url));
  // The update writes every thumbnail it records at once, so one named
  // means the commit landed.
  return {
    recorded: unused.length < stored.length ? "recorded" : "failed",
    unused,
  };
}

/**
 * Record the stored thumbnails and the color on the item, in a transaction
 * holding its row, only while it still holds the file they were made from
 * and still lacks each one. A thumbnail it gained meanwhile is kept, and this
 * run's copy of it removed. When the item is gone or its file was replaced,
 * nothing is recorded and every file stored is removed; when the transaction
 * fails, the row is read back (`afterFailedRecord`) to know which to remove.
 */
async function recordIfStillCurrent(
  deps: MakeThumbnailsDeps,
  item: ItemToFill,
  urls: Partial<Record<AdminThumbnailBox, string>>,
  stored: readonly UploadResult[],
  mainColor: string | null
): Promise<Recorded> {
  const where = itemWithId(item.id);
  let outcome: RecordOutcome;
  try {
    outcome = await deps.adapter.transaction(async tx => {
      await tx.lockRow("media", item.id);
      const [now] = await tx.select<ItemToFill>("media", {
        columns: COLUMNS,
        where,
      });
      if (!now || now.filename !== item.filename) {
        return { recorded: "changed" as const, unused: stored };
      }
      const { changes, kept } = fieldsToFill(now, urls, mainColor);
      const unused = stored.filter(file => !kept.includes(file.url));
      if (kept.length === 0) return { recorded: "had them" as const, unused };
      await tx.update("media", changes, where);
      return { recorded: "recorded" as const, unused };
    });
  } catch (error) {
    // A lock wait, a deadlock or a dropped connection fails this item, not
    // the run; the row says which of its files to remove.
    deps.logger.warn(
      `[media make-thumbnails] Could not record the thumbnails of media item ${item.id}`,
      { mediaId: item.id, error: errorForLog(error) }
    );
    outcome = await afterFailedRecord(deps, item, stored);
  }
  await removeStored(deps, item, outcome.unused);
  return outcome.recorded;
}

/**
 * Give one item its missing admin thumbnails, adding to `report` what came
 * of it. Answers whether its file could not be read from storage, which the
 * run counts toward stopping early.
 */
async function fillOne(
  deps: MakeThumbnailsDeps,
  item: ItemToFill,
  report: MakeThumbnailsReport
): Promise<boolean> {
  const name = nameOf(item);
  const fail = (reason: string) =>
    void report.failed.push({ id: item.id, name, reason });
  const result = await madeFromOriginal(deps, item);
  if (!result.ok) {
    if (result.skip) {
      const { skip: kind } = result;
      report.skipped.push({
        id: item.id,
        name,
        reason: SKIP_REASONS[kind],
        kind,
      });
      return false;
    }
    fail(result.reason);
    return result.storageRead === true;
  }
  const boxes = missingBoxes(item);
  const { urls, stored } = await storeAdminThumbnails(
    deps,
    result.made,
    name,
    item.id,
    { boxes, wording: WORDING }
  );
  if (boxes.some(box => !urls[box])) {
    await removeStored(deps, item, stored);
    fail("its thumbnails could not be stored");
    return false;
  }
  switch (
    await recordIfStillCurrent(deps, item, urls, stored, result.made.mainColor)
  ) {
    case "recorded":
      report.made += 1;
      break;
    case "changed":
      report.changed += 1;
      break;
    case "failed":
      fail("its thumbnails could not be recorded in the database");
      break;
    case "had them":
      // Another run gave it them meanwhile: nothing of this one is kept.
      break;
  }
  return false;
}

/**
 * Give every image item lacking an admin thumbnail its thumbnails and main
 * color, one item at a time, reading a page of items at a time. Stops early,
 * with `stopped` set, once `MAKE_THUMBNAILS_STORAGE_FAILURES_TO_STOP` storage
 * reads have failed in a row.
 */
export async function makeThumbnails(
  deps: MakeThumbnailsDeps,
  options: { pageSize?: number } = {}
): Promise<MakeThumbnailsReport> {
  const report: MakeThumbnailsReport = {
    made: 0,
    failed: [],
    skipped: [],
    changed: 0,
    stopped: false,
  };
  let readsFailedInARow = 0;
  for await (const page of pagesOf<ItemToFill>(
    deps.adapter,
    options.pageSize ?? MAKE_THUMBNAILS_PAGE,
    COLUMNS
  )) {
    for (const item of page) {
      const readFailed = await fillOne(deps, item, report);
      readsFailedInARow = readFailed ? readsFailedInARow + 1 : 0;
      if (readsFailedInARow >= MAKE_THUMBNAILS_STORAGE_FAILURES_TO_STOP) {
        report.stopped = true;
        return report;
      }
    }
  }
  return report;
}

/**
 * The summary line's count of skips: by kind, in `SKIP_REASONS` order, the
 * kind alone when there is one (`1 skipped (can't read)`).
 */
function skipsSaid(skipped: readonly SkippedItem[]): string {
  if (skipped.length === 0) return "";
  const kinds = (Object.keys(SKIP_REASONS) as SkipKind[])
    .map(kind => ({
      kind,
      n: skipped.filter(item => item.kind === kind).length,
    }))
    .filter(each => each.n > 0);
  const said =
    kinds.length === 1
      ? kinds[0].kind
      : kinds.map(each => `${each.n} ${each.kind}`).join(", ");
  return `; ${skipped.length} skipped (${said})`;
}

/**
 * Say each item of a list, the first `MAKE_THUMBNAILS_LISTED` of them, and how
 * many more there are: a library can hold thousands, and a terminal shows a
 * screen.
 */
function sayListed(
  say: (line: string) => void,
  items: readonly UnfilledItem[]
): void {
  for (const item of items.slice(0, MAKE_THUMBNAILS_LISTED)) {
    say(`  ${item.name} (${item.id}): ${item.reason}`);
  }
  if (items.length > MAKE_THUMBNAILS_LISTED) {
    say(`  and ${items.length - MAKE_THUMBNAILS_LISTED} more`);
  }
}

/**
 * `nextly media make-thumbnails`: with `dryRun`, say how many items would be
 * given thumbnails and change nothing, saying too when a real run would need
 * the image library first; else refuse without image processing, or give them
 * and say what came of it. Each line goes to `say`, and none holds a URL or a
 * credential: items are named by their name and id. Answers the exit code, as
 * `nextly media remove-sizes` does: 1 when a real run has no image processing,
 * any item could not be done, or the run stopped early; else 0. A skipped item
 * does not make it 1: the same file would stop every run, which would
 * otherwise all fail.
 */
export async function runMakeThumbnails(
  deps: MakeThumbnailsDeps,
  options: {
    dryRun: boolean;
    say: (line: string) => void;
    pageSize?: number;
  }
): Promise<number> {
  const { say } = options;
  const addTheLibrary = `Add it with \`${SHARP_INSTALL_COMMAND}\``;
  if (options.dryRun) {
    const count = await countItemsLackingThumbnails(
      deps.adapter,
      options.pageSize
    );
    say(
      count === 0
        ? "Every image item has its admin thumbnails. Nothing was changed."
        : `${count} image item(s) lack admin thumbnails and would be given them. Nothing was changed. Run again without --dry-run to make them.`
    );
    // Counting needs no image library; making them does, so say so now.
    if (count > 0 && !(await deps.images.canProcess())) {
      say(
        `Making them needs the image library, which this install does not have. ${addTheLibrary} first.`
      );
    }
    return 0;
  }
  if (!(await deps.images.canProcess())) {
    say(
      `Thumbnails need the image library, which this install does not have. ${addTheLibrary}, then run this again. Nothing was changed.`
    );
    return 1;
  }
  const report = await makeThumbnails(deps, { pageSize: options.pageSize });
  // The one line an operator reads first counts the skips too, so an image
  // left without thumbnails is never only in the list below it.
  say(
    `Gave ${report.made} image item(s) their admin thumbnails${skipsSaid(report.skipped)}.`
  );
  if (report.stopped) {
    say(
      `Stopped early: the last ${MAKE_THUMBNAILS_STORAGE_FAILURES_TO_STOP} files could not be read from storage, so the storage looks misconfigured. Check its settings (bucket, address, credentials), then run this again.`
    );
  }
  if (report.changed > 0) {
    say(
      `${report.changed} item(s) were deleted or had their file replaced while their thumbnails were made; nothing was recorded for them, and the files made for them were removed.`
    );
  }
  if (report.skipped.length > 0) {
    say(
      `${report.skipped.length} item(s) were skipped and left as they were; their files would stop any run the same way:`
    );
    sayListed(say, report.skipped);
  }
  if (report.failed.length === 0) return report.stopped ? 1 : 0;
  say(`${report.failed.length} item(s) could not be given thumbnails:`);
  sayListed(say, report.failed);
  say(
    "They are left as they were. Fix what each line says and run this again."
  );
  return 1;
}
