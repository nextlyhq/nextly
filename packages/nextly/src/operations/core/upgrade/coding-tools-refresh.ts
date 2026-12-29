/**
 * How bringing the coding tools' Nextly entries up to date ended, as a command's `--json` document
 * carries it: `nextly upgrade`'s (`nextly.upgrade/1`) and `nextly plugins add`'s.
 *
 * Its own module, holding the schema alone, because core's operation list declares the upgrade's
 * result with it and a running site's build reads that list: the refresh itself starts the
 * project's `nextly` bin (`cli/commands/upgrade-coding-tools.ts`), which no site may reach.
 *
 * @module operations/core/upgrade/coding-tools-refresh
 * @experimental
 */
import { z } from "zod";

/** One entry or rule a refresh added, changed or took out, as `nextly agents setup` reports it. */
const ENTRY_CHANGE = z.object({
  action: z.enum(["add", "update", "remove"]),
  what: z.string(),
});

/**
 * One file the refresh changed, with each entry or rule it added, changed or took out.
 *
 * @experimental
 */
export const REFRESHED_FILE = z.object({
  file: z.string(),
  changes: z.array(ENTRY_CHANGE),
});

/**
 * One file the refresh left alone, and why: not on Nextly's record, a link, or one it can't edit.
 *
 * @experimental
 */
export const LEFT_ALONE_FILE = z.object({ file: z.string(), why: z.string() });

/**
 * @experimental How the refresh ended:
 * - `not-set-up`: no coding tool here was set up by Nextly, so nothing ran;
 * - `would-refresh`: a dry run, which says the refresh would run;
 * - `no-bin`: no `nextly` is installed to run it;
 * - `refreshed`: it ran, with each file it wrote (none where Nextly's entries were up to date),
 *   each file it left alone and why, and the drift line where a server it couldn't bring up to
 *   date still starts another version than the project's;
 * - `failed`: it didn't finish, with its exit code, or the code of the error that stopped it.
 */
export const CODING_TOOLS_REFRESH = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("not-set-up") }),
  z.object({ kind: z.literal("would-refresh") }),
  z.object({ kind: z.literal("no-bin") }),
  z.object({
    kind: z.literal("refreshed"),
    files: z.array(REFRESHED_FILE),
    leftAlone: z.array(LEFT_ALONE_FILE),
    drift: z.string().nullable(),
  }),
  z.object({
    kind: z.literal("failed"),
    code: z.union([z.number(), z.string()]),
  }),
]);

/** @experimental How the refresh ended. */
export type CodingToolsRefresh = z.output<typeof CODING_TOOLS_REFRESH>;
