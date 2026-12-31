/**
 * Whether the person may read, and may change, one language of the document whose editor is open,
 * as the server answers in that language's own capabilities request, or undefined while no answer
 * is in hand.
 *
 * A rule can answer by language, so each language is judged by its own request — the same
 * request, and the same cache entry, an editor open in that language is judged by, so a language
 * whose editor is on screen asks nothing new. The default language is asked without naming it,
 * which is the answer the editor on it already holds.
 *
 * Asked by a row of the Languages menu, which is mounted only while its menu is open: loading an
 * editor asks nothing, and opening the menu asks each language once, kept until an access answer
 * is invalidated. A row with no answer yet offers to open the language, never to change it.
 *
 * @module components/features/languages-menu/useLocaleMayChange
 */

import { useQuery } from "@tanstack/react-query";

import { currentUserCapabilitiesKey } from "@admin/hooks/current-user-access";
import {
  buildCapabilities,
  capabilitiesAllow,
} from "@admin/hooks/useCurrentUserPermissions";
import { protectedApi } from "@admin/lib/api/protectedApi";
import type { CapabilitiesResponse } from "@admin/types/permissions";

/** What the server lets the person do with the document in one language. */
export interface LocaleAccess {
  /** Whether that language may be opened at all: a rule can refuse reading it. */
  read: boolean;
  /** Whether it may be changed there. */
  update: boolean;
}

export function useLocaleMayChange(args: {
  /** The collection or Single the document belongs to. */
  scopeSlug: string;
  /** The language asked about; undefined is the site's default one. */
  locale: string | undefined;
  /** Whether the row asking offers a language at all. */
  enabled: boolean;
}): LocaleAccess | undefined {
  const answer = useQuery<CapabilitiesResponse>({
    queryKey: currentUserCapabilitiesKey(args.locale),
    queryFn: () =>
      protectedApi.get<CapabilitiesResponse>(
        args.locale === undefined
          ? "/me/capabilities"
          : `/me/capabilities?locale=${encodeURIComponent(args.locale)}`
      ),
    enabled: args.enabled,
    // Judged once and kept, as the editor's own answer is, and asked again on
    // focus so a row cannot speak from an answer that has stopped holding.
    staleTime: Infinity,
    refetchOnWindowFocus: "always",
    retryOnMount: false,
  });
  if (answer.data === undefined) return undefined;
  // The same derivation the editor's own page is judged by, so a row never
  // says more than the server's verdict there does — about reading the
  // language as much as about changing it.
  const capabilities = buildCapabilities(
    [],
    answer.data.isSuperAdmin,
    answer.data
  );
  return {
    read: capabilitiesAllow(capabilities, args.scopeSlug, "read"),
    update: capabilitiesAllow(capabilities, args.scopeSlug, "update"),
  };
}
