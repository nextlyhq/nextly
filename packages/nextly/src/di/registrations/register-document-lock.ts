/**
 * DI registration for advisory document locking.
 *
 * @module di/registrations/register-document-lock
 */

import { DocumentLockService } from "../../domains/document-lock";
import { DOCUMENT_TAKEOVER_NOTICE } from "../../domains/document-lock/takeover-notice";
import { registerNoticeKind } from "../../domains/notices/notice-kinds";
import { container } from "../container";

import type { RegistrationContext } from "./types";

/** Register the document-lock service as a singleton. */
export function registerDocumentLockServices(ctx: RegistrationContext): void {
  const { adapter } = ctx;

  // The For-you item a takeover gives the person who lost the document,
  // registered before any claim can be taken over, so the takeover can tell
  // them.
  registerNoticeKind(DOCUMENT_TAKEOVER_NOTICE);

  container.registerSingleton<DocumentLockService>(
    "documentLockService",
    // Locks are read and written on the pool. They are deliberately outside any
    // caller's transaction: a claim taken inside a write that later rolls back
    // would vanish with it, and the point of the claim is that it outlives the
    // request that took it. For the same reason a takeover's history event is
    // written on the lock's own transaction, never a caller's.
    () => new DocumentLockService(adapter)
  );
}
