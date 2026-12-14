"use client";

/**
 * The dashboard's one-time usage data notice, under the greeting: shown to a
 * person who may change the site's "Share anonymous usage data" switch when
 * the server says a notice version is owed to them, that is, when the site
 * runs a release sending more than they were last told about.
 *
 * "Review in Settings" opens the switch, and following it counts as seeing
 * the notice; the X dismisses it. Either way the server keeps the version as
 * seen for this person only, and the notice comes back only when a later
 * release sends more.
 *
 * A named section rather than an alert, so a screen reader is not interrupted
 * as the dashboard loads. Dismissing it hands focus to the dashboard's heading
 * and says "Notice dismissed." through a status line that stays on the page
 * after the notice has left.
 *
 * @module components/features/usage-data/UsageDataNotice
 * @experimental
 */

import { Button } from "@nextlyhq/ui";
import { ChartColumn, X } from "lucide-react";
import { useId, useState, type JSX } from "react";

import { DASHBOARD_HEADING_ID } from "@admin/components/features/dashboard/WelcomeHeader";
import { Link } from "@admin/components/ui/link";
import { ROUTES } from "@admin/constants/routes";
import {
  useDismissUsageNotice,
  useUsageNotice,
} from "@admin/hooks/queries/useUsageData";

import { USAGE_NOTICE_WORDS } from "./notice-words";
import { USAGE_DATA_ANCHOR } from "./useUsageDataAnchor";

/** Where "Review in Settings" goes: the switch, in Settings › General. */
const REVIEW_HREF = `${ROUTES.SETTINGS}#${USAGE_DATA_ANCHOR}`;

export function UsageDataNotice(): JSX.Element {
  const { data } = useUsageNotice();
  const { mutate: dismiss } = useDismissUsageNotice();
  const [announcement, setAnnouncement] = useState("");
  const titleId = useId();

  const version = data?.version ?? null;
  // Nothing for a version this admin has no words for: a notice without them
  // could not say what was added.
  const words = version === null ? undefined : USAGE_NOTICE_WORDS[version];

  function dismissHere() {
    if (version === null) return;
    // To the heading first, so focus is not dropped to the page as the
    // button holding it leaves.
    document.getElementById(DASHBOARD_HEADING_ID)?.focus();
    setAnnouncement("Notice dismissed.");
    dismiss(version);
  }

  return (
    <>
      {/* Drawn whether or not the notice is, so what it says is still read
          out once the notice has left the page. */}
      <div role="status" className="sr-only">
        {announcement}
      </div>
      {words && version !== null ? (
        <section
          aria-labelledby={titleId}
          data-testid="usage-notice"
          // The approved design's card: the cards' surface and edge, an icon
          // column, the words, and the X at the top right.
          className="mb-4 grid grid-cols-[16px_minmax(0,1fr)_auto] items-start gap-x-3 gap-y-2.5 rounded-lg border border-border bg-card py-3.5 pl-4 pr-3 text-foreground"
        >
          <ChartColumn
            aria-hidden="true"
            className="mt-0.5 size-4 text-info-text"
          />
          <div className="grid min-w-0 gap-0.5">
            <h2
              id={titleId}
              className="text-sm font-semibold leading-5 tracking-[-0.01em]"
            >
              {words.title}
            </h2>
            <p className="text-[13px] leading-[19px] text-muted-foreground">
              {words.body}
            </p>
          </div>
          <div className="col-start-2 flex flex-wrap gap-2">
            <Button
              asChild
              variant="outline"
              className="h-8 border-control-border bg-card px-3 text-[13px] hover:bg-primary/5"
            >
              {/* Following it counts as seeing the notice. */}
              <Link href={REVIEW_HREF} onClick={() => dismiss(version)}>
                Review in Settings
              </Link>
            </Button>
          </div>
          {/* After the link in the source, so Tab reaches "Review in Settings"
              first; the grid still draws it at the top right. */}
          <div className="col-start-3 row-start-1 -mr-0.5 -mt-1.5">
            <Button
              type="button"
              variant="ghost"
              aria-label="Dismiss the usage data notice"
              onClick={dismissHere}
              className="size-8 p-0 text-muted-foreground hover:text-foreground"
            >
              <X aria-hidden="true" className="size-4" />
            </Button>
          </div>
        </section>
      ) : null}
    </>
  );
}
