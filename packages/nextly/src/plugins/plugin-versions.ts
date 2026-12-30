/**
 * `ctx.services.versions`: the plugin view of version history, with its writes
 * checked when the plugin says who it acts for.
 *
 * Naming a version, discarding a working draft and recording an autosave each
 * take a trailing {@link ServiceOpts}. A write made as a signed-in person is
 * judged as the REST history routes judge that person, by the same gates in the
 * same order: `update-<slug>` to write at all, then the document must be one
 * they can read (refused as not found, so the refusal does not confirm it
 * exists) and one they may update, and an autosave needs the entity's autosave
 * to be on. The person is the author, as on REST: a write naming no namer or
 * author is recorded as theirs, and one naming someone else is refused. A
 * page's history has no REST write to be judged as, so a checked write to it is
 * refused rather than guessed at.
 *
 * The plugin acting as itself asks for it with `{ as: "system" }`, and is
 * trusted; a write with no options is checked as a visitor's, and refused. Every recovery point, trusted or checked, is stored as REST stores
 * one, without password values.
 *
 * @module plugins/plugin-versions
 */

import {
  assertDocumentUpdatable,
  assertVersionDocumentReadable,
  assertVersionLanguageReadable,
  historyLanguagesOf,
  historyListLanguages,
  readableFieldSources,
  readableHistoryLocales,
  redactSnapshotForUser,
  resolveVersionsPolicy,
  stripAutosavePasswords,
} from "../api/versions-access";
import {
  everyLanguage,
  registeredWriteAsNamedLanguagesFor,
  withRuleLanguage,
  type RuleLanguage,
} from "../auth/access/rule-language";
import type { AuthenticatedScope } from "../auth/authenticated-scope";
import { canReadEntity, readAccessCaller } from "../auth/entity-read-access";
import {
  admittingLanguages,
  authorizeCaller,
  isErrorResponse,
  READ_DOCUMENT_HISTORY,
  type AuthContext,
  type RouteOperation,
} from "../auth/middleware";
import { toNextlyAuthError } from "../auth/middleware/to-nextly-error";
import { SYSTEM_ACTOR, type RequestActor } from "../auth/request-actor";
import { getService } from "../di";
import {
  authorizeChecked,
  checkedCaller,
  directApiActor,
} from "../direct-api/namespaces/helpers";
import type { DirectAPIConfig } from "../direct-api/types";
import type { UserContext } from "../domains/singles/types";
import { discardWorkingDraft } from "../domains/versions/discard-working-draft";
import {
  restoreVersion,
  type RestoreVersionResult,
} from "../domains/versions/restore-version";
import {
  serializeVersionSnapshot,
  type AutosaveWriteResult,
  type VersionRef,
  type VersionRow,
} from "../domains/versions/versions-repository";
import type {
  VersionListOptions,
  VersionsService,
} from "../domains/versions/versions-service";
import { NextlyError } from "../errors/nextly-error";
import { assertNoOpenTransaction } from "../shared/lib/open-transaction";

import {
  pluginVersionPins,
  type PluginVersionPins,
} from "./plugin-version-pins";
import {
  type resolveServiceOpts,
  callerConfig,
  runAsCalled,
  type ServiceOpts,
} from "./service-opts";

/** Who named a version, as `VersionsService.setLabel` takes it. */
type NamedBy = Parameters<VersionsService["setLabel"]>[3];

/** One autosave, as `VersionsService.autosave` takes it. */
type AutosaveInput = Parameters<VersionsService["autosave"]>[0];

/** The history writes, each checked when the plugin says who it acts for. */
export interface PluginVersionWrites {
  /**
   * Name a version, or clear its name with `null`. Made as a
   * person, the person needs to read and update the document, and is the one
   * who named it: `by` left out records them, and a `by` naming anyone else is
   * refused.
   */
  setLabel(
    ref: VersionRef,
    versionNo: number,
    label: string | null,
    by?: NamedBy,
    opts?: ServiceOpts
  ): Promise<VersionRow>;
  /**
   * Discard a document's working draft in one locale. Made as a
   * person, the person needs to read and update the document. `version` is
   * the version the draft was read at (`_rev`) and the overwrite choice
   * (`_overwrite`): a discard is judged as a save of the change is, so one
   * made from an out-of-date read is refused with `STALE_VERSION`.
   */
  deleteWorkingDraft(
    ref: VersionRef,
    locale: string | null,
    opts?: ServiceOpts,
    version?: Readonly<Record<string, unknown>>
  ): Promise<number>;
  /**
   * Record an author's recovery point. Made as a person, the
   * person needs to read and update the document, its autosave must be on, and
   * the point is theirs: `createdBy` left out files it under them, and one
   * naming anyone else is refused. Stored, whoever the call is made as,
   * without password values, as REST stores one.
   */
  autosave(
    input: AutosaveInput,
    opts?: ServiceOpts
  ): Promise<AutosaveWriteResult>;
  /**
   * Restore a version into the document's working draft: the
   * fields `options.fields` names, or every field the version holds, go into
   * the drafts of the parts the version holds, and nothing published changes.
   * Refused where the collection or Single keeps no drafts. Made as a person,
   * the person needs to read and update the document, and a field they may not
   * read or write is left out and reported in `droppedFields`.
   * `options.version` is the version the document was read at (`_rev`) and the
   * overwrite choice (`_overwrite`), judged as a save's are.
   */
  restore(
    ref: VersionRef,
    versionNo: number,
    options?: {
      fields?: readonly string[];
      version?: Readonly<Record<string, unknown>>;
    },
    opts?: ServiceOpts
  ): Promise<RestoreVersionResult>;
  /**
   * Version pins on the plugin's own transaction: register a
   * holder, then pin, release and list its slots in `ctx.db.transaction` or
   * `ctx.services.collections.withTransaction`.
   */
  pins: PluginVersionPins;
}

/** A plugin's options, as every plugin service resolves them. */
type ResolvedOpts = Awaited<ReturnType<typeof resolveServiceOpts>>;

/**
 * The snapshot as the store will keep it, copied so it can be stripped
 * without changing the plugin's object. Read back from the store's own
 * serialization, so it takes what the store takes: a function is left out, a
 * `toJSON` is honoured, and what cannot be written is refused as it always was.
 */
function storedCopy(snapshot: unknown): unknown {
  return JSON.parse(serializeVersionSnapshot(snapshot)) as unknown;
}

/**
 * What the plugin handed its hooks, for every read a checked write makes of
 * the document, so a read hook that narrows by the request or the context
 * answers as it would for the caller's own read.
 */
function hookInputsOf(resolved: ResolvedOpts): {
  request?: Request;
  context?: Record<string, unknown>;
} {
  return {
    ...(resolved.request === undefined ? {} : { request: resolved.request }),
    ...(resolved.context === undefined ? {} : { context: resolved.context }),
  };
}

/** The person a checked history write is made as. */
interface HistoryWriter {
  user: UserContext;
  authenticatedScope?: AuthenticatedScope;
  actor: RequestActor;
  /** What the plugin handed its hooks, for the write's later reads. */
  hookInputs: { request?: Request; context?: Record<string, unknown> };
}

/**
 * The read half of the history handler's gates, in its order: the entity read
 * permission (refused as not found), the document readable (not found), and,
 * where a version is named, that version's language readable. Asked by every
 * checked history read, and first by every checked history write.
 */
async function assertReadGates(
  ref: VersionRef & { scopeKind: "collection" | "single" },
  user: UserContext,
  resolved: ResolvedOpts,
  logContext: Record<string, unknown>,
  // The version named, whose own language is asked about.
  versionNo?: number
): Promise<void> {
  const authenticatedScope = resolved.authenticatedScope;
  if (
    !(await canReadEntity(
      ref.scopeSlug,
      readAccessCaller({ user, authenticatedScope }),
      ref.scopeKind
    ))
  ) {
    throw NextlyError.notFound({
      logContext: { ...logContext, reason: "history-read-denied" },
    });
  }
  // With what the plugin handed its hooks, so a read hook that narrows by the
  // request or the context answers as it would for the caller's own read.
  await assertVersionDocumentReadable(
    ref.scopeKind,
    ref.scopeSlug,
    ref.entryId,
    user,
    authenticatedScope,
    hookInputsOf(resolved)
  );
  // A version is named in its own language's history, so the writer must be
  // able to read that language. Asked before the update rule, as REST's label
  // route asks it, so a caller refused both is told the version is not there
  // rather than that it may not change it.
  if (versionNo !== undefined) {
    await assertVersionLanguageReadable(
      {
        scopeKind: ref.scopeKind,
        slug: ref.scopeSlug,
        entryId: ref.entryId,
        user,
        authenticatedScope,
      },
      versionNo,
      hookInputsOf(resolved)
    );
  }
}

/**
 * The history handler's own gates, in its order: the read half
 * ({@link assertReadGates}), then the document updatable (forbidden), and for
 * an autosave the entity's autosave setting.
 */
async function assertHandlerGates(
  ref: VersionRef & { scopeKind: "collection" | "single" },
  user: UserContext,
  resolved: ResolvedOpts,
  write: "label" | "discard" | "autosave" | "restore",
  logContext: Record<string, unknown>,
  // The version a label names, whose own language is asked about.
  versionNo?: number
): Promise<void> {
  await assertReadGates(ref, user, resolved, logContext, versionNo);
  const authenticatedScope = resolved.authenticatedScope;
  await assertDocumentUpdatable(
    ref.scopeKind,
    ref.scopeSlug,
    ref.entryId,
    user,
    authenticatedScope
  );
  if (write === "autosave") {
    const policy = await resolveVersionsPolicy(ref.scopeKind, ref.scopeSlug);
    if (!policy?.drafts?.autosave?.enabled) {
      throw NextlyError.autosaveOff({
        scopeKind: ref.scopeKind,
        logContext: { ...logContext, reason: "autosave-not-enabled" },
      });
    }
  }
}

/**
 * The person this write is made as, judged as REST judges them, or `null` for
 * the plugin acting as itself.
 *
 * Resolved by the rule every plugin service uses, then asked the seam's own
 * question, so a call checked on `services.versions` refuses whom a checked
 * Direct API call refuses: a call naming nobody is refused as unauthenticated,
 * a plugin-defined person among them, since history has no rule such a person
 * can be judged by.
 */
async function checkedWriter(
  ref: VersionRef,
  resolved: ResolvedOpts,
  write: "label" | "discard" | "autosave" | "restore",
  // The version a label or a restore names, and the language a discard or an autosave
  // names, as the plugin passes it.
  at: { versionNo?: number; locale?: string | null } = {}
): Promise<HistoryWriter | null> {
  const config: DirectAPIConfig = callerConfig(resolved);
  const caller = checkedCaller({}, config);
  if (!caller) return null;

  const logContext = {
    write,
    scopeKind: ref.scopeKind,
    scopeSlug: ref.scopeSlug,
    entryId: ref.entryId,
    userId: caller.userId,
  };
  if (ref.scopeKind === "page") {
    throw NextlyError.forbidden({
      logContext: { ...logContext, reason: "checked-page-history-write" },
    });
  }

  // The route's half: both the collection and the Single history routes
  // earn `update-<slug>` through `requireCollectionAccess`, whose decision
  // `authorizeChecked` asks, telling the rule the languages that route tells
  // it: a discard or an autosave the language it names, kept as named, and a
  // label every language. Set here rather than inherited, so a plugin calling
  // from inside an operation in one language is judged as REST judges the
  // route, not in that operation's language.
  // A restore is judged as REST's restore route judges it: in every language,
  // as a label is, since the version it names may be any language's.
  await withRuleLanguage(
    write === "label" || write === "restore"
      ? everyLanguage()
      : registeredWriteAsNamedLanguagesFor(at.locale || undefined),
    () =>
      authorizeChecked(caller, {
        action: "update",
        resource: ref.scopeSlug,
      })
  );

  // The handler's half, in the handler's order.
  const user = resolved.user as unknown as UserContext;
  // Page history was refused above, so the kind is a collection or a Single.
  await assertHandlerGates(
    { ...ref, scopeKind: ref.scopeKind },
    user,
    resolved,
    write,
    logContext,
    at.versionNo
  );
  const authenticatedScope = resolved.authenticatedScope;

  return {
    user,
    authenticatedScope,
    actor: directApiActor({}, config) ?? { type: "user", id: user.id },
    hookInputs: hookInputsOf(resolved),
  };
}

/**
 * Whether `named` is the writer. A key is matched by its id where both carry
 * one, and by kind alone where either does not; the actor recorded is always
 * the writer's own, never the one the plugin named.
 */
function namesWriter(named: RequestActor, writer: HistoryWriter): boolean {
  if (named.type !== writer.actor.type) return false;
  if (named.type === "apiKey" && named.id === undefined) return true;
  return writer.actor.id === undefined || named.id === writer.actor.id;
}

function refuseOtherAuthor(
  ref: VersionRef,
  write: "label" | "autosave"
): never {
  throw NextlyError.forbidden({
    logContext: {
      reason: "checked-history-write-names-another-author",
      write,
      scopeKind: ref.scopeKind,
      scopeSlug: ref.scopeSlug,
      entryId: ref.entryId,
    },
  });
}

/**
 * A checked discard, made the way REST's is: through the shared discard,
 * which removes the draft while it holds the document, so a save landing
 * meanwhile is not lost, and records the discard in the document's history.
 *
 * That record names who acted, and a plugin does not know an API key's own
 * id, so a discard made with a key is refused rather than recorded against
 * the key's owner, who did not make it. The count is of the drafts removed.
 */
/**
 * A trusted plugin's discard of a working draft: through the document's own
 * service, as every other discard goes, never straight to the draft table. The
 * service deletes the draft under the document's lock and, in the same
 * transaction, moves the document's version: what a reader of the draft would
 * see has changed. Page history has no document version, so it keeps the
 * direct delete.
 */
async function discardTrusted(
  ref: VersionRef,
  locale: string | null,
  service: () => VersionsService,
  version: Readonly<Record<string, unknown>> | undefined
): Promise<number> {
  if (ref.scopeKind === "collection") {
    return getService("collectionsHandler")
      .getEntryService()
      .discardWorkingDraftCounted({
        collectionName: ref.scopeSlug,
        entryId: ref.entryId,
        locale,
        actor: SYSTEM_ACTOR,
        overrideAccess: true,
        version,
      });
  }
  if (ref.scopeKind === "single") {
    return getService("singleEntryService").discardWorkingDraftCounted({
      slug: ref.scopeSlug,
      entryId: ref.entryId,
      locale,
      actor: SYSTEM_ACTOR,
      overrideAccess: true,
      version,
    });
  }
  return service().deleteWorkingDraft(ref, locale);
}

async function discardAsWriter(
  ref: VersionRef,
  locale: string | null,
  writer: HistoryWriter,
  version: Readonly<Record<string, unknown>> | undefined
): Promise<number> {
  refuseKeyAsOwner(ref, writer, "discard");
  // Only collections and Singles have a working draft; page history was
  // refused before this, when the writer was judged.
  const scopeKind = ref.scopeKind === "single" ? "single" : "collection";
  const { removed } = await discardWorkingDraft({
    scopeKind,
    slug: ref.scopeSlug,
    entryId: ref.entryId,
    user: writer.user,
    locale,
    authenticatedScope: writer.authenticatedScope,
    actor: writer.actor,
    ...writer.hookInputs,
    version,
  });
  return removed;
}

/**
 * Refuse a write a key makes that would be the owner's, who did not make it.
 * A discard names the key by its id, and is refused to a key that has none
 * here. A recovery point is one row for each document and account, so any
 * key's would overwrite its owner's own unsaved work.
 */
function refuseKeyAsOwner(
  ref: VersionRef,
  writer: HistoryWriter,
  write: "discard" | "autosave"
): void {
  if (writer.actor.type !== "apiKey") return;
  if (write === "discard" && writer.actor.id !== undefined) return;
  throw NextlyError.forbidden({
    logContext: {
      reason: "checked-history-write-by-key-for-its-owner",
      write,
      scopeKind: ref.scopeKind,
      scopeSlug: ref.scopeSlug,
      entryId: ref.entryId,
    },
  });
}

/**
 * The history reads, each checked when the plugin says who it acts for, and
 * by default. With no options a read is a signed-out visitor's and is refused,
 * as a checked Direct API read naming nobody is. As a person it is judged as
 * REST's history reads judge that person: `read-<slug>`, the document readable
 * (refused as not found), a named version's language readable, and the
 * snapshot's fields their read rules withhold left out. `{ as: "system" }`
 * is trusted. A page's history, and the pending-edits rows a dashboard
 * authorizes row by row, have no REST read to be judged as, so a checked read
 * of either is refused rather than guessed at.
 */
export interface PluginVersionReads {
  /** @experimental A document's versions, newest first. */
  list(
    ref: VersionRef,
    options?: VersionListOptions,
    opts?: ServiceOpts
  ): ReturnType<VersionsService["list"]>;
  /** @experimental One version, its snapshot included. */
  get(
    ref: VersionRef,
    versionNo: number,
    opts?: ServiceOpts
  ): ReturnType<VersionsService["get"]>;
  /**
   * @experimental An author's recovery point. Checked, only the caller's own,
   * as REST's autosave read answers only the caller's.
   */
  getAutosave(
    ref: VersionRef,
    createdBy: string | null,
    opts?: ServiceOpts
  ): ReturnType<VersionsService["getAutosave"]>;
  /** @experimental Rows of documents with unpublished changes, for a dashboard. */
  pendingEditRows(
    input: Parameters<VersionsService["pendingEditRows"]>[0],
    opts?: ServiceOpts
  ): ReturnType<VersionsService["pendingEditRows"]>;
}

/** The person a checked history read is made as, as {@link checkedWriter} finds one. */
interface HistoryReader {
  user: UserContext;
  authenticatedScope?: AuthenticatedScope;
}

/**
 * The person this read is made as, judged as REST's history reads judge them,
 * or `null` for the plugin acting as itself. A call naming nobody is refused
 * as unauthenticated, as a checked Direct API read naming nobody is.
 */
async function checkedReader(
  ref: VersionRef,
  resolved: ResolvedOpts,
  read: "list" | "get" | "autosave",
  // The version a `get` reads, and the language a `list` names.
  at: { versionNo?: number; locale?: string } = {}
): Promise<HistoryReader | null> {
  const caller = checkedCaller({}, callerConfig(resolved));
  if (!caller) return null;
  const logContext = {
    read,
    scopeKind: ref.scopeKind,
    scopeSlug: ref.scopeSlug,
    entryId: ref.entryId,
    userId: caller.userId,
  };
  if (ref.scopeKind === "page") {
    throw NextlyError.forbidden({
      logContext: { ...logContext, reason: "checked-page-history-read" },
    });
  }
  // The route's half: `read-<slug>`, asked in the languages REST's route for
  // this read is admitted in.
  const admitted = await admitHistoryRead(
    caller,
    historyRoute(ref.scopeKind, read, at.locale),
    ref.scopeSlug
  );
  const user = resolved.user as unknown as UserContext;
  // The handler's half, in the language the read was admitted in, so the
  // entity's read permission is asked as the route's was; the document and
  // version gates then ask each language they return in its own right.
  // Page history was refused above, so the kind is a collection or a Single.
  const checked = { ...ref, scopeKind: ref.scopeKind };
  await withRuleLanguage(admitted, () =>
    assertReadGates(checked, user, resolved, logContext, at.versionNo)
  );
  return { user, authenticatedScope: resolved.authenticatedScope };
}

/**
 * The REST route a checked history read is judged as. A list or a version is
 * judged as the published version routes judge it (`READ_DOCUMENT_HISTORY`):
 * in the language a list names or, naming none, in any one language alone,
 * since the document's gate then narrows what is returned to the readable
 * languages. A recovery point is judged as REST's autosave read, which answers
 * the caller's latest whatever its language, and so is told every language.
 */
function historyRoute(
  scopeKind: "collection" | "single",
  read: "list" | "get" | "autosave",
  locale: string | undefined
): RouteOperation {
  if (read === "autosave") {
    return {
      method: scopeKind === "single" ? "getSingleAutosave" : "getEntryAutosave",
      params: {},
    };
  }
  return {
    method: READ_DOCUMENT_HISTORY,
    params: read === "list" && !noLanguage(locale) ? { locale: locale! } : {},
  };
}

/**
 * `read-<slug>` for a checked history read, asked as REST's collection gate
 * asks it of `route`: in each language the route is admitted in
 * (`admittingLanguages`), admitted in the first that admits it, and refused
 * as the first refuses where none does. Only the refusal is recorded, as a
 * route records it once, so a language tried on the way to one that admits
 * logs nothing. Returns the language that admitted it.
 */
async function admitHistoryRead(
  caller: AuthContext,
  route: RouteOperation,
  slug: string
): Promise<RuleLanguage> {
  const ask = (language: RuleLanguage) =>
    withRuleLanguage(language, () => authorizeCaller(caller, "read", slug));
  const [first, ...others] = admittingLanguages(route);
  const answer = await ask(first);
  if (!isErrorResponse(answer)) return first;
  for (const language of others) {
    if (!isErrorResponse(await ask(language))) return language;
  }
  throw toNextlyAuthError(answer);
}

/**
 * The languages among `locales` whose history the reader may see. A row in no
 * language is every reader's who passed the document's gates.
 */
async function readableAmong(
  ref: VersionRef & { scopeKind: "collection" | "single" },
  reader: HistoryReader,
  resolved: ResolvedOpts,
  locales: readonly string[]
): Promise<ReadonlySet<string>> {
  return locales.length === 0
    ? new Set()
    : readableHistoryLocales(
        ref.scopeKind,
        ref.scopeSlug,
        ref.entryId,
        reader.user,
        reader.authenticatedScope,
        hookInputsOf(resolved),
        locales
      );
}

/** Whether a row is in no language. */
const noLanguage = (locale: string | null | undefined): boolean =>
  locale === null || locale === undefined || locale === "";

/**
 * The languages a checked list pages among: the one its options name, or
 * those they name, or else every language the history can hold, each kept
 * only where the reader may read the document in it. Asked before the page
 * is read, as REST's list asks: a page read first and filtered after comes
 * back short, or empty, while readable history lies further back. `null`
 * where the options name one language the reader may not read.
 */
async function listLanguages(
  ref: VersionRef & { scopeKind: "collection" | "single" },
  reader: HistoryReader,
  resolved: ResolvedOpts,
  options: VersionListOptions
): Promise<Pick<VersionListOptions, "locale" | "locales"> | null> {
  const named = noLanguage(options.locale) ? undefined : options.locale!;
  const asked =
    named !== undefined
      ? [named]
      : (options.locales ?? [
          ...(await historyLanguagesOf(ref.scopeKind, ref.scopeSlug)),
        ]);
  const readable = await readableAmong(ref, reader, resolved, asked);
  if (named !== undefined && !readable.has(named)) return null;
  return historyListLanguages(named, readable);
}

/**
 * `options` without the language they name, which {@link listLanguages}
 * answers in its place: an empty one reads as none, so it must not also reach
 * the read as a filter matching no language.
 */
function withoutLocale(options: VersionListOptions): VersionListOptions {
  const { locale, ...rest } = options;
  void locale;
  return rest;
}

/** The history reads, checked as {@link PluginVersionReads} says. */
export function pluginVersionReads(
  versions: () => VersionsService
): PluginVersionReads {
  /** The ref as checked: by then a collection's or a Single's. */
  const checkedRef = (ref: VersionRef) =>
    ref as VersionRef & { scopeKind: "collection" | "single" };
  return {
    list: (ref, options = {}, opts) =>
      runAsCalled(opts, async resolved => {
        const reader = await checkedReader(ref, resolved, "list", {
          locale: options.locale,
        });
        if (!reader) return versions().list(ref, options);
        const languages = await listLanguages(
          checkedRef(ref),
          reader,
          resolved,
          options
        );
        if (languages === null) return [];
        // A checked list never includes recovery points, as REST's history
        // list never does: they are their authors' own (`getAutosave`).
        const rows = await versions().list(ref, {
          ...withoutLocale(options),
          includeAutosave: false,
          ...languages,
        });
        // Each row names only the restored fields this reader may read, as
        // REST's list answers them.
        return readableFieldSources(rows, {
          ref,
          user: reader.user,
          authenticatedScope: reader.authenticatedScope,
        });
      }),
    get: (ref, versionNo, opts) =>
      runAsCalled(opts, async resolved => {
        const reader = await checkedReader(ref, resolved, "get", {
          versionNo,
        });
        const row = await versions().get(ref, versionNo);
        if (!reader) return row;
        await redactSnapshotForUser(
          row,
          checkedRef(ref).scopeKind,
          ref.scopeSlug,
          reader.user,
          reader.authenticatedScope
        );
        // The restored fields it names, as the reader may read them, as
        // REST's version read answers them.
        const [judged] = await readableFieldSources([row], {
          ref,
          user: reader.user,
          authenticatedScope: reader.authenticatedScope,
        });
        return { ...row, fieldSources: judged.fieldSources };
      }),
    getAutosave: (ref, createdBy, opts) =>
      runAsCalled(opts, async resolved => {
        const reader = await checkedReader(ref, resolved, "autosave");
        if (reader && createdBy !== reader.user.id) {
          throw NextlyError.forbidden({
            logContext: {
              reason: "checked-autosave-read-names-another-author",
              userId: reader.user.id,
            },
          });
        }
        const row = await versions().getAutosave(ref, createdBy);
        if (!row || !reader) return row;
        // A point in a language the reader may not read the document in is
        // answered as none, as REST answers it.
        if (
          !noLanguage(row.locale) &&
          !(
            await readableAmong(checkedRef(ref), reader, resolved, [
              row.locale!,
            ])
          ).has(row.locale!)
        ) {
          return undefined;
        }
        await redactSnapshotForUser(
          row,
          checkedRef(ref).scopeKind,
          ref.scopeSlug,
          reader.user,
          reader.authenticatedScope
        );
        return row;
      }),
    pendingEditRows: (input, opts) =>
      runAsCalled(opts, async resolved => {
        const caller = checkedCaller({}, callerConfig(resolved));
        if (caller) {
          throw NextlyError.forbidden({
            logContext: {
              reason: "checked-pending-edits-read",
              userId: caller.userId,
            },
          });
        }
        return versions().pendingEditRows(input);
      }),
  };
}

/** `ctx.services.versions`' writes, over the host's versions service. */
export function pluginVersionWrites(
  service: () => VersionsService,
  /** The plugin whose namespace its pin holders are named in. */
  pluginName?: string
): PluginVersionWrites {
  return {
    pins: pluginVersionPins(pluginName),
    setLabel(ref, versionNo, label, by, opts) {
      return runAsCalled(opts, async resolved => {
        const writer = await checkedWriter(ref, resolved, "label", {
          versionNo,
        });
        if (!writer) return service().setLabel(ref, versionNo, label, by);
        if (by && !namesWriter(by.actor, writer)) {
          refuseOtherAuthor(ref, "label");
        }
        // The namer is the writer, by the name the writer is known by: never
        // a name the plugin passes, which could be anyone's. A key whose own
        // id is not known here is named by no one, as an event naming its
        // owner would put a person against a change they did not make.
        const namer =
          writer.actor.id === undefined
            ? undefined
            : { actor: writer.actor, personName: writer.user.name ?? null };
        // The version is a copy of the document, so it is handed back as the
        // writer may read it. Redacted before anything is written: a
        // redaction that cannot be made refuses the call with nothing changed,
        // rather than failing after the label and its history event are in.
        const shown = await service().get(ref, versionNo);
        await redactSnapshotForUser(
          shown,
          ref.scopeKind,
          ref.scopeSlug,
          writer.user,
          writer.authenticatedScope
        );
        const row = await service().setLabel(ref, versionNo, label, namer);
        return { ...row, snapshot: shown.snapshot };
      });
    },

    deleteWorkingDraft(ref, locale, opts, version) {
      return runAsCalled(opts, async resolved => {
        // A collection's or Single's discard takes the document's row lock in
        // a transaction of its own. Inside the plugin's open transaction,
        // which may hold that lock, it would wait on it until the database
        // gave up, on the dialects whose transactions take a connection each;
        // it is refused at once instead, on every dialect.
        if (ref.scopeKind === "collection" || ref.scopeKind === "single") {
          assertNoOpenTransaction(
            getService("adapter"),
            "versions.deleteWorkingDraft"
          );
        }
        const writer = await checkedWriter(ref, resolved, "discard", {
          locale,
        });
        // Judged on the version the draft was read at, as a save of it is.
        if (!writer) return discardTrusted(ref, locale, service, version);
        return discardAsWriter(ref, locale, writer, version);
      });
    },

    restore(ref, versionNo, options, opts) {
      return runAsCalled(opts, async resolved => {
        if (ref.scopeKind === "page") {
          throw NextlyError.forbidden({
            logContext: {
              reason: "page-history-restore",
              scopeSlug: ref.scopeSlug,
              entryId: ref.entryId,
            },
          });
        }
        // A restore's update takes the document's row lock in a transaction
        // of its own. Inside the plugin's open transaction, which may hold
        // that lock, it would wait on it until the database gave up, as a
        // discard would; it is refused at once instead, before any read.
        assertNoOpenTransaction(getService("adapter"), "versions.restore");
        const writer = await checkedWriter(ref, resolved, "restore", {
          versionNo,
        });
        // The same restore REST's route runs once its gates have passed; a
        // trusted call runs it with no person to judge. A trusted call made
        // for a named person is still theirs: their actor, never their gates.
        const named = resolved.user?.id;
        return restoreVersion({
          scopeKind: ref.scopeKind,
          slug: ref.scopeSlug,
          entryId: ref.entryId,
          versionNo,
          ...(writer
            ? {
                user: writer.user,
                actor: writer.actor,
                ...(writer.authenticatedScope
                  ? { authenticatedScope: writer.authenticatedScope }
                  : {}),
              }
            : named === undefined
              ? {}
              : { actor: { type: "user" as const, id: String(named) } }),
          // What the plugin hands its hooks, for the update the restore makes.
          ...hookInputsOf(resolved),
          ...(options?.fields ? { fields: options.fields } : {}),
          ...(options?.version ? { version: options.version } : {}),
        });
      });
    },

    autosave(input, opts) {
      return runAsCalled(opts, async resolved => {
        const writer = await checkedWriter(input.ref, resolved, "autosave", {
          locale: input.locale,
        });
        if (writer) refuseKeyAsOwner(input.ref, writer, "autosave");
        const named = input.createdBy ?? null;
        if (writer && named !== null && named !== writer.user.id) {
          refuseOtherAuthor(input.ref, "autosave");
        }
        // Stored as REST stores one, without password values, whoever the
        // call is made as.
        const snapshot = storedCopy(input.snapshot);
        await stripAutosavePasswords(
          input.ref.scopeKind,
          input.ref.scopeSlug,
          snapshot
        );
        return service().autosave({
          ...input,
          snapshot,
          ...(writer ? { createdBy: writer.user.id } : {}),
        });
      });
    },
  };
}
