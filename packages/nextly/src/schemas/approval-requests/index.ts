/**
 * `nextly_approval_requests` — dialect-aware barrel.
 *
 * @module schemas/approval-requests
 */
import type { SupportedDialect } from "@nextlyhq/adapter-drizzle/types";

import { loadedDialect } from "../../database/dialect-tables";

/** The approval requests table for the requested dialect, as a schema fragment. */
export function approvalRequestsTables(dialect: SupportedDialect) {
  // The loaded dialect's own tables, so only that dialect's files are
  // imported; `createAdapter` loads them.
  const { nextlyApprovalRequests } = loadedDialect(dialect).tables;
  return { nextlyApprovalRequests };
}
