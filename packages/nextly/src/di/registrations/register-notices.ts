/**
 * The notices service: each person's own list of notices.
 *
 * Registered before the features that write notices, so a feature's own
 * registration can resolve it. The kinds themselves are registered by the
 * features that own them (`registerNoticeKind`), not here.
 *
 * @module di/registrations/register-notices
 */
import { audienceHolders } from "../../domains/notices/notice-audience";
import { registerNoticeKind } from "../../domains/notices/notice-kinds";
import { NoticesService } from "../../domains/notices/notices-service";
import { SYSTEM_ALERTS_MOVED_NOTICE } from "../../domains/notices/system-alerts-moved-notice";
import { SCHEMA_CHANGED_NOTICE } from "../../domains/schema/journal/schema-change-notice";
import { container } from "../container";

import type { RegistrationContext } from "./types";

export function registerNoticeServices({
  adapter,
  logger,
}: RegistrationContext): void {
  container.registerSingleton<NoticesService>(
    "noticesService",
    () =>
      new NoticesService({
        db: adapter,
        logger,
        // Everyone an alert's audience reaches, read on the pool.
        audienceHolders: audience => audienceHolders(adapter, audience),
      })
  );
  // The schema area's one kind: its writers (the journal, `nextly migrate`)
  // have no registration of their own, so it is registered with the service.
  registerNoticeKind(SCHEMA_CHANGED_NOTICE);
  // The one-time notice that system alerts moved: written by a start's
  // background work, which has no registration of its own.
  registerNoticeKind(SYSTEM_ALERTS_MOVED_NOTICE);
}
