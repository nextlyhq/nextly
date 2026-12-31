/**
 * `GET /default-layout/carry-over-notice`: why the header & footer conversion
 * has not finished, for the admin's notice (`admin/carry-over-notice`).
 *
 * ## Why a route of its own
 *
 * The notice matters most when the database is behind the release, and then
 * the site's other reads can fail: a Single missing a column this release
 * added refuses any read of it. So this route reads the plugin's own options
 * table and nothing else (`carry-over-problem`), which is migrated before any
 * start-up work runs, and answers whatever else on the site cannot be read.
 *
 * ## Who is told
 *
 * Authenticated, judged in the handler as the site's settings read is
 * (`site-settings-read`): only a caller the site permission
 * (`manage-page-builder-site`) admits is told the reason. Anyone else gets
 * `{ problem: null }`, the answer a manager gets on a healthy site, so it
 * reveals nothing; and their asking reads nothing. The builder asks for every
 * author, so a refusal would only fill the network log with errors for the
 * people it was never for.
 *
 * @module default-layout/carry-over-notice-route
 */
import type { PluginDatabase } from "@nextlyhq/plugin-sdk/schema";

import { MANAGE_SITE } from "../site-settings";

import {
  CARRY_OVER_NOTICE_ROUTE_PATH,
  type CarryOverNoticeRead,
  type CarryOverProblem,
} from "./carry-over-notice-contract";
import { unfinishedCarryOver } from "./carry-over-problem";

/** What the route reads of its context: the caller and the plugin database. */
export interface CarryOverNoticeContext {
  readonly caller: {
    can(action: string, resource: string): Promise<boolean>;
  } | null;
  readonly db: Pick<PluginDatabase, "select" | "table">;
}

/** The answer that says nothing. */
const NOTHING: CarryOverNoticeRead = { problem: null };

/**
 * The answer for the caller: the reason `reason` reads, for a caller who may
 * manage the site, asked only once the permission has admitted them; null for
 * anyone else, and when the reason cannot be read, since a notice is not
 * worth an error.
 */
export async function readCarryOverNotice(
  caller: CarryOverNoticeContext["caller"],
  reason: () => Promise<CarryOverProblem | null>
): Promise<CarryOverNoticeRead> {
  if (caller === null) return NOTHING;
  if (!(await caller.can(MANAGE_SITE.action, MANAGE_SITE.resource))) {
    return NOTHING;
  }
  try {
    return { problem: await reason() };
  } catch {
    return NOTHING;
  }
}

/** The route declaration. `noStore`: its answer is one person's. */
export function carryOverNoticeRoute(): {
  method: "GET";
  path: string;
  checksAccess: true;
  noStore: true;
  handler: (req: Request, ctx: CarryOverNoticeContext) => Promise<Response>;
} {
  return {
    method: "GET",
    path: CARRY_OVER_NOTICE_ROUTE_PATH,
    checksAccess: true, // The handler judges each caller.
    noStore: true,
    handler: async (_req, ctx) =>
      Response.json(
        (await readCarryOverNotice(ctx.caller, () =>
          // The plugin's own options table only: see the module docblock.
          unfinishedCarryOver(ctx.db)
        )) satisfies CarryOverNoticeRead
      ),
  };
}
