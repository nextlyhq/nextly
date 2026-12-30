"use client";

/**
 * Settings › AI › Access: how far AI agents and AI apps may reach the site.
 * Anyone who may use the admin reads it; who manages AI access changes it.
 * While AI is turned off, the page holds that one line and nothing to change.
 */

import type React from "react";

import { useActivityLogShortcut } from "@admin/components/features/activity-log/activity-log-shortcuts";
import * as AI_ACCESS_WORDS from "@admin/components/features/ai-access/ai-access-words";
import {
  AIAccessSection,
  AITurnedOff,
} from "@admin/components/features/ai-access/AIAccessSection";
import { SettingsLayout } from "@admin/components/features/settings/SettingsLayout";
import { PageContainer } from "@admin/components/layout/page-container";
import { PageErrorFallback } from "@admin/components/shared/error-fallbacks";
import { QueryErrorBoundary } from "@admin/components/shared/query-error-boundary";
import { Link } from "@admin/components/ui/link";
import { useBranding } from "@admin/context/providers/BrandingProvider";

/** What the page is about, the Activity log a link for whoever may open it. */
function Intro(): React.JSX.Element {
  const log = useActivityLogShortcut({ sources: ["agents"] });
  return (
    <>
      {AI_ACCESS_WORDS.introStart}{" "}
      {log === undefined ? (
        AI_ACCESS_WORDS.introLog
      ) : (
        <Link
          href={log}
          className="text-foreground underline underline-offset-2"
        >
          {AI_ACCESS_WORDS.introLog}
        </Link>
      )}
      .
    </>
  );
}

export default function AIAccessPage(): React.JSX.Element {
  const turnedOff = useBranding().aiTurnedOff === true;
  return (
    <QueryErrorBoundary fallback={<PageErrorFallback />}>
      <PageContainer type="list">
        <SettingsLayout
          title={AI_ACCESS_WORDS.title}
          description={turnedOff ? undefined : <Intro />}
          group="AI"
          crumb="Access"
        >
          {turnedOff ? <AITurnedOff /> : <AIAccessSection />}
        </SettingsLayout>
      </PageContainer>
    </QueryErrorBoundary>
  );
}
