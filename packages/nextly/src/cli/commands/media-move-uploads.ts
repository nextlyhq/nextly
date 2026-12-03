/**
 * `nextly media move-uploads [--dry-run] [--back] [--skip-route-check]`: move
 * a site's local uploads from `public/uploads`, where earlier versions kept
 * them, into `.nextly/uploads`, outside `public/`, so every request for one
 * reaches Nextly's uploads route. `--back` moves them back. No address
 * changes either way; the move itself is `storage/local-uploads-move`.
 *
 * @module cli/commands/media-move-uploads
 */
import path from "node:path";

import type { Command } from "commander";

import { asLocalStorageAdapter } from "../../storage/adapters/local-adapter";
import {
  planUploadsMove,
  runUploadsMove,
  type UploadsMoveOptions,
  type UploadsMovePlan,
} from "../../storage/local-uploads-move";
import { initializeMediaStorage } from "../../storage/storage";
import { createContext } from "../context";
import { projectPath, reportDryRun, type DryRunPlan } from "../dry-run";
import { exitWithError } from "../errors";

import { projectConfig } from "./media";

/** How many files a dry run names before it counts the rest. */
const LISTED_FILES = 50;

/** `items`, at most {@link LISTED_FILES} of them, and a count of the rest. */
function listed(items: readonly string[]): string[] {
  const shown = items.slice(0, LISTED_FILES);
  return items.length > shown.length
    ? [...shown, `...and ${String(items.length - shown.length)} more`]
    : shown;
}

/** A dry run's report of `plan`, as `reportDryRun` prints every plan. */
function dryRunOf(plan: UploadsMovePlan, cwd: string): DryRunPlan {
  const from = projectPath(cwd, plan.from);
  const to = projectPath(cwd, plan.to);
  return {
    changes: [
      { action: "set", target: `new uploads to be written to ${to}` },
      {
        action: "move",
        target: `${String(plan.files.length)} file(s), ${String(plan.bytes)} bytes, from ${from} to ${to}, each checked by its SHA-256 before its original is deleted`,
      },
      ...(plan.identical.length > 0
        ? [
            {
              action: "remove",
              target: `${String(plan.identical.length)} original(s) already copied to ${to} with the same bytes`,
            },
          ]
        : []),
    ],
    refusals: plan.refusals,
    report: {
      move: listed(plan.files.map(file => file.path)),
      conflicts: listed(
        plan.conflicts.map(
          file =>
            `${file}: a different file has that name in ${to}. Both are kept; keep the one you want and run this again.`
        )
      ),
      check: listed(
        plan.leftInPlace.map(
          file => `${file}: not a plain file, so it is left in ${from}`
        )
      ),
    },
    notes: ["No address changes: each file keeps its /uploads/... URL."],
  };
}

/** The action of `nextly media move-uploads`, loaded when it runs. */
export async function mediaMoveUploadsAction(
  cmdOptions: { dryRun?: boolean; back?: boolean; skipRouteCheck?: boolean },
  cmd: Command
): Promise<void> {
  const context = createContext(cmd.optsWithGlobals());
  try {
    const cwd = path.resolve(context.cwd);
    // The storage the app is configured with, from the project's folder: no
    // database is read or written.
    const { config } = await projectConfig(
      cwd,
      context.configPath,
      null,
      context.logger
    );
    const storage = initializeMediaStorage({
      plugins: config.storage,
      local: {
        uploadDir: path.resolve(cwd, ".nextly/uploads"),
        previousUploadDir: path.resolve(cwd, "public/uploads"),
      },
    });
    const local = asLocalStorageAdapter(
      storage.getAdapterForCollection("media")
    );
    const folders = local?.getFolders();
    if (!local || folders?.previous === undefined) {
      console.log(
        local
          ? `Local storage keeps uploads in ${projectPath(cwd, local.getFolders().current)}, as its basePath sets: nothing to move.`
          : "The media library is not stored on local disk: nothing to move."
      );
      process.exit(0);
    }
    const options: UploadsMoveOptions = {
      currentFolder: folders.current,
      previousFolder: folders.previous,
      direction: cmdOptions.back === true ? "back" : "forward",
      appRoot: cwd,
      baseUrl: local.getBaseUrl(),
      skipRouteCheck: cmdOptions.skipRouteCheck === true,
    };

    const plan = await planUploadsMove(options);
    if (cmdOptions.dryRun === true) {
      reportDryRun(context.logger, dryRunOf(plan, cwd));
      process.exit(0);
    }
    if (plan.refusals.length > 0) {
      for (const reason of plan.refusals) console.error(`Refused: ${reason}`);
      process.exit(1);
    }

    const result = await runUploadsMove(options);
    const to = projectPath(cwd, plan.to);
    console.log(
      `Moved ${String(result.moved.length)} file(s) to ${to}, each checked by its SHA-256; ${String(result.identical.length)} were already there.`
    );
    for (const file of result.leftInPlace) {
      console.warn(`Left in place (not a plain file): ${file}`);
    }
    if (result.conflicts.length > 0) {
      for (const file of result.conflicts) {
        console.error(
          `Not moved: ${file}. A different file has that name in ${to}, or it changed while it was copied. Both are kept; keep the one you want and run this again.`
        );
      }
      process.exit(1);
    }
    process.exit(0);
  } catch (error) {
    exitWithError(context.logger, error);
  }
}
