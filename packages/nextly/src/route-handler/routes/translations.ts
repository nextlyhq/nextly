/**
 * The translation routes: the actions on a translation and its
 * suggestions, for a collection entry or a Single, and the site's
 * translation routes.
 */

import type { OperationType } from "@nextly/services/dispatcher";

import type { ParsedRoute } from "./parsed-route";

/** One action on a document's translations: what admits it, and the method each kind names. */
interface TranslationAction {
  operation: OperationType;
  entryMethod: string;
  singleMethod: string;
}

/**
 * The actions on a document's translations, by verb and URL token
 * (@experimental): what changed in a field's source and the document's units,
 * each admitted as a read of the document, and keeping a translation as it is,
 * admitted as an update.
 */
const TRANSLATION_ACTIONS: ReadonlyMap<string, TranslationAction> = new Map<
  string,
  TranslationAction
>([
  [
    "GET source-change",
    {
      operation: "single",
      entryMethod: "getEntrySourceChange",
      singleMethod: "getSingleSourceChange",
    },
  ],
  [
    "GET translation-units",
    {
      operation: "single",
      entryMethod: "getEntryTranslationUnits",
      singleMethod: "getSingleTranslationUnits",
    },
  ],
  [
    "POST keep-current",
    {
      operation: "update",
      entryMethod: "keepEntryTranslation",
      singleMethod: "keepSingleTranslation",
    },
  ],
]);

/** The actions on one suggestion for a document, each admitted as an update of it. */
const SUGGESTION_ACTIONS: ReadonlyMap<string, TranslationAction> = new Map<
  string,
  TranslationAction
>([
  [
    "POST accept",
    {
      operation: "update",
      entryMethod: "acceptEntrySuggestion",
      singleMethod: "acceptSingleSuggestion",
    },
  ],
  [
    "POST dismiss",
    {
      operation: "update",
      entryMethod: "dismissEntrySuggestion",
      singleMethod: "dismissSingleSuggestion",
    },
  ],
]);

/**
 * The action the path past a document names, and the suggestion it is on.
 * The route ends at the action: a path that goes on past it names nothing here.
 */
function translationAction(
  httpMethod: string,
  path: readonly string[]
): { action: TranslationAction; suggestionId?: string } | null {
  const [token, suggestionId, decision] = path;
  if (path.length === 1) {
    const action = TRANSLATION_ACTIONS.get(`${httpMethod} ${token}`);
    return action ? { action } : null;
  }
  if (path.length !== 3 || token !== "suggestions" || !suggestionId) {
    return null;
  }
  const action = SUGGESTION_ACTIONS.get(`${httpMethod} ${decision}`);
  return action ? { action, suggestionId } : null;
}

/**
 * Parse the translation routes for a collection entry.
 * GET /api/collections/{slug}/entries/{id}/source-change
 * GET /api/collections/{slug}/entries/{id}/translation-units
 * POST /api/collections/{slug}/entries/{id}/keep-current
 * POST /api/collections/{slug}/entries/{id}/suggestions/{suggestionId}/accept
 * POST /api/collections/{slug}/entries/{id}/suggestions/{suggestionId}/dismiss
 */
export function parseCollectionEntryTranslationRoute(
  id: string | undefined,
  subresource: string | undefined,
  subId: string | undefined,
  additionalParams: string[],
  httpMethod: string,
  routeParams: Record<string, string>
): ParsedRoute | null {
  if (!id || subresource !== "entries" || !subId) return null;
  const named = translationAction(httpMethod, additionalParams);
  if (named === null) return null;
  routeParams.collectionName = id;
  routeParams.entryId = subId;
  if (named.suggestionId) routeParams.suggestionId = named.suggestionId;
  return {
    service: "collections",
    operation: named.action.operation,
    method: named.action.entryMethod,
    routeParams,
  };
}

/**
 * Parse the translation routes for a Single.
 * GET /api/singles/{slug}/source-change
 * GET /api/singles/{slug}/translation-units
 * POST /api/singles/{slug}/keep-current
 * POST /api/singles/{slug}/suggestions/{suggestionId}/accept
 * POST /api/singles/{slug}/suggestions/{suggestionId}/dismiss
 */
export function parseSingleTranslationRoute(
  id: string | undefined,
  path: readonly string[],
  httpMethod: string,
  routeParams: Record<string, string>
): ParsedRoute | null {
  if (!id) return null;
  const named = translationAction(httpMethod, path);
  if (named === null) return null;
  routeParams.slug = id;
  if (named.suggestionId) routeParams.suggestionId = named.suggestionId;
  return {
    service: "singles",
    operation: named.action.operation,
    method: named.action.singleMethod,
    routeParams,
  };
}

/**
 * Parse the translation worklist and queue routes.
 *
 *   GET /api/translations         → getTranslationWorklist
 *   GET /api/translations/fields  → getTranslationQueue
 *
 * GET-only and authenticated; the handler owns its own auth, and which rows come
 * back is decided per row by each collection's read rules.
 *
 * Bare rather than nested under a language (`/translations/es`): the language is
 * a filter over one list, not a different resource, and it travels as a query
 * parameter beside the state and the limit it belongs with. `fields` is the one
 * sub-path: the queue answers per FIELD where the worklist answers per document,
 * and naming the grain in the path keeps the two answers distinguishable at a
 * glance. Any other sub-path is refused here rather than answered as the
 * worklist — an address that names something else must not quietly list.
 */
export function parseTranslationRoutes(
  id: string | undefined,
  httpMethod: string,
  routeParams: Record<string, string>
): ParsedRoute | null {
  if (httpMethod !== "GET") return null;
  if (id === undefined) {
    return {
      service: "translations",
      operation: "list",
      method: "getTranslationWorklist",
      routeParams,
    };
  }
  if (id === "fields") {
    return {
      service: "translations",
      operation: "list",
      method: "getTranslationQueue",
      routeParams,
    };
  }
  return null;
}
