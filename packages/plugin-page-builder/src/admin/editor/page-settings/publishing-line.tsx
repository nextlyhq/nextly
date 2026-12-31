"use client";

/**
 * Whether the page is live, in the right panel's page settings: its stage, a
 * published page's changes not live yet, and when it is scheduled. Said from
 * the document editor's own answers (`useDocumentLifeStage`, which the top
 * bar's pill reads, and `useDocumentStatus`), never read a second time, so
 * the two can't disagree.
 *
 * @module admin/editor/page-settings/publishing-line
 */
import {
  useDocumentLifeStage,
  useDocumentStatus,
} from "@nextlyhq/plugin-sdk/admin";
import type { JSX } from "react";

import { PanelSection } from "./panel-section";

const PUBLISHING_WORDS = {
  heading: "Publishing",
  /** Beside "Published": saved changes visitors don't see yet. */
  changesWaiting: "changes not published yet",
  notScheduled: "Not scheduled",
} as const;

/** The page's publishing, or nothing where its type has no drafts. */
export function PublishingLine(): JSX.Element | null {
  const stage = useDocumentLifeStage();
  const status = useDocumentStatus();
  if (stage === null) return null;
  // Kept under a scheduled stage too: a live page scheduled again still has
  // changes its visitors don't see.
  const waiting =
    status?.status === "published" && status.hasWorkingDraft === true;
  return (
    <PanelSection heading={PUBLISHING_WORDS.heading}>
      <p className="nx-pb-doc-settings__line">
        {waiting
          ? `${stage.label} · ${PUBLISHING_WORDS.changesWaiting}`
          : stage.label}
      </p>
      <p className="nx-pb-setting__note">
        {stage.stage === "scheduled"
          ? (stage.detail ?? stage.label)
          : PUBLISHING_WORDS.notScheduled}
      </p>
    </PanelSection>
  );
}
