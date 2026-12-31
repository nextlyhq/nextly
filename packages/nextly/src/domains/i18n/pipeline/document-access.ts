/**
 * What a caller may read and change of a document in one language, for the operations that work
 * on its translations beside its content: reading what a source said, marking a translation
 * reviewed.
 *
 * None of these is a save, so none passes a save's gates on its way. They ask here, and every
 * answer is the one an ordinary read or save of the same document in the same language gives: the
 * read itself, as the caller; the update gate; the field update rules over the body a save would
 * send. Two differences from a save are deliberate. A document the caller may not read or change
 * answers not found, so asking never tells one that is there from one that is not. And a field the
 * caller may not change is refused, where a save leaves it out and succeeds: an operation on one
 * field that left it out would report success and have done nothing.
 *
 * @experimental
 *
 * @module domains/i18n/pipeline/document-access
 */
import type { TransactionContext } from "@nextlyhq/adapter-drizzle/types";

import {
  registeredReadLanguagesFor,
  registeredWriteLanguagesFor,
  withRuleLanguage,
} from "../../../auth/access/rule-language";
import type { AuthenticatedScope } from "../../../auth/authenticated-scope";
import { currentPrincipal } from "../../../auth/principal-scope";
import type { RequestActor } from "../../../auth/request-actor";
import { getService } from "../../../di";
import { NextlyError } from "../../../errors";
import { errorFromServiceEnvelope } from "../../../errors/from-service-envelope";
import { issueHookExemptRead } from "../../../services/collections/trust-grant";
import {
  applyFieldReadAccess,
  applyFieldWriteAccess,
  hasFieldAccessRule,
} from "../../../shared/lib/field-level-registry";
import type { UserContext } from "../../collections/services/collection-types";
import type { StoredFieldGroupsInLanguages } from "../../field-groups/field-group-write-access";
import {
  resolveSingleDocumentId,
  singleDocumentEditable,
} from "../../singles/services/single-document-access";
import { appLocalization } from "../configured-locales";
import {
  AUTHORIZATION_CONCURRENCY,
  inBoundedBatches,
} from "../services/translation-worklist-service";
import { rowKeys } from "../shared-structure";

import { applyComponentUpdateRules } from "./component-field-access";
import {
  laidOutUnwrittenGroups,
  type TranslatableFields,
} from "./document-texts";

/** An entry of a collection, or a Single's one document. */
export type TranslatedDocument =
  | { readonly kind: "collection"; readonly slug: string; readonly id: string }
  | { readonly kind: "single"; readonly slug: string };

/** Who is asking, as a route or a Direct API call resolved them. */
export interface DocumentCaller {
  user?: UserContext;
  /** An API key's own scope: the key is judged on its own grants, never its maker's. */
  authenticatedScope?: AuthenticatedScope;
  /** Trusted server code, which no rule is asked of. */
  overrideAccess?: boolean;
  /** Field read rules are asked of a trusted caller too. */
  enforceFieldAccess?: boolean;
  /** Whom the field read rules are asked of, where that is not `user`. */
  fieldAccessUser?: UserContext;
  request?: Request;
  context?: Record<string, unknown>;
  /**
   * Who a review that writes no text (a suggestion dismissed, a translation kept as it is) is
   * recorded as: the person, or the key itself when one was used. None writes no row.
   */
  actor?: RequestActor;
}

/**
 * One value inside a body: a field by its name, and the row of a repeater by its id, from the
 * top-level field in. `[{ field: "title" }]`, or
 * `[{ field: "sections" }, { row: "r1" }, { field: "heading" }]`.
 */
export type FieldPath = ReadonlyArray<
  { readonly field: string } | { readonly row: string }
>;

/** A service's answer, as far as it is read here. */
interface ServiceAnswer {
  success: boolean;
  statusCode: number;
  data?: unknown;
  code?: string;
  message?: string;
  messageKey?: string;
  publicData?: unknown;
}

/**
 * A read's document, or null for one that is not there or may not be read. A read that failed is
 * neither: it is thrown, so an outage never reads as a document that is not there.
 */
function documentOf(answer: ServiceAnswer): Record<string, unknown> | null {
  if (answer.success) {
    return typeof answer.data === "object" && answer.data !== null
      ? (answer.data as Record<string, unknown>)
      : null;
  }
  if (answer.statusCode === 403 || answer.statusCode === 404) return null;
  throw errorFromServiceEnvelope(
    { ...answer, message: answer.message ?? "The document could not be read" },
    { reason: "translation-document-read-failed" }
  );
}

/** What {@link readDocumentIn} also reads. */
export interface DocumentReadOptions {
  /** The language's held draft in place of its live values, where the caller may see it. */
  draft?: boolean;
  /**
   * Every language's own values (`_allLocales`), each judged in its own language, and each
   * language's status and fields' origins (`_translations`). The document is admitted as a read in
   * `locale` is; each other language its read rule refuses is left out of both, so a rule limiting
   * the caller to `locale` reads it rather than refusing it whole.
   */
  everyLanguage?: boolean;
  /**
   * The document as stored: no read hook runs (`issueHookExemptRead`), so each value is the one
   * a save reads, not one a hook presents. What a field's type does to make a value readable
   * still runs.
   */
  hooksWaived?: boolean;
  /** The document only where it is live in `locale`, as visitors read it. */
  published?: boolean;
  /** For a Single with no document yet, the one its first save starts from: its defaults. */
  orItsDefaults?: boolean;
}

/**
 * The document as the caller reads it in `locale`: that language's own values with none filled
 * from another, whatever its status, each field the caller may not read left out. Null for a
 * document that is not there or may not be read; a Single with no document yet is one, and is
 * never given one by asking.
 */
export async function readDocumentIn(
  document: TranslatedDocument,
  caller: DocumentCaller,
  /** The language read; none reads the default, as a read naming none does. */
  locale: string | undefined,
  options: DocumentReadOptions = {}
): Promise<Record<string, unknown> | null> {
  const asked = {
    user: caller.user,
    authenticatedScope: caller.authenticatedScope,
    request: caller.request,
    context: caller.context,
    overrideAccess: caller.overrideAccess === true,
    enforceFieldAccess: caller.enforceFieldAccess,
    fieldAccessUser: caller.fieldAccessUser,
    locale,
    fallbackLocale: false as const,
    status:
      options.published === true ? ("published" as const) : ("all" as const),
    includeWorkingDraft: options.draft === true,
    ...(options.everyLanguage === true
      ? {
          translations: "all" as const,
          translationStatus: true,
          otherLanguagesAskedAlone: true,
        }
      : {}),
    // Relations stay ids: a value is compared and shown as it is stored.
    depth: 0,
    ...(options.hooksWaived === true
      ? { hookExemptRead: issueHookExemptRead([document.slug]) }
      : {}),
  };
  return withRuleLanguage(
    registeredReadLanguagesFor(locale, false),
    async () => {
      if (document.kind === "collection") {
        return documentOf(
          await getService("collectionsHandler").getEntry({
            collectionName: document.slug,
            entryId: document.id,
            ...asked,
          })
        );
      }
      // Asked of the stored row first: a Single's read gives it a document.
      if (
        options.orItsDefaults !== true &&
        (await resolveSingleDocumentId(document.slug)) === null
      ) {
        return null;
      }
      return documentOf(
        await getService("singleEntryService").get(document.slug, {
          ...asked,
          createIfMissing: false,
          ...(options.orItsDefaults === true ? { whenAbsent: "default" } : {}),
        })
      );
    }
  );
}

/**
 * The document as it is stored in `locale`, for a check that asks the field write rules ahead of a
 * save to read its body over (`applyFieldWriteAccess`'s `entry`), as the save reads its stored
 * entry: read as trusted code reads it, with its held change in place, every field included, none
 * filled from another language and no read hook run. Null where there is no document, and where
 * the document declares no field update rule, which leaves nothing to read it.
 */
export async function storedForWriteRules(
  document: TranslatedDocument,
  locale: string | undefined
): Promise<Record<string, unknown> | null> {
  if (!hasFieldAccessRule(document.kind, document.slug, "update")) return null;
  return readDocumentIn(document, { overrideAccess: true }, locale, {
    hooksWaived: true,
    // With its held change in place, as the save it stands for adds to that change or publishes it.
    draft: true,
  });
}

/**
 * The live document in each of the site's languages, without a waiting change, as a save reads what
 * a removal takes from all of them.
 */
export function storedInEachLanguage(
  document: TranslatedDocument
): StoredFieldGroupsInLanguages {
  const { locales } = appLocalization() ?? {};
  return {
    locales: locales?.map(({ code }) => code) ?? [],
    read: async locale =>
      (await readDocumentIn(document, { overrideAccess: true }, locale, {
        hooksWaived: true,
      })) ?? {},
  };
}

/** The document's id, or null for a Single with none yet. */
export function documentIdOf(
  document: TranslatedDocument
): Promise<string | null> {
  return document.kind === "collection"
    ? Promise.resolve(document.id)
    : resolveSingleDocumentId(document.slug);
}

/**
 * Whether a caller may update a document, as it was asked, and again of the row once a transaction
 * has locked it: a filter its rule answered is matched a second time there, as a save matches it,
 * so a document moved out of it in between is not changed.
 */
interface DocumentEdit {
  readonly allowed: boolean;
  stillAllowed(tx: TransactionContext): Promise<boolean>;
}

/** An answer no row decides, and so none of it is asked again. */
const settledEdit = (allowed: boolean): DocumentEdit => ({
  allowed,
  stillAllowed: () => Promise.resolve(allowed),
});

/** Whether the caller may update the document in `locale`, by the gate its update asks. */
async function documentEdit(
  document: TranslatedDocument,
  caller: DocumentCaller,
  locale: string
): Promise<DocumentEdit> {
  if (caller.overrideAccess === true) {
    return settledEdit(
      (await readDocumentIn(document, caller, locale)) !== null
    );
  }
  // Nobody to judge: an update is no visitor's.
  if (caller.user === undefined) return settledEdit(false);
  if (document.kind === "single") {
    // Sets its own rule language, as the Single's update does, which asks its rule once too.
    return settledEdit(
      await singleDocumentEditable(document.slug, {
        user: caller.user,
        routeAuthorized: false,
        locale,
        actor: caller.authenticatedScope,
        request: caller.request,
        context: caller.context,
      })
    );
  }
  const { user, authenticatedScope } = caller;
  return withRuleLanguage(registeredWriteLanguagesFor(locale), () =>
    getService("collectionsHandler").judgeEntryUpdate({
      collectionName: document.slug,
      entryId: document.id,
      user,
      locale,
      authenticatedScope,
    })
  );
}

/**
 * Whether the caller may update the document in `locale`, by the gate its update asks. A held
 * draft is shown on that answer alone: a read is given one only where the caller may update, so
 * one who may not is answered by the live document and its records.
 */
export async function mayUpdateIn(
  document: TranslatedDocument,
  caller: DocumentCaller,
  locale: string
): Promise<boolean> {
  return (await documentEdit(document, caller, locale)).allowed;
}

/**
 * Whether the caller may update each document of one source in `locale`, keyed
 * by id, by the gate its update asks: {@link mayUpdateIn} of each, asked
 * together where the source is a collection. The stored rows are read in one
 * select, the gate is asked once, which decides nothing per entry, and a rule's
 * filter is matched against every stored row in one select — the answers an
 * entry at a time gives, without its reads per entry. A held draft is shown on
 * these answers alone, as on {@link mayUpdateIn}'s.
 *
 * A caller trusted over the rules is read a document at a time, and a caller
 * with nobody to judge may update none, both as {@link mayUpdateIn} answers
 * them. A Single is one document, so its answers are asked one at a time. A
 * failure of the service asked is thrown, as a one-document ask's is: the
 * answerer decides what an outage names.
 */
export async function mayUpdateInEach(
  source: Pick<TranslatedDocument, "kind" | "slug">,
  caller: DocumentCaller,
  locale: string,
  ids: readonly string[]
): Promise<Map<string, boolean>> {
  const documentOf = (id: string): TranslatedDocument =>
    source.kind === "collection"
      ? { kind: "collection", slug: source.slug, id }
      : { kind: "single", slug: source.slug };
  if (caller.overrideAccess === true) {
    const read = await inBoundedBatches(ids, AUTHORIZATION_CONCURRENCY, id =>
      readDocumentIn(documentOf(id), caller, locale)
    );
    return new Map(ids.map((id, at) => [id, read[at] !== null]));
  }
  // Nobody to judge: an update is no visitor's.
  if (caller.user === undefined) return new Map(ids.map(id => [id, false]));
  const { user, authenticatedScope } = caller;
  if (source.kind === "single") {
    // Sets its own rule language, as the Single's update does, which asks its
    // rule once too.
    const editable = await inBoundedBatches(
      ids,
      AUTHORIZATION_CONCURRENCY,
      () =>
        singleDocumentEditable(source.slug, {
          user,
          routeAuthorized: false,
          locale,
          actor: authenticatedScope,
          request: caller.request,
          context: caller.context,
        })
    );
    return new Map(ids.map((id, at) => [id, editable[at] === true]));
  }
  // Asked as the one-document ask is, in the languages its update is asked in.
  if (ids.length === 0) return new Map();
  const judged = await withRuleLanguage(
    registeredWriteLanguagesFor(locale),
    () =>
      getService("collectionsHandler").judgeEntriesUpdate({
        collectionName: source.slug,
        entryIds: ids,
        user,
        locale,
        authenticatedScope,
      })
  );
  return new Map(ids.map(id => [id, judged.get(id)?.allowed === true]));
}

/**
 * Whether a read of the document that asked for its held draft (`read`) was given it. An entry's
 * read says so. A Single's does not: its draft is given to whoever may update it.
 */
export async function showsHeldDraft(
  document: TranslatedDocument,
  caller: DocumentCaller,
  locale: string,
  read: Readonly<Record<string, unknown>>
): Promise<boolean> {
  return document.kind === "collection"
    ? read._isWorkingDraft === true
    : mayUpdateIn(document, caller, locale);
}

/** The refusal, as not found, of a document the caller may not update in `locale`. */
function notEditable(document: TranslatedDocument, locale: string) {
  return NextlyError.notFound({
    logContext: {
      reason: "translation-document-not-editable",
      kind: document.kind,
      slug: document.slug,
      locale,
    },
  });
}

/**
 * The paths of `paths` the caller may change in `locale`, by the field update rules run over
 * `body`, the body a save would send. None where the document itself may not be updated.
 *
 * `body` holds containers as values, as a read gives them, since the rules see no field inside
 * JSON text; it is copied, as they take what they refuse out of what they are handed. A field of a
 * component held inside a row is judged by the component's own rules too.
 */
export async function editablePaths(
  document: TranslatedDocument,
  caller: DocumentCaller,
  locale: string,
  body: Readonly<Record<string, unknown>>,
  paths: readonly FieldPath[]
): Promise<FieldPath[]> {
  if (!(await documentEdit(document, caller, locale)).allowed) return [];
  if (caller.overrideAccess === true) return [...paths];
  const data: Record<string, unknown> = structuredClone({ ...body });
  const id = await documentIdOf(document);
  // The document as stored in this language, which the rules read the body over, as the save
  // they stand for reads it: a rule reading a field the body leaves out reads its stored value.
  const entry = await storedForWriteRules(document, locale);
  await withRuleLanguage(registeredWriteLanguagesFor(locale), () =>
    applyFieldWriteAccess({
      kind: document.kind,
      slug: document.slug,
      data,
      operation: "update",
      user: caller.user,
      authenticatedScope: caller.authenticatedScope,
      ...(id === null ? {} : { id }),
      ...(entry === null ? {} : { entry }),
    }).then(() => applyComponentUpdateRules(document, caller, data))
  );
  return paths.filter(path => holdsPath(data, path));
}

/**
 * Which of `paths` the caller may read: the same field rules a read judges, run over the read with
 * groups nothing was written in laid out, so a rule answers for a text that has no value too.
 * `judged` names those the rules ran for at all — a text of the document; `readable` names those
 * they let through. A path of neither is one no read holds a place for, whose suggestion stays
 * told so that accepting it names the text gone and dismissing it finds it. Asked before anything
 * is told of a text a suggestion names.
 */
export async function readablePaths(
  document: TranslatedDocument,
  caller: DocumentCaller,
  locale: string,
  written: Readonly<Record<string, unknown>>,
  fields: TranslatableFields,
  paths: readonly FieldPath[]
): Promise<{ judged: FieldPath[]; readable: FieldPath[] }> {
  const enforced =
    caller.overrideAccess === true && caller.enforceFieldAccess === true;
  if (caller.overrideAccess === true && !enforced) {
    return { judged: [...paths], readable: [...paths] };
  }
  const data = laidOutUnwrittenGroups({ ...written }, fields);
  const judged = paths.filter(path => holdsPath(data, path));
  await withRuleLanguage(registeredReadLanguagesFor(locale, false), () =>
    applyFieldReadAccess({
      kind: document.kind,
      slug: document.slug,
      entry: data,
      // A trusted call that enforces field access is judged for the person it
      // names, and the rules run though the call itself is trusted.
      user: enforced ? (caller.fieldAccessUser ?? caller.user) : caller.user,
      authenticatedScope: caller.authenticatedScope,
      overrideAccess: caller.overrideAccess === true && !enforced,
    })
  );
  return { judged, readable: judged.filter(path => holdsPath(data, path)) };
}

/**
 * Refuses a change of any of `paths` the caller may not make; see {@link editablePaths}. Answers
 * what refuses it again once a transaction holds the document's row, which the change asks before
 * it writes.
 */
export async function assertFieldsEditable(
  document: TranslatedDocument,
  caller: DocumentCaller,
  locale: string,
  body: Readonly<Record<string, unknown>>,
  paths: readonly FieldPath[]
): Promise<(tx: TransactionContext) => Promise<void>> {
  const edit = await documentEdit(document, caller, locale);
  if (!edit.allowed) throw notEditable(document, locale);
  const editable = await editablePaths(document, caller, locale, body, paths);
  if (editable.length === paths.length) {
    return async tx => {
      if (!(await edit.stillAllowed(tx))) throw notEditable(document, locale);
    };
  }
  throw NextlyError.forbidden({
    logContext: {
      reason: "translation-field-not-editable",
      kind: document.kind,
      slug: document.slug,
      locale,
      denied: paths.filter(path => !editable.includes(path)),
    },
  });
}

/**
 * Refuses a caller that is no signed-in person: an API key, a plugin-defined person, a visitor, or
 * trusted code acting as the system. Server code acting for a user it names is that person, unless
 * it acts under a key: what a call records as its author does not tell the two apart, so the
 * caller's own scope is asked. `doing` completes "Only a signed-in person can".
 */
export function assertSignedInPerson(
  caller: DocumentCaller,
  doing: string
): void {
  const signedIn =
    caller.user !== undefined &&
    caller.overrideAccess !== true &&
    currentPrincipal() === null &&
    (caller.authenticatedScope === undefined ||
      caller.authenticatedScope.actorType === "user");
  if (signedIn) return;
  throw NextlyError.personOnly({
    doing,
    logContext: {
      reason: "not-a-signed-in-person",
      actorType: caller.authenticatedScope?.actorType,
      overrideAccess: caller.overrideAccess === true,
    },
  });
}

/** Whether `data` still holds a value at `path`: its own key at every field, its row by its key. */
function holdsPath(data: unknown, path: FieldPath): boolean {
  let at: unknown = data;
  for (const segment of path) {
    if (typeof at !== "object" || at === null) return false;
    if ("field" in segment) {
      if (!Object.hasOwn(at, segment.field)) return false;
      at = (at as Record<string, unknown>)[segment.field];
      continue;
    }
    if (!Array.isArray(at)) return false;
    const index = rowKeys(at).indexOf(segment.row);
    if (index === -1) return false;
    at = (at as unknown[])[index];
  }
  return true;
}
