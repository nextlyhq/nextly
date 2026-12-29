/**
 * `nextly.fields.check`: what a change of an entry, or a new one, would be refused for, and the
 * whole of what to save where it would not be. It reads the entry as the caller, its waiting draft
 * where they may see it, and looks up the links they gave as the caller too, so nothing in an
 * answer tells more than their own reads and their own save do. It writes nothing.
 *
 * The save's own gates are asked, in its order: the language, who may create or change this entry,
 * the names, the field rules, and the values, required ones as this save asks for them. Left to
 * the save alone are the revision, an address or another unique value that is taken, a hook, a
 * field's own `validate`, a workflow's steps, and whether a value every language shares can wait
 * while another language is published.
 *
 * @module domains/schema/describe/check-input
 * @experimental
 */
import { callerMayPerform } from "../../../auth/access/route-gate-adapters";
import {
  registeredWriteLanguagesFor,
  withRuleLanguage,
} from "../../../auth/access/rule-language";
import { runWithCallerScope } from "../../../auth/caller-scope";
import { getService } from "../../../di/service-access";
import { NextlyError } from "../../../errors/nextly-error";
import { getCachedNextly } from "../../../init";
import type { SourceEntity } from "../../../runtime/routing/declared-fields";
import { isMissOrDenied } from "../../../runtime/routing/miss-or-denied";
import {
  inReadLanguage,
  visitorMay,
  type FieldsCaller,
} from "../../../runtime/routing/visitor-fields";
import { registeredContentSnapshot } from "../../../services/lib/registered-content-slugs";
import { isValidLocale } from "../../i18n/resolve-locale";
import { singleEditable } from "../../singles/services/single-document-access";

import { openedSource } from "./describe-source";
import {
  judgeInput,
  MEDIA,
  type InputProblem,
  type LinkGiven,
} from "./judge-input";

/** What `fields.check` answers. */
export type CheckedInput =
  | {
      readonly kind: "checked";
      /**
       * What to save: the fields given, their groups and lists completed from the entry as the
       * caller reads it. Only whole without problems. It is for saving: it can hold fields marked
       * hidden, so don't show it or hand it to an app.
       */
      readonly data: Record<string, unknown>;
      readonly problems: readonly InputProblem[];
    }
  /** No such source, or one the caller may read nothing of. */
  | { readonly kind: "no-such-source" }
  /** No such entry, or one the caller may not read. */
  | { readonly kind: "no-such-entry" }
  /** The caller may read it, and not change it, or not make a new one. */
  | { readonly kind: "not-allowed" };

/** What is to be checked. */
export interface InputToCheck {
  readonly source: SourceEntity;
  readonly caller: FieldsCaller | undefined;
  readonly data: Record<string, unknown>;
  /** The entry that is changed; absent for a new one. A Single is always changed. */
  readonly id?: string;
  readonly locale?: string;
  readonly removeRows?: readonly string[];
}

/** How many links one lookup asks about. */
const LINKS_ASKED = 100;

type Read = (asked: {
  readonly user: FieldsCaller["user"] | undefined;
  readonly overrideAccess: boolean;
}) => Promise<object | null>;

/** `value` as JSON holds it, a time as text, as a change of it is given. */
const asJson = (value: object): Record<string, unknown> =>
  JSON.parse(JSON.stringify(value)) as Record<string, unknown>;

/** Runs `operation` as `caller`, whose key it is made with where they hold one. */
const actingAs = <T>(
  caller: FieldsCaller | undefined,
  operation: () => Promise<T>
): Promise<T> =>
  runWithCallerScope(caller?.authenticatedScope, operation, caller?.user.id);

/** The entry a change is made to: as the caller reads it, and as it is stored. */
async function entryOf({ source, caller, id, locale }: InputToCheck) {
  const nextly = await getCachedNextly();
  const { kind, slug } = source;
  const asked = {
    depth: 0,
    // The words the next save builds on.
    draft: true,
    status: "all" as const,
    ...(locale === undefined ? {} : { locale }),
    // Another language's words are not this one's, and would be saved as if they were.
    fallbackLocale: false as const,
    showHiddenFields: true,
  };
  const read: Read = as =>
    kind === "single"
      ? nextly.findSingle({ slug, createIfMissing: false, ...asked, ...as })
      : nextly.findByID({ collection: slug, id: id ?? "", ...asked, ...as });
  let seen: object | null;
  try {
    seen = await actingAs(caller, () =>
      read({ user: caller?.user, overrideAccess: false })
    );
  } catch (error) {
    if (isMissOrDenied(error)) return undefined;
    throw error;
  }
  // A Single nobody has opened has nothing yet, and is made by its first save.
  if (seen === null) return { id: undefined, seen: {}, stored: {} };
  const stored = await read({ user: undefined, overrideAccess: true });
  return { id, seen: asJson(seen), stored: asJson(stored ?? seen) };
}

/** Those of `links` that lead to nothing the caller may read. */
async function deadLinks(
  links: readonly LinkGiven[],
  caller: FieldsCaller | undefined
): Promise<LinkGiven[]> {
  const nextly = await getCachedNextly();
  const { kinds } = await registeredContentSnapshot();
  const as = { user: caller?.user, overrideAccess: false };
  const foundIn = async (
    collection: string,
    ids: readonly string[]
  ): Promise<readonly { id?: unknown }[]> => {
    try {
      return collection === MEDIA && !kinds.has(MEDIA)
        ? await nextly.media.findByIDs({ ids: [...ids], ...as })
        : (
            await nextly.find({
              collection,
              where: { id: { in: [...ids] } },
              status: "all",
              limit: ids.length,
              depth: 0,
              select: { id: true },
              ...as,
            })
          ).items;
    } catch (error) {
      if (isMissOrDenied(error)) return [];
      throw error;
    }
  };
  const dead: LinkGiven[] = [];
  for (const collection of new Set(links.map(link => link.collection))) {
    // People and the like are no content, and are not looked up here.
    if (collection !== MEDIA && !kinds.has(collection)) continue;
    const mine = links.filter(link => link.collection === collection);
    const ids = [...new Set(mine.map(({ id }) => id))];
    const found = new Set<string>();
    for (let from = 0; from < ids.length; from += LINKS_ASKED) {
      const items = await actingAs(caller, () =>
        foundIn(collection, ids.slice(from, from + LINKS_ASKED))
      );
      for (const { id } of items) found.add(String(id));
    }
    dead.push(...mine.filter(({ id }) => !found.has(id)));
  }
  return dead;
}

/** Whether the caller may make this change, or a new entry, as the save asks it. */
async function mayBeSaved({
  source: { kind, slug },
  caller,
  id,
  locale,
}: InputToCheck): Promise<boolean> {
  const user = caller?.user;
  const scope = caller?.authenticatedScope;
  if (kind === "single") {
    return singleEditable(slug, {
      user,
      actor: scope,
      routeAuthorized: false,
      ...(locale === undefined ? {} : { locale }),
    });
  }
  if (id !== undefined) {
    return getService("collectionsHandler").canUpdateEntry({
      collectionName: slug,
      entryId: id,
      ...(user === undefined ? {} : { user }),
      ...(scope === undefined ? {} : { authenticatedScope: scope }),
      ...(locale === undefined ? {} : { locale }),
    });
  }
  return withRuleLanguage(registeredWriteLanguagesFor(locale), () =>
    user === undefined
      ? visitorMay("create", slug)
      : callerMayPerform(scope, "create", slug, { id: user.id })
  );
}

/** Refuses a language the site doesn't have, which a read would take for the site's own. */
function assertLanguage(locale: string | undefined): void {
  const languages = getService("config").localization;
  if (locale === undefined || languages === undefined) return;
  if (isValidLocale(languages, locale)) return;
  throw NextlyError.invalidInput({
    message: `The language asked for is not one of this site's: ${languages.locales.map(({ code }) => code).join(", ")}.`,
    logContext: { reason: "fields-check-language-unknown" },
  });
}

/** Checks what is to be saved, for the caller it is saved as. */
export async function checkInput(input: InputToCheck): Promise<CheckedInput> {
  const { source, caller, locale } = input;
  assertLanguage(locale);
  const opened = await inReadLanguage(undefined, () =>
    openedSource(source, caller)
  );
  if (opened === undefined) return { kind: "no-such-source" };
  const changes = source.kind === "single" || input.id !== undefined;
  const entry = changes ? await entryOf(input) : undefined;
  if (changes && entry === undefined) return { kind: "no-such-entry" };
  if (!(await mayBeSaved(input))) return { kind: "not-allowed" };
  const { slug } = source;
  const { defaultLocale } = getService("config").localization ?? {};
  // A Single's save holds what it is given to `required` whether it is live or not.
  const keepsDraft =
    source.kind === "collection" &&
    (await getService("collectionsHandler").saveKeepsDraft({
      collectionName: slug,
      ...(input.id === undefined ? {} : { entryId: input.id }),
    }));
  // Judged against the fields the caller is told of, which are those shown in every language.
  const { data, links, problems } = await inReadLanguage(undefined, () =>
    judgeInput({
      ...source,
      top: opened.top,
      asked: opened.asked,
      given: input.data,
      locale,
      removeRows: input.removeRows ?? [],
      keepsDraft,
      inOwnLanguage: locale === undefined || locale === defaultLocale,
      ...(entry === undefined ? {} : { entry }),
    })
  );
  const dead = await deadLinks(links, caller);
  return {
    kind: "checked",
    data,
    problems: [
      ...problems,
      ...dead.map(({ path, id, needs }) => ({
        path,
        code: "LINK_NOT_FOUND",
        message: `There is no entry with the ID ${id} that you may read.`,
        needs,
      })),
    ],
  };
}
