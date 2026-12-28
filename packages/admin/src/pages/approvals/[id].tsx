"use client";

/**
 * `/admin/approvals/<id>`: where a signed-in person approves or refuses what
 * an agent, or their own command line, asked to do on the site
 * (@experimental). The link a held run prints, opened on a phone or in a
 * browser. A signed-in page: a signed-out visitor signs in and comes back
 * here; the server shows the request only to the person it was made for.
 *
 * Its times are written in the site's clock, as the rest of the admin writes
 * them, and only as hours and minutes: a request lasts one hour.
 */
import type { JSX } from "react";

import { timesOf } from "@admin/components/features/approvals/approval-words";
import {
  ApprovalCard,
  ApprovalFrame,
} from "@admin/components/features/approvals/ApprovalScreen";
import { useApprovalRequest } from "@admin/components/features/approvals/useApprovalRequest";
import { useAppName } from "@admin/context/providers/BrandingProvider";
import { useAdminDateFormatter } from "@admin/hooks/useAdminDateFormatter";
import { useDashboardUser } from "@admin/hooks/useDashboardUser";

interface ApprovalPageProps {
  params?: Record<string, string | string[]>;
}

export default function ApprovalPage({
  params,
}: ApprovalPageProps): JSX.Element {
  const id = typeof params?.id === "string" ? params.id : "";
  const { state, busy, answered, decide, retry } = useApprovalRequest(id);
  const { formatDate } = useAdminDateFormatter();
  const site = useAppName();
  const { user } = useDashboardUser();

  // Hours and minutes in the site's clock: a request lasts one hour.
  const times =
    state.kind === "own"
      ? timesOf(state.view, iso =>
          formatDate(iso, { hour: "2-digit", minute: "2-digit" })
        )
      : null;

  return (
    <ApprovalFrame site={site} signedInAs={user?.name || user?.email || null}>
      <ApprovalCard
        state={state}
        busy={busy}
        answered={answered}
        times={times}
        site={site}
        onDecide={decide}
        onRetry={retry}
      />
    </ApprovalFrame>
  );
}
