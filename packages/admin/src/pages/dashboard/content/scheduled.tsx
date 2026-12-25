"use client";

/**
 * The Content panel's "Scheduled" View as a page, across collections and Singles.
 *
 * @module pages/dashboard/content/scheduled
 */
import type { JSX } from "react";

import { ContentViewList } from "@admin/components/features/content/views/ContentViewList";

export default function ContentScheduledPage(): JSX.Element {
  return <ContentViewList view="scheduled" />;
}
