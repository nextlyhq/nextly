/**
 * `nextly media`, declared: its subcommands, arguments, options and help. Each
 * action is loaded from `./media` when it runs, so declaring the command loads
 * none of the media, storage or database code.
 *
 * @module cli/commands/media.command
 */
import { Command } from "commander";

import { withDryRun } from "../dry-run";
import { declareFirstLine, startLine } from "../first-line";
import { lazyAction } from "../lazy-action";

/**
 * `nextly media orphans [--apply]`: finds, and with --apply removes, the
 * upload-time thumbnails deletes before this release left in the media
 * storage, still publicly served. A dry run by default.
 *
 * `nextly media remove-sizes [--apply] [--drop]`: lists, and with --apply
 * removes, the image size files items stored before sizes were removed, then
 * clears each item's sizes; with --drop as well it then drops the column and
 * the table. A dry run by default.
 *
 * `nextly media reindex-usage`: rebuilds the record of where each media item
 * is used from the stored content, for an install whose content predates the
 * record and after a restore.
 *
 * `nextly media move-uploads [--back]`: moves local uploads from
 * `public/uploads` into `.nextly/uploads`, outside `public/`, each copy
 * checked before its original is deleted; `--back` moves them back.
 */
export function createMediaCommand(): Command {
  const media = new Command("media").description(
    "Work with the media library's stored files"
  );
  declareFirstLine(
    media
      .command("orphans")
      .description(
        "List upload-time thumbnails no media item refers to; remove them with --apply"
      )
      .option("--apply", "Remove the thumbnails listed", false)
      .action(
        lazyAction(async () => (await import("./media")).mediaOrphansAction)
      ),
    startLine("Looking for unused thumbnails...", "may connect")
  );
  declareFirstLine(
    media
      .command("remove-sizes")
      .description(
        "List the image size files stored before sizes were removed; remove them and clear each item's sizes with --apply; then drop the sizes column and the image_sizes table with --apply --drop"
      )
      .option("--apply", "Remove the size files listed", false)
      .option(
        "--drop",
        "With --apply, once no item names a size file, drop the media table's sizes column and the image_sizes table",
        false
      )
      .action(
        lazyAction(async () => (await import("./media")).mediaRemoveSizesAction)
      ),
    startLine("Looking for stored image sizes...", "may connect")
  );
  // `--dry-run` carries the one meaning and help line it has everywhere.
  declareFirstLine(
    withDryRun(
      media
        .command("reindex-usage")
        .description(
          "Rebuild the record of where each media item is used, from the stored content"
        )
        .option(
          "--accept-removed",
          "Go on where the database holds a collection or Single with a json field, or media used in a language, that the deployed code has removed",
          false
        )
    ).action(
      lazyAction(async () => (await import("./media")).mediaReindexUsageAction)
    ),
    startLine("Reindexing where media is used...", "may connect")
  );
  // Run once after upgrading: older images get the admin thumbnails a new
  // upload makes. `--dry-run` says how many, changing nothing.
  declareFirstLine(
    withDryRun(
      media
        .command("make-thumbnails")
        .description(
          "Give image items uploaded before admin thumbnails existed their 96 px and 320 px admin thumbnails and main color, made from their originals; safe to stop and run again"
        )
    ).action(
      lazyAction(
        async () => (await import("./media")).mediaMakeThumbnailsAction
      )
    ),
    startLine("Looking for images without admin thumbnails...", "may connect")
  );
  declareFirstLine(
    withDryRun(
      media
        .command("move-uploads")
        .description(
          "Move local uploads from public/uploads into .nextly/uploads, outside public/, keeping every address; --back moves them back"
        )
        .option("--back", "Move them back into public/uploads", false)
        .option(
          "--skip-route-check",
          "Move without finding the app's uploads route, for an app that serves /uploads/ another way",
          false
        )
    ).action(
      lazyAction(
        async () =>
          (await import("./media-move-uploads")).mediaMoveUploadsAction
      )
    ),
    startLine("Looking at local uploads...", "no database")
  );
  return media;
}
