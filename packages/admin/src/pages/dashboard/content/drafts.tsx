"use client";

/**
 * The Content panel's "Drafts" View as a page, across collections and Singles.
 *
 * @module pages/dashboard/content/drafts
 */
import type { JSX } from "react";

import { ContentViewList } from "@admin/components/features/content/views/ContentViewList";

export default function ContentDraftsPage(): JSX.Element {
  return <ContentViewList view="drafts" />;
}
