/**
 * The database the booted site runs on, for a core operation whose work is done by a core domain
 * module that reads and writes system tables directly rather than through the Direct API: the
 * durable event deliveries and the webhook queue, which no Direct API namespace reaches. The run path has already decided the run's access (the
 * person's stored permission, checked before the site booted) before the operation's code is
 * called; this hands that code the one connection the door opened and the site was booted on,
 * which a dry run opened read-only where the dialect allows it.
 *
 * Its configuration too, as the services read it (`siteConfig`).
 *
 * @module operations/core/site-database
 * @experimental
 */
import type { DrizzleAdapter } from "@nextlyhq/adapter-drizzle";

import { container } from "../../di/container";
import type { NextlyServiceConfig } from "../../di/register";
import { NextlyError } from "../../errors/nextly-error";
import type { OperationContext } from "../definition";

/**
 * The booted site's database, for a run that was given the site (`context.site`). Refused for a
 * run given none, project work or a door that gives no data, since there is no database to hand.
 *
 * @throws NextlyError (`INTERNAL_ERROR`) where the run was given no site.
 */
export function siteDatabase(context: OperationContext): DrizzleAdapter {
  if (context.site === null || !container.has("adapter")) {
    throw NextlyError.internal({
      logContext: { reason: "operation-without-site-database" },
    });
  }
  return container.get<DrizzleAdapter>("adapter");
}

/**
 * The booted site's configuration as its services read it (the webhook retention policy among
 * it), for a run given the site. Refused as `siteDatabase` refuses.
 *
 * @throws NextlyError (`INTERNAL_ERROR`) where the run was given no site.
 */
export function siteConfig(context: OperationContext): NextlyServiceConfig {
  if (context.site === null || !container.has("config")) {
    throw NextlyError.internal({
      logContext: { reason: "operation-without-site-config" },
    });
  }
  return container.get<NextlyServiceConfig>("config");
}
