"use client";

/**
 * The Content panel's "Recently edited" View as a page, across collections and Singles.
 *
 * @module pages/dashboard/content/recent
 */
import type { JSX } from "react";

import { ContentViewList } from "@admin/components/features/content/views/ContentViewList";

export default function ContentRecentPage(): JSX.Element {
  return <ContentViewList view="recent" />;
}
