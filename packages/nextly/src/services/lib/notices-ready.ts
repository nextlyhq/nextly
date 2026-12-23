/**
 * Whether a notice of one kind can be written now: the one question every
 * area that records outside its own request asks before it writes.
 *
 * @module services/lib/notices-ready
 */
import { container } from "../../di/container";
import {
  registeredNoticeKind,
  type NoticeKind,
} from "../../domains/notices/notice-kinds";
import type { NoticesService } from "../../domains/notices/notices-service";

/**
 * The notices service, where a notice of `kind` can be written: the service
 * registered, this very kind registered, and the notices table there. Null
 * where it cannot, and the act it would report goes ahead without it.
 *
 * Asked on the pool, before a transaction that records the notice opens:
 * inside one, the service cannot look for its table.
 */
export async function noticesReadyFor<TData>(
  kind: NoticeKind<TData>
): Promise<NoticesService | null> {
  if (!container.has("noticesService")) return null;
  // A kind not registered could not be written, and the act must not fail for it.
  if (registeredNoticeKind(kind.key) !== kind) return null;
  const service = container.get<NoticesService>("noticesService");
  return (await service.ready()) ? service : null;
}
