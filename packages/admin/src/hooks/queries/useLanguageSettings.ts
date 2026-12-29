/**
 * The site's languages for Settings › Languages: the list, what making one the
 * default would touch, and one change at a time.
 *
 * Query keys:
 * - `["languages", "list"]`: the languages and whether the configuration locks them
 * - `["languages", "default-preview", code]`: what making `code` the default touches
 * - `["languages", "content"]`: how much content each language has, as the reader may read it
 *
 * @module hooks/queries/useLanguageSettings
 */

import {
  useMutation,
  useQuery,
  useQueryClient,
  type UseMutationResult,
  type UseQueryResult,
} from "@tanstack/react-query";

import { useAuthSession } from "@admin/hooks/queries/useAuthSession";
import { singleDocumentKeys } from "@admin/hooks/queries/useSingles";
import { ADMIN_WORKSPACE_KEY } from "@admin/hooks/useSchemaUpdateInvalidation";
import { entryKeys } from "@admin/services/entryApi";
import {
  changeLanguages,
  listLanguages,
  previewDefaultChange,
  readLanguageContent,
  type LanguageContent,
} from "@admin/services/languagesApi";
import type {
  DefaultChangeSummary,
  LanguageChange,
  LanguageList,
} from "@admin/types/languages";

const languageKeys = {
  all: () => ["languages"] as const,
  list: () => [...languageKeys.all(), "list"] as const,
  defaultPreviews: () => [...languageKeys.all(), "default-preview"] as const,
  defaultPreview: (code: string) =>
    [...languageKeys.defaultPreviews(), code] as const,
  content: () => [...languageKeys.all(), "content"] as const,
};

/**
 * The languages. Asked only of a signed-in session, as the other settings are:
 * the route answers a visitor 401, and a refused query is asked again by every
 * reader that mounts after it.
 */
export function useLanguageList(): UseQueryResult<LanguageList, Error> {
  const { data: session } = useAuthSession();
  return useQuery<LanguageList, Error>({
    queryKey: languageKeys.list(),
    queryFn: listLanguages,
    enabled: session?.isAuthenticated === true,
    // Another admin, or another server, may have changed the list since.
    refetchOnMount: "always",
  });
}

/**
 * What making `code` the default would touch, or nothing while `code` is
 * undefined. Asked of the current default, it is how much content each
 * language holds, since that change touches nothing. Always read fresh: the
 * counts and the pending changes move with every save.
 */
export function useDefaultChangePreview(
  code: string | undefined
): UseQueryResult<DefaultChangeSummary, Error> {
  const { data: session } = useAuthSession();
  return useQuery<DefaultChangeSummary, Error>({
    queryKey: languageKeys.defaultPreview(code ?? ""),
    queryFn: () => previewDefaultChange(code ?? ""),
    enabled: session?.isAuthenticated === true && code !== undefined,
    refetchOnMount: "always",
  });
}

/**
 * How much content each language has, counted over what the signed-in person
 * may read, on a locked list and an unlocked one alike. Always read fresh:
 * every save of any document moves it.
 */
export function useLanguageContent(): UseQueryResult<LanguageContent, Error> {
  const { data: session } = useAuthSession();
  return useQuery<LanguageContent, Error>({
    queryKey: languageKeys.content(),
    queryFn: readLanguageContent,
    enabled: session?.isAuthenticated === true,
    refetchOnMount: "always",
  });
}

/**
 * Makes one change. The answer is the list after it, so it replaces the cached
 * list at once. Every summary read before it is stale, and so is the admin's
 * workspace, whose language list the editor and the rail read. So are the
 * entries and Single documents read so far: a read that names no language is
 * answered in the default, and a removed or added language changes what a
 * read in it answers.
 */
export function useChangeLanguages(): UseMutationResult<
  LanguageList,
  Error,
  LanguageChange
> {
  const queryClient = useQueryClient();
  return useMutation<LanguageList, Error, LanguageChange>({
    mutationFn: change => changeLanguages(change),
    onSuccess: async list => {
      // A read of the list still in flight began before the change, and would
      // land after it with the list as it was.
      await queryClient.cancelQueries({ queryKey: languageKeys.list() });
      queryClient.setQueryData(languageKeys.list(), list);
      await Promise.all([
        queryClient.invalidateQueries({
          queryKey: languageKeys.defaultPreviews(),
        }),
        // A language added or removed has its own count, or none.
        queryClient.invalidateQueries({ queryKey: languageKeys.content() }),
        queryClient.invalidateQueries({ queryKey: ADMIN_WORKSPACE_KEY }),
        queryClient.invalidateQueries({ queryKey: entryKeys.all }),
        queryClient.invalidateQueries({ queryKey: singleDocumentKeys.all() }),
      ]);
    },
  });
}
