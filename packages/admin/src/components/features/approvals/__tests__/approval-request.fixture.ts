/**
 * A request as the approval page's routes answer it, for the page's tests:
 * Build agent asking, for Sara Malik, to delete 40 form submissions on the
 * live site, waiting. Each test changes only what it is about.
 */
import type { ApprovalPageView } from "@admin/services/approvalsApi";

export const UNIT = { one: "form submission", other: "form submissions" };

/** Sara's request from Build agent to delete 40 form submissions, waiting. */
export function request(
  more: Partial<ApprovalPageView> = {}
): ApprovalPageView {
  return {
    view: "own",
    id: "req-1",
    state: "waiting",
    link: "https://harborcafe.com/admin/approvals/req-1",
    summary: {
      title: "Permanently delete 40 form submissions",
      detail: "From “Contact”, older than 2025-01-01",
      counts: [{ action: "Permanently delete", count: 40, unit: UNIT }],
      cannotBeUndone: true,
    },
    agent: "Build agent",
    operations: [
      {
        operation: "forms.purge",
        command: ["forms", "purge"],
        level: "critical",
        steps: ["Liam Byrne · Contact", "Nora Hale · Contact"],
        summary: { action: "Permanently delete", count: 40, unit: UNIT },
      },
    ],
    createdAt: "2026-12-21T10:42:00.000Z",
    expiresAt: "2026-12-21T11:42:00.000Z",
    decidedAt: null,
    decidedVia: null,
    result: null,
    errorCode: null,
    ranAt: null,
    running: false,
    for: "Sara Malik",
    environment: "production",
    machine: "Sara’s MacBook Pro",
    decidedDevice: null,
    withdrawnAt: null,
    ...more,
  };
}
