"use client";

/**
 * The translation queue page.
 *
 * The Translations rail item opens here. Where the worklist page stood — a
 * list of documents handed off to the translation page — the queue stands: a
 * list of FIELDS beside the field being written, so one run works through
 * everything a language is missing or behind in without leaving the screen.
 *
 * The language, the work, and the selection live in the URL for the reasons
 * the worklist's did — a colleague can be sent "the Spanish backlog", it
 * survives a reload, and the back button works.
 *
 * @module pages/dashboard/translations
 */

import { PageHeader } from "@nextlyhq/ui";
import type { JSX } from "react";

import {
  queueDocumentFrom,
  queueFieldFrom,
  queueWorkFrom,
} from "@admin/components/features/translations/queue/queue-params";
import { TranslationQueue } from "@admin/components/features/translations/queue/TranslationQueue";
import { PageContainer } from "@admin/components/layout/page-container";
import { Breadcrumbs } from "@admin/components/shared/breadcrumbs";
import { PageErrorFallback } from "@admin/components/shared/error-fallbacks";
import { QueryErrorBoundary } from "@admin/components/shared/query-error-boundary";
import { ROUTES } from "@admin/constants/routes";
import { LOCALE_PARAM } from "@admin/constants/search-params";
import { useSearchParams } from "@admin/hooks/useSearchParams";

/**
 * One value from a query parameter that may legitimately arrive repeated.
 *
 * `?locale=es&locale=fr` is a question with two answers, and this page can
 * only ask one. The FIRST is taken rather than the last, so the same URL
 * always yields the same queue — a hand-edited or double-appended link is
 * then merely odd rather than nondeterministic.
 */
function single(value: string | string[] | undefined): string | undefined {
  return Array.isArray(value) ? value[0] : value;
}

export default function TranslationsPage(): JSX.Element {
  const params = useSearchParams();
  const localeParam = single(params[LOCALE_PARAM]);
  const stateParam = single(params.state);
  const documentParam = queueDocumentFrom(single(params.document));
  const fieldParam = queueFieldFrom(single(params.field));

  return (
    <QueryErrorBoundary fallback={<PageErrorFallback />}>
      <PageContainer>
        {/* Generic, not "what needs translating": the Out-of-date filter lists
              translations that ARE written — their source simply moved on — so a
              subtitle promising untranslated work would describe them as the
              opposite of what they are. */}
        {/* Where the page is, in the top bar, as on every other page. */}
        <Breadcrumbs
          items={[
            { label: "Dashboard", href: ROUTES.DASHBOARD, isDashboard: true },
            { label: "Translations" },
          ]}
        />
        <PageHeader
          title="Translations"
          description="Every missing and out-of-date field in one language, worked through in one run."
        />
        <TranslationQueue
          localeParam={localeParam}
          work={queueWorkFrom(stateParam)}
          documentParam={documentParam}
          fieldParam={fieldParam}
        />
      </PageContainer>
    </QueryErrorBoundary>
  );
}
