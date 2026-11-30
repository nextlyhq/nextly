"use client";

/**
 * The signed-in person's own interface language: reading it, and setting it
 * through their own profile (`PATCH /me`), the one place it is set.
 *
 * Read through the same query as the chrome's user (`currentUserKey`), so the
 * menu, the header and the interface language agree on one answer and a save
 * refreshes all three at once.
 *
 * @module hooks/useInterfaceLanguage
 */
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";

import { toast } from "@admin/components/ui/toaster";
import { getErrorMessage } from "@admin/lib/errors/error-types";
import { useT } from "@admin/lib/i18n/I18nProvider";

import { useApi } from "./useApi";
import { currentUserKey, fetchDashboardUser } from "./useDashboardUser";

/**
 * The stored interface language: a language tag, `null` to follow the
 * browser, or `undefined` while unknown (not yet read, or not asked for).
 *
 * @param enabled - Whether to ask: false on the signed-out screens, where
 *   there is nobody to ask about and `/me` could only fail.
 */
export function useStoredInterfaceLanguage(
  enabled: boolean
): string | null | undefined {
  const { api } = useApi();
  const { data } = useQuery({
    queryKey: currentUserKey,
    queryFn: () => fetchDashboardUser(api),
    enabled,
  });
  return data?.interfaceLanguage;
}

/**
 * A stored language the admin has no catalog for (its plugin removed, say),
 * or `null`. Every place that offers the choice shows it chosen and marked,
 * so the person sees what is stored while the admin falls back, and that it
 * returns with its catalog.
 *
 * @param languages - Every interface language the admin has a catalog for.
 * @param stored - The person's stored language: a tag, `null` to follow the
 *   browser, or `undefined` while it is not yet known.
 */
export function unavailableInterfaceLanguage(
  languages: readonly string[],
  stored: string | null | undefined
): string | null {
  return stored != null && !languages.includes(stored) ? stored : null;
}

/**
 * Save the person's own interface language (a tag, or `null` to follow the
 * browser) and refresh the user it is read from. A save that fails says so,
 * with the server's reason, since the menu has closed by then and the person
 * would otherwise take the choice as made.
 *
 * Returns the whole save, so a page that keeps the choice on screen can show
 * the language being saved while the save is under way, rather than the one
 * stored before it.
 */
export function useInterfaceLanguageSave() {
  const { api } = useApi();
  const queryClient = useQueryClient();
  const t = useT();
  return useMutation({
    mutationFn: (interfaceLanguage: string | null) =>
      api.protected.patch("/me", { interfaceLanguage }),
    onSuccess: () =>
      queryClient.invalidateQueries({ queryKey: currentUserKey }),
    onError: error =>
      toast.error(t("nextly.userMenu.saveFailed"), {
        description: getErrorMessage(error),
      }),
  });
}

/**
 * Save the person's own interface language: the save above, for a caller
 * that needs only to start it.
 */
export function useSetInterfaceLanguage(): (language: string | null) => void {
  return useInterfaceLanguageSave().mutate;
}
