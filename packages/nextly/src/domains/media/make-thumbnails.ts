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
 * named, with why, and the run goes on with the next; one in a format the
 * image library cannot read is named apart, as skipped, since nothing the
 * operator does to it would let a later run make it.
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
 * resized copies' limit itself, so one huge image cannot hold hundreds of
 * megabytes while it is decoded, and the two never disagree.
 */
export const MAKE_THUMBNAILS_PIXEL_LIMIT = COPY_PIXEL_LIMIT;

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

/** What a run did. */
export interface MakeThumbnailsReport {
  /** Items given their admin thumbnails. */
  made: number;
  /** Items left as they were, each with why. */
  failed: UnfilledItem[];
  /**
   * Items in a format the image library cannot read, left as they were: not
   * failures, since no change to them lets a later run make them.
   */
  skipped: UnfilledItem[];
  /** Items deleted or replaced while their thumbnails were made: nothing recorded. */
  changed: number;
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

/** The item's name in a report: the name it was uploaded under. */
function nameOf(item: ItemToFill): string {
  return item.originalFilename || item.filename.split("/").pop() || item.id;
}

/** What making from an original came to: what was made, or why not. */
type Made =
  | {
      ok: true;
      made: NonNullable<
        Awaited<ReturnType<ImageProcessor["uploadDerivatives"]>>
      >;
    }
  | { ok: false; reason: string; skip?: true };

/**
 * Read the item's original, check it is within the pixel limit, and make it as
 * an upload makes it; or why it could not be.
 */
async function madeFromOriginal(
  deps: MakeThumbnailsDeps,
  item: ItemToFill
): Promise<Made> {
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
    return { ok: false, reason: "its file could not be read from storage" };
  }
  if (bytes === null) {
    return { ok: false, reason: "its file is missing from storage" };
  }
  const metadata = await deps.images.getMetadata(bytes).catch(() => null);
  if (!metadata || !metadata.width || !metadata.height) {
    return {
      ok: false,
      reason: "its file is not an image the image library can read",
      skip: true,
    };
  }
  if (metadata.width * metadata.height > MAKE_THUMBNAILS_PIXEL_LIMIT) {
    return {
      ok: false,
      reason: `it is past the image library's limit of ${MAKE_THUMBNAILS_PIXEL_LIMIT} pixels`,
    };
  }
  // Caught as the upload catches it: a decode can still throw past a header
  // that read cleanly, and that is this item's failure, not the run's.
  let made: Awaited<ReturnType<ImageProcessor["uploadDerivatives"]>>;
  try {
    made = await deps.images.uploadDerivatives(bytes);
  } catch (error) {
    deps.logger.warn(
      `[media make-thumbnails] Could not make thumbnails for media item ${item.id}`,
      { mediaId: item.id, error: errorForLog(error) }
    );
    return { ok: false, reason: "its file could not be made into thumbnails" };
  }
  if (made === null) {
    return { ok: false, reason: "there is no image processing" };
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

/**
 * Record the stored thumbnails and the color on the item, in a transaction
 * holding its row, only while it still holds the file they were made from
 * and still lacks each one. A thumbnail it gained meanwhile is kept, and this
 * run's copy of it removed. When the item is gone or its file was replaced,
 * or the transaction fails, nothing is recorded and every file stored is
 * removed.
 */
async function recordIfStillCurrent(
  deps: MakeThumbnailsDeps,
  item: ItemToFill,
  urls: Partial<Record<AdminThumbnailBox, string>>,
  stored: readonly UploadResult[],
  mainColor: string | null
): Promise<Recorded> {
  const where = { and: [{ column: "id", op: "=" as const, value: item.id }] };
  let outcome: { recorded: Recorded; unused: readonly UploadResult[] };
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
    // the run; what was stored for it is removed, as no row names it.
    deps.logger.warn(
      `[media make-thumbnails] Could not record the thumbnails of media item ${item.id}`,
      { mediaId: item.id, error: errorForLog(error) }
    );
    outcome = { recorded: "failed", unused: stored };
  }
  await removeStored(deps, item, outcome.unused);
  return outcome.recorded;
}

/**
 * Give one item its missing admin thumbnails, adding to `report` what came
 * of it.
 */
async function fillOne(
  deps: MakeThumbnailsDeps,
  item: ItemToFill,
  report: MakeThumbnailsReport
): Promise<void> {
  const fail = (reason: string) =>
    report.failed.push({ id: item.id, name: nameOf(item), reason });
  const boxes = missingBoxes(item);
  const result = await madeFromOriginal(deps, item);
  if (!result.ok) {
    if (result.skip) {
      report.skipped.push({
        id: item.id,
        name: nameOf(item),
        reason: result.reason,
      });
      return;
    }
    return void fail(result.reason);
  }
  if (boxes.some(box => !result.made.adminThumbnails[box])) {
    return void fail("its file could not be made into thumbnails");
  }
  const { urls, stored } = await storeAdminThumbnails(
    deps,
    result.made,
    nameOf(item),
    item.id,
    { boxes, wording: WORDING }
  );
  if (boxes.some(box => !urls[box])) {
    await removeStored(deps, item, stored);
    return void fail("its thumbnails could not be stored");
  }
  switch (
    await recordIfStillCurrent(deps, item, urls, stored, result.made.mainColor)
  ) {
    case "recorded":
      report.made += 1;
      return;
    case "changed":
      report.changed += 1;
      return;
    case "failed":
      return void fail("its thumbnails could not be recorded in the database");
    case "had them":
      // Another run gave it them meanwhile: nothing of this one is kept.
      return;
  }
}

/**
 * Give every image item lacking an admin thumbnail its thumbnails and main
 * color, one item at a time, reading a page of items at a time.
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
  };
  for await (const page of pagesOf<ItemToFill>(
    deps.adapter,
    options.pageSize ?? MAKE_THUMBNAILS_PAGE,
    COLUMNS
  )) {
    for (const item of page) await fillOne(deps, item, report);
  }
  return report;
}

/**
 * `nextly media make-thumbnails`: refuse without image processing; with
 * `dryRun`, say how many items would be given thumbnails and change nothing;
 * else give them and say what came of it. Each line goes to `say`, and none
 * holds a URL or a credential: items are named by their name and id. Answers
 * the exit code, as `nextly media remove-sizes` does: 1 when there is no image
 * processing or any item could not be done, else 0. An item in a format the
 * library cannot read is named as skipped and does not make it 1: no change to
 * it would let a run make it, so it would otherwise fail every run.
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
  if (!(await deps.images.canProcess())) {
    say(
      `Thumbnails need the image library, which this install does not have. Add it with \`${SHARP_INSTALL_COMMAND}\`, then run this again. Nothing was changed.`
    );
    return 1;
  }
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
    return 0;
  }
  const report = await makeThumbnails(deps, { pageSize: options.pageSize });
  // The one line an operator reads first counts the skips too, so an image
  // left without thumbnails is never only in the list below it.
  const skips =
    report.skipped.length > 0
      ? `; ${report.skipped.length} skipped (can't read)`
      : "";
  say(`Gave ${report.made} image item(s) their admin thumbnails${skips}.`);
  if (report.changed > 0) {
    say(
      `${report.changed} item(s) were deleted or had their file replaced while their thumbnails were made; nothing was recorded for them, and the files made for them were removed.`
    );
  }
  if (report.skipped.length > 0) {
    say(
      `${report.skipped.length} item(s) are in a format the image library cannot read, and were skipped:`
    );
    for (const item of report.skipped) say(`  ${item.name} (${item.id})`);
  }
  if (report.failed.length === 0) return 0;
  say(`${report.failed.length} item(s) could not be given thumbnails:`);
  for (const item of report.failed) {
    say(`  ${item.name} (${item.id}): ${item.reason}`);
  }
  say(
    "They are left as they were. Fix what each line says and run this again."
  );
  return 1;
}
