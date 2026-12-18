/**
 * The collection events a write emits: what each carries, and their delivery to listeners
 * once the write has committed.
 */

import { getEventBus } from "../../../../events/event-bus";
import {
  eventLanguage,
  type HookLanguage,
} from "../../../../hooks/hook-language";

/**
 * Emit a post-commit `collection.<slug>.<action>` event (D8/D51). Observe-only,
 * best-effort: fired once the write's transaction has committed, before the
 * after* hooks that run after that commit, and wrapped so a missing/erroring
 * bus can never break the mutation. A write made on a caller's transaction
 * holds it for that transaction's commit (`announceAtCommit`); its after*
 * hooks run inline, before the commit, so there they come first. Use a hook
 * (in-transaction) to modify/abort; use this to react.
 *
 * Listeners are handed detached copies of the row and the user: they are
 * called synchronously, before the after-hooks, and a listener that changed a
 * nested value it was handed would otherwise change what those hooks, and the
 * write's caller, are handed.
 */
export function emitCollectionEvent(
  action: CollectionEventAction,
  collection: string,
  data: Record<string, unknown>,
  user: unknown,
  changedFields?: readonly string[]
): void {
  deliverCollectionEvent(
    action,
    collection,
    detachedForListeners(data),
    detachedForListeners(user),
    collectionEventFacts(changedFields)
  );
}

export type CollectionEventAction = "created" | "updated" | "deleted";

/**
 * What a collection event says beside the row: the languages of the change,
 * as its hooks are told them (`eventLanguage`, absent on a site without
 * languages), and the fields it changed, where the write knows them.
 */
interface CollectionEventFacts {
  language?: HookLanguage;
  changedFields?: readonly string[];
}

/**
 * The facts of an event announced now: the languages read at this call, as a
 * hook called here would be told them, and `changedFields` as the write gives
 * them.
 */
export function collectionEventFacts(
  changedFields?: readonly string[]
): CollectionEventFacts {
  const language = eventLanguage();
  return {
    ...(language === undefined ? {} : { language }),
    ...(changedFields === undefined ? {} : { changedFields }),
  };
}

/**
 * The payload of `collection.<slug>.<action>`. `locale` (the language the
 * change was made in; absent for one of every language), `locales` (every
 * language it involved) and `changedFields` (the top-level fields it changed,
 * as its outbox event names them) are additive and optional: absent on a site
 * without languages, and where the write does not know the fields.
 */
interface CollectionEventPayload {
  collection: string;
  id: unknown;
  data: Record<string, unknown>;
  user: unknown;
  locale?: string;
  locales?: string[];
  changedFields?: string[];
}

/**
 * Put the event on the bus, handed `data` and `user` as they are: the caller
 * has detached them already (`emitCollectionEvent` at once, `announceAtCommit`
 * when the write registers the event).
 */
export function deliverCollectionEvent(
  action: CollectionEventAction,
  collection: string,
  data: Record<string, unknown>,
  user: unknown,
  facts: CollectionEventFacts
): void {
  const { language, changedFields } = facts;
  const payload: CollectionEventPayload = {
    collection,
    id: data.id,
    data,
    user,
    ...(language?.locale === undefined ? {} : { locale: language.locale }),
    ...(language === undefined ? {} : { locales: [...language.locales] }),
    ...(changedFields === undefined
      ? {}
      : { changedFields: [...changedFields] }),
  };
  try {
    getEventBus().emit(`collection.${collection}.${action}`, payload);
  } catch {
    // Best-effort — never surface event-dispatch failures to the caller.
  }
}

/**
 * A copy of `value` sharing nothing with it, for an event's listeners. A
 * value the structured clone refuses (one holding a function, say) is copied
 * one level deep instead, which still keeps a listener from replacing or
 * removing its fields.
 */
export function detachedForListeners<T>(value: T): T {
  try {
    return structuredClone(value);
  } catch {
    return value !== null && typeof value === "object" ? { ...value } : value;
  }
}
