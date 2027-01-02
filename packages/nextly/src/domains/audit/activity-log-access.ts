/**
 * Who may read the Activity log, which of its rows each reader is shown, and
 * which of a row's fields only an owner is given.
 *
 * Three questions, answered here once for every door onto the log (its list,
 * one row by id, its filter choices, its counts and its export):
 *
 * - May this person open the log at all? Only by holding "View activity log"
 *   (`read-activity-log`), refused with the same answer as any other missing
 *   permission ({@link requireActivityLogReader}).
 * - Which rows may they see? Each row is judged by what it is about, by the
 *   permission that guards that thing in the admin ({@link visibleActivityRows}).
 *   A row nothing can judge is an owner's alone, shown without the document
 *   it names, and a reader whose access could not be worked out sees no row.
 * - Which fields? A row's IP address and browser are an owner's alone, and
 *   {@link visibleActivityRows} leaves them out of everyone else's rows
 *   rather than blanking them.
 *
 * "Owner" means a caller holding super-admin authority, asked of the one
 * access decision. Every narrower view a door needs, such as a count or the
 * filter choices, is derived from {@link visibleActivityRows}' answer, never
 * computed beside it.
 *
 * @module domains/audit/activity-log-access
 * @experimental
 */

import { superAdminRefusedOn } from "../../auth/access/closed-to-super-admin-refusal";
import { declaresRule } from "../../auth/access/decide";
import { withLookupsThatFail } from "../../auth/access/lookup-failures";
import {
  registeredReadLanguagesFor,
  withRuleLanguage,
} from "../../auth/access/rule-language";
import { scopeHoldsSuperAdmin } from "../../auth/authenticated-scope";
import {
  callerIsSuperAdminOrRefuse,
  entityReadVerdicts,
  getRBACService,
  readAccessCaller,
  type EntityKindsRead,
  type EntityReadVerdict,
} from "../../auth/entity-read-access";
import {
  authorizeListRead,
  LIST_READ_GATES,
  type ListReadGate,
} from "../../auth/list-read-gates";
import { isErrorResponse, type AuthContext } from "../../auth/middleware";
import { toNextlyAuthError } from "../../auth/middleware/to-nextly-error";
import { safeCode } from "../../database/errors";
import { ruleCouldNotRunIn } from "../../errors/rule-could-not-run";
import { getNextlyLogger } from "../../observability/logger";
import {
  activityMetadataOf,
  changedFieldsOf,
} from "../../services/dashboard/activity-changes";
import type { ReadCaller } from "../../services/dashboard/readable-resources";
import {
  resolveDocumentVisibilityScope,
  settleVisibleDocuments,
  type DocumentRef,
  type DocumentVisibilityScope,
} from "../../services/lib/document-visibility";
import { existingDocumentIds } from "../../services/lib/readable-documents";
import { kindsReadOf } from "../../services/lib/registered-content-slugs";

import {
  historyOfRemovedDocuments,
  statedKindOf,
  statesAnotherKind,
  subjectOf,
  withoutDocument,
} from "./activity-subject";
import { CORE_DOTTED_AUDIT_KINDS } from "./core-dotted-kinds";
import { publishedPluginAuditKinds } from "./plugin-audit-kinds";
import { SECURITY_KINDS, type SecurityKind } from "./security-kinds";
import { SETTINGS_ACTIVITY_NAMESPACES } from "./settings-activity-namespaces";
import { readableSettingsAreas } from "./settings-area-readers";

/**
 * The permission that opens the Activity log: `read-activity-log`, shown as
 * "View activity log". Every door asks it through
 * {@link requireActivityLogReader}, so the read, the export and the command
 * line ask one grant.
 */
const ACTIVITY_LOG_READ: ListReadGate = {
  action: "read",
  resource: "activity-log",
};

/**
 * Refuses a caller without "View activity log", with the answer every
 * missing permission gets, and hands the caller back otherwise. The gate the
 * read, the export and `nextly activity` run before anything else.
 *
 * @experimental
 */
export async function requireActivityLogReader(
  auth: AuthContext
): Promise<AuthContext> {
  const verdict = await authorizeListRead(auth, ACTIVITY_LOG_READ);
  if (isErrorResponse(verdict)) throw toNextlyAuthError(verdict);
  return verdict;
}

/** The system lists a row may need, each read through its own list's gate. */
type SystemList = "users" | "roles" | "apiKeys";

const SYSTEM_LISTS: readonly SystemList[] = ["users", "roles", "apiKeys"];

/**
 * A reader of the log, resolved once per request: what every row is judged
 * against. Build it with {@link resolveActivityViewer}.
 *
 * `none` is a reader who sees no row and no owner-only field: `refused` where
 * the reader is not who the content rules would judge, `unresolved` where
 * what they may read could not be worked out. A failure to learn what someone
 * may read is never an answer that lets them read more, and an `unresolved`
 * reader's answer says it is incomplete.
 *
 * @experimental
 */
export type ActivityViewer =
  | { readonly kind: "none"; readonly reason: "refused" | "unresolved" }
  | {
      readonly kind: "resolved";
      /** Holds super-admin authority, so passes every check but a content read rule. */
      readonly owner: boolean;
      /**
       * Whether the owner check could not be answered: the reader is then
       * treated as no owner, and every answer for them is incomplete.
       */
      readonly ownerUnknown: boolean;
      /** Who is asking, as the content read rules judge them. */
      readonly caller: ReadCaller;
      /** The system lists (users, roles, API keys) this reader may open. */
      readonly lists: ReadonlySet<SystemList>;
      /** The settings areas whose activity this reader may read. */
      readonly areas: ReadonlySet<string>;
      /** The content registry and languages, as one snapshot. */
      readonly documents: DocumentVisibilityScope;
    };

const REFUSED: ActivityViewer = { kind: "none", reason: "refused" };
const UNRESOLVED: ActivityViewer = { kind: "none", reason: "unresolved" };

/**
 * The reader `auth` is, for judging rows of the log.
 *
 * Refuses a caller without "View activity log" first: the permission is the
 * precondition, so no row is judged for someone who may not open the log.
 * `caller` is the same person as `auth`, in the shape the content read rules
 * take (`readCaller` builds it from `auth`).
 *
 * Fails closed. A reader `caller` does not match is refused. A lookup that
 * throws, a settings area whose check fails and a content registry that could
 * not be listed each give a reader who sees no rows, and whose answer says it
 * is incomplete. A failed owner check reads as not an owner, so it gives
 * fewer rows, and says so too.
 *
 * @experimental
 */
export async function resolveActivityViewer(
  auth: AuthContext,
  caller: ReadCaller
): Promise<ActivityViewer> {
  await requireActivityLogReader(auth);
  // The gate and the lists are asked of `auth`, the content rules of `caller`:
  // two people would mix one person's gate with another's verdicts.
  if (!samePerson(auth, caller)) return REFUSED;
  try {
    const access = readAccessCaller(caller);
    const [owner, documents] = await Promise.all([
      ownerOf(access),
      resolveDocumentVisibilityScope(),
    ]);
    // A registry that could not be listed is a floor, not the registry: a
    // live collection would read as gone, and its rows as nothing anyone can
    // judge. So no row is judged against it.
    if (documents.degraded) return UNRESOLVED;
    // The lists and areas are asked with lookups that fail rather than
    // refuse, as the verdicts are (`logEntityVerdicts`), so a check that
    // could not be answered fails the reader, who is then told the answer is
    // incomplete, rather than reading as a list or area they may not open.
    const [lists, areas] = await withLookupsThatFail(
      () => Promise.all([readableLists(auth), readableAreas(access)]),
      owner.holds ? "roles" : "every"
    );
    return {
      kind: "resolved",
      owner: owner.holds,
      ownerUnknown: owner.unknown,
      caller,
      lists,
      areas,
      documents,
    };
  } catch (error) {
    getNextlyLogger().warn({
      msg: "The Activity log could not work out what this reader may see, so it shows them no rows.",
      error: error instanceof Error ? error.message : String(error),
    });
    return UNRESOLVED;
  }
}

/**
 * Whether the reader holds super-admin authority, and whether that could be
 * answered at all: `callerIsSuperAdmin`'s question, in the form that says so
 * when a person's roles cannot be read rather than answering "no".
 */
async function ownerOf(
  access: ReturnType<typeof readAccessCaller>
): Promise<{ holds: boolean; unknown: boolean }> {
  try {
    return { holds: await callerIsSuperAdminOrRefuse(access), unknown: false };
  } catch {
    return { holds: false, unknown: true };
  }
}

/**
 * Whether `auth` and `caller` are one person, asking the same way: the same
 * user, and both a session or both one API key, with the same grants and the
 * same super-admin authority. The grants are compared as sets, so a list
 * padded with repeats cannot pass for one it does not hold.
 */
function samePerson(auth: AuthContext, caller: ReadCaller): boolean {
  if (!auth.userId || String(caller.user.id) !== auth.userId) return false;
  const scope = caller.authenticatedScope;
  const keyed = scope?.actorType === "apiKey";
  if ((auth.authMethod === "api-key") !== keyed) return false;
  if (!keyed) return true;
  const scoped = new Set(scope.permissions);
  const granted = new Set(auth.permissions);
  const sameGrants =
    scoped.size === granted.size &&
    [...scoped].every(slug => granted.has(slug));
  return (
    sameGrants &&
    scopeHoldsSuperAdmin(scope) === (auth.keyHoldsSuperAdmin === true)
  );
}

/**
 * The settings areas whose activity a reader may read, each asked of the
 * permission the area states. Unlike a list of what is readable, a check that
 * fails is not read as a refusal of that area alone: run with lookups that
 * fail, it fails the whole reader, so a reader whose access was only partly
 * worked out is shown no rows and told so.
 */
async function readableAreas(
  access: ReturnType<typeof readAccessCaller>
): Promise<ReadonlySet<string>> {
  // Owners pass every area apart (`meetsWithoutContent`), so an owners-only
  // namespace reads as no one else's here.
  return readableSettingsAreas(access, false);
}

/** The system lists `auth` may open, each asked of that list's own gate. */
async function readableLists(
  auth: AuthContext
): Promise<ReadonlySet<SystemList>> {
  const verdicts = await Promise.all(
    SYSTEM_LISTS.map(
      async list =>
        [
          list,
          !isErrorResponse(
            await authorizeListRead(auth, LIST_READ_GATES[list])
          ),
        ] as const
    )
  );
  return new Set(verdicts.filter(([, may]) => may).map(([list]) => list));
}

/**
 * What {@link visibleActivityRows} answers: the rows the reader is shown, and
 * whether any were left out, or shown without the document they name, because a
 * read rule could not run.
 *
 * @experimental
 */
export interface VisibleActivityRows<T> {
  rows: T[];
  incomplete: boolean;
}

/**
 * One row of the log, from either of its tables, as Drizzle reads it (schema
 * property names: `collection`, `entryId`, `subjectKind`, `kind`, ...).
 *
 * @experimental
 */
export type ActivityLogRow =
  | { readonly source: "activity"; readonly row: Record<string, unknown> }
  | { readonly source: "audit"; readonly row: Record<string, unknown> };

/** What a row needs of its reader. */
type RowNeed =
  /** Nothing can judge it, so it is an owner's alone. */
  | { readonly kind: "owner" }
  /**
   * It names a document or collection that can no longer be judged (removed,
   * or a deleted entry): an owner's alone, without the document.
   */
  | { readonly kind: "unjudgeable" }
  /** Every one of these system lists. */
  | { readonly kind: "lists"; readonly lists: readonly SystemList[] }
  /**
   * Being the person who acted, `actorUserId` (none when the row names no
   * one): a row its actor alone reads, besides an owner.
   */
  | { readonly kind: "own"; readonly actorUserId: string | undefined }
  /** The read of this settings area. */
  | { readonly kind: "area"; readonly area: string }
  /**
   * The read rule of this collection or Single, with no document named,
   * `expected` being which of the two the row was judged as, asked in the
   * language the row records (`locale`), or as any read is where it records
   * none. With `linkForOwnersOnly`, anyone but an owner is shown the row
   * without the link it names.
   */
  | {
      readonly kind: "entity";
      readonly slug: string;
      readonly locale: string | null;
      readonly expected: "collection" | "single";
      readonly linkForOwnersOnly?: true;
    }
  /** The read rule of this document. */
  | { readonly kind: "document"; readonly ref: DocumentRef }
  /**
   * The read of this settings area AND the read rule of the document the
   * row names: a change to one of a release's documents, shown to a reader
   * of releases who may also read that document, as the release's own
   * history is shown (`historyVisibleTo`), or a plugin's row held to its
   * entry. `ref` is `null` for a document
   * that can no longer be judged. An owner is shown a row whose document is
   * refused or unjudgeable without the document's id (`settingsRowAsShown`).
   */
  | {
      readonly kind: "areaDocument";
      readonly area: string;
      readonly ref: DocumentRef | null;
    }
  /**
   * The read of this settings area, for the row of an agent's tool call, which
   * names the document it was about only as far as its reader may read it:
   * the entry (`ref`) where they may read it, else its collection or Single
   * (`slug`, `expected`) where they may read that, else nothing. The row
   * itself is never left out, so it never says that something is there: an
   * entry the reader may not read, one that isn't there and a collection the
   * site hasn't got all read alike.
   */
  | {
      readonly kind: "areaCall";
      readonly area: string;
      readonly slug: string;
      readonly expected: "collection" | "single";
      readonly locale: null;
      readonly ref: DocumentRef | null;
    };

/**
 * The security rows each list guards. A role given or taken names a person
 * and a role, so it needs both; a key's change needs the API keys' list; a
 * role's own change, made or deleted, needs the roles list; every other kind
 * here names a person.
 */
const AUDIT_KINDS_BY_LISTS: ReadonlyMap<string, readonly SystemList[]> =
  new Map([
    ["login-failed", ["users"]],
    ["login-succeeded", ["users"]],
    ["password-changed", ["users"]],
    ["user-deleted", ["users"]],
    // An account added, invited, changed, switched off or on, or an
    // invitation taken up: read on the users list, as its deletion is.
    ["user-created", ["users"]],
    ["user-invited", ["users"]],
    ["user-invite-accepted", ["users"]],
    ["user-updated", ["users"]],
    ["user-deactivated", ["users"]],
    ["user-reactivated", ["users"]],
    // A role made, changed or deleted, or what it grants: read on the Roles
    // screen, beside the role itself.
    ["role-created", ["roles"]],
    ["role-updated", ["roles"]],
    ["role-permissions-changed", ["roles"]],
    ["role-deleted", ["roles"]],
    ["role-assigned", ["users", "roles"]],
    ["role-revoked", ["users", "roles"]],
    // Set on the Roles screen, beside the roles it narrows.
    ["collection-super-admin-access-changed", ["roles"]],
    // A permission's own definition made, changed or deleted: read on the
    // Roles screen, whose permission matrix lists them, as the permissions
    // list itself is read with the roles' read.
    ["permission-created", ["roles"]],
    ["permission-updated", ["roles"]],
    ["permission-deleted", ["roles"]],
    // A sign-in provider unlinked from an account: read on the users list,
    // as the account's identities are.
    ["identity-unlinked", ["users"]],
    // A key made, changed or revoked: read on the API keys' own list.
    ["api-key-created", ["apiKeys"]],
    ["api-key-updated", ["apiKeys"]],
    ["api-key-revoked", ["apiKeys"]],
  ]);

/**
 * The security kinds an owner and the row's own actor read, and no one else:
 * an export of the log is shown to the person who made it, so the record of
 * it the export promises is one they can find. Its facts hold the filters it
 * was made under (a collection's slug, an entry's or a key's id, an agent's
 * name), which another reader may have no right to see, so no list's read
 * opens it to them. Typed against the kinds, so a renamed kind fails to
 * compile here.
 */
const OWN_ROW_AUDIT_KINDS: ReadonlySet<string> = new Set<SecurityKind>([
  "activity-log-exported",
]);

/** The security rows about a preview link, made or ended. */
const PREVIEW_LINK_KINDS: ReadonlySet<string> = new Set([
  "preview-link-minted",
  "preview-link-revoked",
  "preview-links-revoked",
]);

/**
 * The security rows about one document: a preview link made or ended for it,
 * and a private file handed out from it or uploaded to it.
 */
const DOCUMENT_AUDIT_KINDS: ReadonlySet<string> = new Set([
  ...PREVIEW_LINK_KINDS,
  "file.downloaded",
  "file.uploaded",
]);

/**
 * The security rows an owner alone reads, named rather than left to the
 * fall-through: a request refused by the cross-site check names nobody and no
 * document, so no one's own read rule can judge it. Typed against the kinds,
 * so a renamed kind fails to compile here. A retention window changing is
 * configuration taking effect rather than anything a person did, and it names
 * no person, list or document whose read rule could judge it, so the record of
 * the change is the owners'.
 */
const OWNER_AUDIT_KINDS: ReadonlySet<string> = new Set<SecurityKind>([
  "csrf-failed",
  "audit-retention-changed",
]);

/** The rule a security kind is named under, with what that rule needs. */
type SecurityKindRule =
  | { readonly rule: "lists"; readonly lists: readonly SystemList[] }
  | { readonly rule: "document" }
  | { readonly rule: "owner" }
  | { readonly rule: "own" };

/**
 * Which rule reads a security kind: a list's read, a document's read rule, an
 * owner's alone, or `undefined` for a kind no rule here names. The one
 * classification: the reader's dispatch ({@link auditNeed}) and the summary a
 * test reads ({@link securityKindReadRule}) both take it from here.
 */
function securityKindRule(kind: string): SecurityKindRule | undefined {
  const lists = AUDIT_KINDS_BY_LISTS.get(kind);
  if (lists) return { rule: "lists", lists };
  if (DOCUMENT_AUDIT_KINDS.has(kind)) return { rule: "document" };
  if (OWNER_AUDIT_KINDS.has(kind)) return { rule: "owner" };
  if (OWN_ROW_AUDIT_KINDS.has(kind)) return { rule: "own" };
  return undefined;
}

/**
 * Whether `viewer` may be told who made an API key: whether they would be
 * shown a key's own security row (`api-key-created`, which names its maker),
 * asked of the need and the check that row is read by, not a second one.
 */
export function readsKeyMakers(viewer: ActivityViewer): boolean {
  if (viewer.kind !== "resolved") return false;
  return meetsWithoutContent(
    auditNeed({ kind: "api-key-created" }, viewer.documents),
    viewer
  );
}

/**
 * The name of the rule that reads a security kind, or `undefined` for one
 * that falls through to owners only. Derived from {@link securityKindRule},
 * which the reader dispatches on, and exported so a test holds every declared
 * security kind to a rule of its own: a kind added without one fails it.
 */
export function securityKindReadRule(
  kind: string
): SecurityKindRule["rule"] | undefined {
  return securityKindRule(kind)?.rule;
}

/**
 * Whether a row's recorded language can be judged: none recorded, a site
 * without languages, or one the site still configures. A language the site no
 * longer has is not read as its default, as the document checks do not.
 */
function languageKnown(
  locale: string | null,
  documents: DocumentVisibilityScope
): boolean {
  return (
    locale === null ||
    documents.locales === null ||
    documents.locales.has(locale)
  );
}

/** A metadata value when it is a non-empty string. */
function textOf(value: unknown): string | undefined {
  return typeof value === "string" && value !== "" ? value : undefined;
}

/**
 * The document a security row names, from its metadata: a collection's entry
 * (`collection` with `entryId`, or `id` for a file's download or upload), in the language the
 * row names. `undefined` where it names none, as a site-wide revocation of
 * every preview link does.
 */
function auditDocumentOf(
  metadata: Record<string, unknown> | null
): DocumentRef | undefined {
  if (!metadata) return undefined;
  const locale = textOf(metadata.locale) ?? null;
  const slug = textOf(metadata.collection);
  const entryId = textOf(metadata.entryId) ?? textOf(metadata.id);
  if (slug === undefined || entryId === undefined) return undefined;
  return { kind: "collection", slug, entryId, locale };
}

/**
 * What a security row about a Single needs of its reader.
 *
 * A preview link's row records the Single, not which of its documents, so it
 * is judged by the Single's current read rule, in the language the row
 * records where it records one. A Single removed and made
 * again under the same slug is judged by the new Single's rule: anyone but an
 * owner is shown the row without the link's id and address, so all such a
 * reader learns is that a link was made or ended, when and by whom. A slug
 * that names no Single today, or one a collection now holds, and any other
 * kind of row about a Single, is judged by nothing but an owner; so is a row
 * recording a language the site no longer has.
 */
function singleRowNeed(
  kind: string,
  slug: string,
  locale: string | null,
  documents: DocumentVisibilityScope
): RowNeed {
  return PREVIEW_LINK_KINDS.has(kind) &&
    documents.kinds.get(slug) === "single" &&
    languageKnown(locale, documents)
    ? {
        kind: "entity",
        slug,
        locale,
        expected: "single",
        linkForOwnersOnly: true,
      }
    : { kind: "unjudgeable" };
}

/** What a security row about one document needs of its reader. */
function documentRowNeed(
  kind: string,
  row: Record<string, unknown>,
  documents: DocumentVisibilityScope
): RowNeed {
  const metadata = activityMetadataOf(row.metadata);
  const single = textOf(metadata?.single);
  if (single !== undefined) {
    return singleRowNeed(
      kind,
      single,
      textOf(metadata?.locale) ?? null,
      documents
    );
  }
  const ref = auditDocumentOf(metadata);
  // No document named (a site-wide revocation): an owner's.
  if (ref === undefined) return { kind: "owner" };
  // One in a collection the site no longer has, or in a language it no
  // longer has: nothing can judge it.
  return documentNeed(ref, documents);
}

/** What a security row needs of its reader, by its kind. */
function auditNeed(
  row: Record<string, unknown>,
  documents: DocumentVisibilityScope
): RowNeed {
  const kind = textOf(row.kind) ?? "";
  // A kind named under a rule is read by that rule; the switch is exhaustive,
  // so a rule added to the classification without a dispatch fails to build.
  const named = securityKindRule(kind);
  if (named !== undefined) {
    switch (named.rule) {
      case "lists":
        return { kind: "lists", lists: named.lists };
      case "document":
        return documentRowNeed(kind, row, documents);
      case "owner":
        return { kind: "owner" };
      case "own":
        return { kind: "own", actorUserId: textOf(row.actorUserId) };
      default: {
        const unhandled: never = named;
        return unhandled;
      }
    }
  }
  // A plugin's kind (`<plugin>.<name>`): plugins declare no permission for
  // their kinds, so the site settings read decides, and the entry's own read
  // too where the kind is declared so. A kind no running plugin declares (its
  // plugin removed or disabled) doesn't say, so its row is held to the entry
  // where it names one.
  if (kind.includes(".") && !CORE_DOTTED_AUDIT_KINDS.has(kind)) {
    const declared = publishedPluginAuditKinds().get(kind);
    const held =
      declared === undefined
        ? auditDocumentOf(activityMetadataOf(row.metadata)) !== undefined
        : declared.heldToEntry === true;
    return held
      ? pluginEntryNeed(row, documents)
      : { kind: "area", area: "settings" };
  }
  // Every other kind, a failed request's CSRF check included, and any kind
  // this list does not know yet: an owner's alone.
  return { kind: "owner" };
}

/**
 * What a plugin's row held to its entry (`heldToEntry`, or a kind nothing
 * declares now) needs of its reader: the settings read, and the read rule of the entry it names. A row
 * naming none, or one that can no longer be judged, is an owner's.
 */
function pluginEntryNeed(
  row: Record<string, unknown>,
  documents: DocumentVisibilityScope
): RowNeed {
  const ref = auditDocumentOf(activityMetadataOf(row.metadata));
  const judged =
    ref !== undefined && documentNeed(ref, documents).kind === "document";
  return {
    kind: "areaDocument",
    area: "settings",
    ref: judged ? ref : null,
  };
}

/**
 * What an install-level activity row needs of its reader: a settings area's
 * change, or a content read that names no document. Anything else names a
 * namespace nothing here knows, such as a collection since removed.
 */
function installLevelNeed(
  row: Record<string, unknown>,
  documents: DocumentVisibilityScope
): RowNeed {
  const slug = textOf(row.collection);
  if (slug === undefined) return { kind: "unjudgeable" };
  if ((SETTINGS_ACTIVITY_NAMESPACES as readonly string[]).includes(slug)) {
    // Only a row that says it is a settings change is read as one. A row from
    // before rows stated their kind may be a document of a collection of that
    // name, since removed, so nothing judges it.
    return statedKindOf(row) === "settings"
      ? areaNeed(slug, row, documents)
      : { kind: "unjudgeable" };
  }
  const registered = documents.kinds.get(slug);
  if (registered === undefined) return { kind: "unjudgeable" };
  // A row naming no document is judged by its slug's rule only while the
  // slug is still the kind the row was written for (`statesAnotherKind`, the
  // rule the dashboard's feed reads rows by too); otherwise nothing judges
  // it. So is one in a language the site no longer has.
  const locale = textOf(row.locale) ?? null;
  return !statesAnotherKind(row, documents.kinds) &&
    languageKnown(locale, documents)
    ? { kind: "entity", slug, locale, expected: registered }
    : { kind: "unjudgeable" };
}

/**
 * What a settings area's row needs of its reader: the area's read, and the
 * read rule of the document it names where it names one (a release's
 * member, by its declared `member` fact). A document that can no longer
 * be judged (its collection removed, its language gone) leaves the row an
 * owner's. An agent's tool call is shown to every reader of the area, with as
 * much of its document as they may read.
 */
function areaNeed(
  area: string,
  row: Record<string, unknown>,
  documents: DocumentVisibilityScope
): RowNeed {
  const called = calledMemberOf(row);
  if (called !== undefined) {
    const ref = areaDocumentOf(row);
    return {
      kind: "areaCall",
      area,
      ...called,
      locale: null,
      ref:
        ref !== undefined && documentNeed(ref, documents).kind === "document"
          ? ref
          : null,
    };
  }
  const named = settingsRowDocumentNeed(row, documents);
  switch (named.kind) {
    case "none":
      return { kind: "area", area };
    case "document":
      return { kind: "areaDocument", area, ref: named.ref };
    default:
      return { kind: "areaDocument", area, ref: null };
  }
}

/**
 * What a settings area's row needs of its reader beyond the area's own read:
 * nothing (`none`), the read rule of the document it names (`document`, a
 * release's member), or, for a document that can no longer be judged (its
 * collection removed, its language gone), an owner (`unjudgeable`).
 *
 * The one decision for it: the Activity log (`areaNeed`) and the dashboard's
 * feed (`ActivityLogService.authorizedRows`) both judge a settings row by
 * this, so a row neither shows to a reader of the area who may not read the
 * document it names.
 *
 * @experimental
 */
export type SettingsRowDocumentNeed =
  | { readonly kind: "none" }
  | { readonly kind: "document"; readonly ref: DocumentRef }
  | { readonly kind: "unjudgeable" };

/**
 * A settings row as a reader is shown it, from the read verdict on the
 * document it names (`readable`, which a row naming none always is): whole
 * where the reader may read the document; to an owner where they may not, or
 * where the document cannot be judged, without the document's id, as an
 * owner is shown any record about a collection closed to them; to anyone
 * else, not at all.
 *
 * The one decision for it, the Activity log's and the dashboard feed's.
 *
 * @experimental
 */
export function settingsRowAsShown<T extends Record<string, unknown>>(
  row: T,
  verdict: { readable: boolean; owner: boolean }
): T | undefined {
  if (verdict.readable) return row;
  return verdict.owner ? withoutMemberEntry(row) : undefined;
}

/** `row` with nothing of the document its `member` fact names. */
function withoutMember<T extends Record<string, unknown>>(row: T): T {
  const metadata = activityMetadataOf(row.metadata);
  if (!metadata) return row;
  const { member: _member, ...kept } = metadata;
  return { ...row, metadata: storedAs(row.metadata, kept) };
}

/**
 * What the row of an agent's tool call names as its document, by its `tool` and
 * `member` facts: a collection or a Single, with the entry or without.
 * `undefined` for any other row, and for a call that names none.
 */
function calledMemberOf(
  row: Record<string, unknown>
): { slug: string; expected: "collection" | "single" } | undefined {
  const metadata = activityMetadataOf(row.metadata);
  const named = metadata?.member;
  if (
    textOf(metadata?.tool) === undefined ||
    named === null ||
    typeof named !== "object"
  ) {
    return undefined;
  }
  const { scopeKind, scopeSlug } = named as Record<string, unknown>;
  const slug = textOf(scopeSlug);
  if (scopeKind !== "collection" && scopeKind !== "single") return undefined;
  return slug === undefined ? undefined : { slug, expected: scopeKind };
}

/** `row` with its `member` fact's document id taken out; the rest kept. */
function withoutMemberEntry<T extends Record<string, unknown>>(row: T): T {
  const metadata = activityMetadataOf(row.metadata);
  const member = metadata?.member;
  if (!metadata || member === null || typeof member !== "object") {
    return row;
  }
  const { entryId: _entryId, ...kept } = member as Record<string, unknown>;
  return {
    ...row,
    metadata: storedAs(row.metadata, { ...metadata, member: kept }),
  };
}

/** {@link SettingsRowDocumentNeed} for `row`, judged against `documents`. */
export function settingsRowDocumentNeed(
  row: Record<string, unknown>,
  documents: DocumentVisibilityScope
): SettingsRowDocumentNeed {
  const ref = areaDocumentOf(row);
  if (ref === undefined) {
    // An agent's call names a collection or a Single alone where it named no
    // entry that is there. The dashboard's feed leaves such rows out; were one
    // to reach it, only an owner is shown it.
    return { kind: calledMemberOf(row) === undefined ? "none" : "unjudgeable" };
  }
  return documentNeed(ref, documents).kind === "document"
    ? { kind: "document", ref }
    : { kind: "unjudgeable" };
}

/**
 * The document a settings row's `member` fact names (a release's member, as
 * its history event names it): a collection's entry or a Single, by id, in
 * the language it records. `undefined` where the row names none.
 */
function areaDocumentOf(row: Record<string, unknown>): DocumentRef | undefined {
  const named = activityMetadataOf(row.metadata)?.member;
  if (named === null || typeof named !== "object") return undefined;
  const { scopeKind, scopeSlug, entryId, locale } = named as Record<
    string,
    unknown
  >;
  if (scopeKind !== "collection" && scopeKind !== "single") return undefined;
  const slug = textOf(scopeSlug);
  const id = textOf(entryId);
  if (slug === undefined || id === undefined) return undefined;
  return { kind: scopeKind, slug, entryId: id, locale: textOf(locale) ?? null };
}

/** What an activity row needs of its reader, by what it is about. */
function activityNeed(
  row: Record<string, unknown>,
  documents: DocumentVisibilityScope
): RowNeed {
  const subject = subjectOf(row, documents.kinds);
  if (subject.kind === "document") {
    // A row whose stated kind the registry no longer gives its slug (a
    // Single's row under a slug a collection has since taken) names a
    // document no read check can be asked about.
    return documentNeed(subject.ref, documents);
  }
  if (subject.kind === "undecidable") return { kind: "unjudgeable" };
  return installLevelNeed(row, documents);
}

/**
 * A row naming one document, judged by that document's read rule only while
 * the registry still gives its slug the kind the row names and the site
 * still has the language it records; otherwise nothing judges it.
 */
function documentNeed(
  ref: DocumentRef,
  documents: DocumentVisibilityScope
): RowNeed {
  return documents.kinds.get(ref.slug) === ref.kind &&
    languageKnown(ref.locale ?? null, documents)
    ? { kind: "document", ref }
    : { kind: "unjudgeable" };
}

/** A reader resolved, with what it holds. */
type ResolvedViewer = Extract<ActivityViewer, { kind: "resolved" }>;

/**
 * The person a reader is, as a row's actor column names them: the one the
 * content rules judge, whom `resolveActivityViewer` has matched to the
 * request's own.
 */
function viewerUserId(viewer: ResolvedViewer): string {
  return String(viewer.caller.user.id);
}

/** Whether a need that reads no content is met by `viewer`. */
function meetsWithoutContent(need: RowNeed, viewer: ResolvedViewer): boolean {
  if (viewer.owner) return true;
  switch (need.kind) {
    case "lists":
      return need.lists.every(list => viewer.lists.has(list));
    case "own":
      return (
        need.actorUserId !== undefined &&
        need.actorUserId === viewerUserId(viewer)
      );
    case "area":
      return viewer.areas.has(need.area);
    default:
      return false;
  }
}

/** A row with what it needs of its reader. */
interface Judged<T> {
  entry: T;
  need: RowNeed;
}

/** A row that names a document, with the document. */
interface DocumentRow<T> {
  entry: T;
  ref: DocumentRef;
}

/** What each row needs of its reader, in the rows' order. */
function needsOf<T extends ActivityLogRow>(
  rows: readonly T[],
  documents: DocumentVisibilityScope
): Judged<T>[] {
  return rows.map(entry => ({
    entry,
    need:
      entry.source === "activity"
        ? activityNeed(entry.row, documents)
        : auditNeed(entry.row, documents),
  }));
}

/** The content verdicts a batch's rows are shown by. */
interface ContentVerdicts<T> {
  /** The collections and Singles whose read rule admits the reader. */
  entities: ReadonlySet<string>;
  /**
   * The collections and Singles whose read rule could not run: their rows are
   * left out whole, with no other way to be shown.
   */
  failed: ReadonlySet<string>;
  /**
   * The document groups (a collection or Single, in a language; keyed by
   * {@link verdictKey}) whose read could not be checked, with why: their rows
   * naming a document are left out, with no other way to be shown.
   */
  documentsFailed: ReadonlyMap<string, string>;
  /** Rows whose document the reader may read. */
  shown: ReadonlySet<T>;
  /** Security rows about a deleted entry, which an owner is shown without it. */
  goneToOwner: ReadonlySet<T>;
  /** Activity rows about a deleted document, redacted, by their stored row. */
  redacted: ReadonlyMap<Record<string, unknown>, Record<string, unknown>>;
  /** Collections refused to this reader only because they are closed to super-admin. */
  closedToOwner: ReadonlySet<string>;
  /**
   * By slug, with why: checks that did not answer, so their rows may be
   * fewer than the reader may see (a read check that failed without a rule,
   * or a deleted entry's existence probe).
   */
  unanswered: ReadonlyMap<string, string>;
}

/**
 * Each slug's verdict: read, in a language where the row records one, or a
 * rule that could not run; refused otherwise.
 */
interface EntityVerdicts {
  /** Keyed by {@link verdictKey}. */
  readable: Set<string>;
  /** The slugs readable in at least one language asked. */
  readableSlugs: Set<string>;
  /** By slug: a rule that could not run in any language leaves out the slug. */
  failed: Set<string>;
  /**
   * By slug, with the failure's code: a check that failed without a rule.
   * Read as a refusal, so it never shows more, but the answer is incomplete.
   */
  unanswered: Map<string, string>;
}

/**
 * A verdict's key: the slug alone for a read in no particular language, else
 * the slug and the language. A slug holds no space, so the two never meet.
 */
function verdictKey(slug: string, locale: string | null): string {
  return locale === null ? slug : `${slug} ${locale}`;
}

/**
 * Each slug's read verdict, from the shared per-slug decision
 * (`entityReadVerdicts`, which `readableEntities` is derived from), asked
 * once per language the rows record and once for the rest. A rule that
 * cannot run answers for its own slug alone, so the rest of the log is still
 * shown. The languages are asked one after another, and each ask is bounded
 * as `readableEntities` is, so at most `AUTHORIZATION_CONCURRENCY` (8)
 * decisions are in flight.
 */
async function entityVerdicts(
  asked: readonly { slug: string; locale: string | null }[],
  caller: ReadCaller,
  kinds: EntityKindsRead
): Promise<EntityVerdicts> {
  const access = readAccessCaller(caller);
  const byLocale = new Map<string | null, string[]>();
  for (const { slug, locale } of asked) {
    const slugs = byLocale.get(locale);
    if (slugs) slugs.push(slug);
    else byLocale.set(locale, [slug]);
  }
  const verdicts: EntityVerdicts = {
    readable: new Set(),
    readableSlugs: new Set(),
    failed: new Set(),
    unanswered: new Map(),
  };
  for (const [locale, slugs] of byLocale) {
    const ask = () => entityReadVerdicts(slugs, access, kinds);
    // A row's language is judged as a read of that language is.
    const answered =
      locale === null
        ? await ask()
        : await withRuleLanguage(registeredReadLanguagesFor(locale), ask);
    for (const [slug, verdict] of answered) {
      recordVerdict(verdicts, slug, locale, verdict);
    }
  }
  return verdicts;
}

/**
 * The Activity log's verdicts: `entityVerdicts`, with a lookup of the
 * reader's roles or grants that cannot be read failing the check it was for
 * (`withLookupsThatFail`) rather than refusing it. The entity reader takes
 * such a lookup for holding nothing, a refusal, as every reader that refuses
 * rather than fails does; here the check is recorded as unanswered, so its
 * rows are kept by the narrowing, withheld by the rules, and the answer says
 * it is incomplete. The dashboard's card keeps the entity reader's answer.
 *
 * An owner's answer rests on the roles that make them one, so only their
 * roles must answer: roles that cannot be read leave the check unanswered,
 * while grants that cannot be read are left out, as the entity reader leaves
 * them, since they must not withhold from an owner what the roles already
 * answer.
 */
function logEntityVerdicts(
  asked: readonly { slug: string; locale: string | null }[],
  viewer: ResolvedViewer
): Promise<EntityVerdicts> {
  return withLookupsThatFail(
    // Each slug read as the registry names it, and one a collection and a
    // Single both hold as both: verdicts are kept by slug, so a departed
    // entity of either kind keeps the slug's rows out (`kindsReadOf`).
    () => entityVerdicts(asked, viewer.caller, kindsReadOf(viewer.documents)),
    viewer.owner ? "roles" : "every"
  );
}

/** One slug's verdict in one language, added to `verdicts`. */
function recordVerdict(
  verdicts: EntityVerdicts,
  slug: string,
  locale: string | null,
  verdict: EntityReadVerdict
): void {
  if (verdict.kind === "readable") {
    verdicts.readable.add(verdictKey(slug, locale));
    verdicts.readableSlugs.add(slug);
  }
  if (verdict.kind === "rule-could-not-run") verdicts.failed.add(slug);
  if (verdict.kind === "unanswered") {
    verdicts.unanswered.set(slug, failureCode(verdict.error));
  }
}

/** Why a check could not be answered, as a code only: never its message. */
function failureCode(error: unknown): string {
  if (ruleCouldNotRunIn(error)) return "RULE_COULD_NOT_RUN";
  return (
    safeCode(error) ?? (error instanceof Error ? error.name : "UNKNOWN_ERROR")
  );
}

/**
 * The document rows whose document the reader may read, in one settled ask
 * (`settleVisibleDocuments`), so at most `AUTHORIZATION_CONCURRENCY` (8)
 * reads are in flight, as one `visibleDocuments` call allows. A group (a
 * collection or Single, in a language) whose read could not be checked, a
 * rule that could not run or a failed query, is added to `documentsFailed`
 * with its code, and its rows are left out; the rest still answer. Where the
 * ask fails whole, every row's group is.
 */
async function readableDocuments<T extends ActivityLogRow>(
  documentRows: readonly DocumentRow<T>[],
  viewer: ResolvedViewer,
  failed: ReadonlySet<string>,
  documentsFailed: Map<string, string>
): Promise<Set<T>> {
  const asked = documentRows.filter(row => !failed.has(row.ref.slug));
  try {
    const settled = await settleVisibleDocuments(
      asked,
      row => row.ref,
      viewer.caller,
      viewer.documents
    );
    for (const group of settled.failed) {
      documentsFailed.set(
        verdictKey(group.slug, group.locale),
        failureCode(group.error)
      );
    }
    return new Set(settled.visible.map(row => row.entry));
  } catch (error) {
    for (const row of asked) {
      documentsFailed.set(groupKeyOf(row.ref), failureCode(error));
    }
    return new Set<T>();
  }
}

/** The document group a document row is read in. */
function groupKeyOf(ref: DocumentRef): string {
  return verdictKey(ref.slug, ref.locale ?? null);
}

/**
 * Every content read rule a batch needs, asked once per collection or Single
 * and once per document group, as the card's checks ask them.
 */
async function contentVerdicts<T extends ActivityLogRow>(
  judged: readonly Judged<T>[],
  viewer: ResolvedViewer
): Promise<ContentVerdicts<T>> {
  const documentRows: DocumentRow<T>[] = [];
  // Rows a reader of their area is shown only with their document's read:
  // asked with the document rows, but never kept redacted when refused.
  const areaDocumentRows: DocumentRow<T>[] = [];
  const asked: { slug: string; locale: string | null }[] = [];
  for (const { entry, need } of judged) {
    if (need.kind === "entity") {
      asked.push({ slug: need.slug, locale: need.locale });
    }
    // Both asked for a reader of the area alone: anyone else has no such row.
    if (
      need.kind === "areaCall" &&
      (viewer.owner || viewer.areas.has(need.area))
    ) {
      asked.push({ slug: need.slug, locale: need.locale });
      if (need.ref !== null) areaDocumentRows.push({ entry, ref: need.ref });
    }
    // Asked for an owner too: an owner is shown a refused document's row
    // without its id, so the verdict is needed whoever reads.
    if (
      need.kind === "areaDocument" &&
      need.ref !== null &&
      (viewer.owner || viewer.areas.has(need.area))
    ) {
      areaDocumentRows.push({ entry, ref: need.ref });
    }
    if (need.kind === "document") {
      // In the row's language: a deleted document's history is kept for a
      // reader of its collection in the language it was written in.
      asked.push({ slug: need.ref.slug, locale: need.ref.locale ?? null });
      documentRows.push({ entry, ref: need.ref });
    }
  }
  const slugs = asked.map(({ slug }) => slug);
  // A collection's read rule decides a row that names no document, and
  // whether a deleted document's row may be kept: the card keeps one only for
  // a reader of its collection.
  const {
    readable: entities,
    readableSlugs,
    failed,
    unanswered,
  } = await logEntityVerdicts(asked, viewer);
  const noted = new Map(unanswered);
  const probeFailed = (slug: string, error: unknown) => {
    if (!noted.has(slug)) noted.set(slug, failureCode(error));
  };
  const documentsFailed = new Map<string, string>();
  const readable = await readableDocuments(
    [...documentRows, ...areaDocumentRows],
    viewer,
    failed,
    documentsFailed
  );
  const refused = documentRows.filter(
    row =>
      !readable.has(row.entry) &&
      entities.has(groupKeyOf(row.ref)) &&
      !failed.has(row.ref.slug) &&
      !documentsFailed.has(groupKeyOf(row.ref))
  );
  // A refused activity row whose document is gone is kept, redacted, by the
  // rule the dashboard's Team activity card keeps it by; a refused security
  // row whose document is gone is one nothing can judge, so an owner's,
  // without the document.
  const redacted = await keptHistoryOfRemovedDocuments(
    refused.flatMap(row =>
      row.entry.source === "activity" ? [row.entry.row] : []
    ),
    viewer.caller,
    viewer.documents,
    { verdicts: { readable: entities, failed }, onProbeFailure: probeFailed }
  );
  const goneToOwner = viewer.owner
    ? await goneDocuments(
        refused.filter(row => row.entry.source === "audit"),
        probeFailed
      )
    : new Set<T>();
  // Closure is a collection's: a Single's rows never take a closure mark,
  // even one a removed collection of the same name left behind. A check that
  // could not be answered refused nothing, so its closure is not asked.
  const refusedCollections = slugs.filter(
    slug =>
      !readableSlugs.has(slug) &&
      !failed.has(slug) &&
      !unanswered.has(slug) &&
      viewer.documents.kinds.get(slug) === "collection"
  );
  return {
    entities,
    failed,
    documentsFailed,
    shown: readable,
    goneToOwner,
    redacted,
    closedToOwner: await closedToOwner(refusedCollections, viewer),
    unanswered: noted,
  };
}

/**
 * Of activity rows whose document `caller` may not read, the ones kept,
 * redacted, because the document is gone: the history of a deleted entry,
 * which says an event happened, by whom and when, without the document.
 *
 * Kept only for a reader of the entry's collection IN THE LANGUAGE THE ROW
 * RECORDS, as its read rule answers in that language, and only while the
 * site still has that language: a row the log would judge by nothing
 * (`activityNeed`) keeps nothing. Otherwise a deletion made in a language a
 * reader may not read would still tell them it happened.
 *
 * The one rule for it: the log's rows and the dashboard's Team activity
 * card both keep a deleted entry's history through this. `verdicts`, where
 * given, are the reader's read verdicts the caller already asked for these
 * rows (keyed by {@link verdictKey}), so they are not asked twice.
 */
export async function keptHistoryOfRemovedDocuments(
  refused: readonly Record<string, unknown>[],
  caller: ReadCaller,
  documents: DocumentVisibilityScope,
  options: {
    verdicts?: Pick<EntityVerdicts, "readable" | "failed">;
    /** Told the collection of each existence probe that could not answer. */
    onProbeFailure?: (slug: string, error: unknown) => void;
  } = {}
): Promise<Map<Record<string, unknown>, Record<string, unknown>>> {
  const judged = refused.flatMap(row => {
    const need = activityNeed(row, documents);
    return need.kind === "document" ? [{ row, ref: need.ref }] : [];
  });
  if (judged.length === 0) return new Map();
  const verdicts =
    options.verdicts ??
    (await entityVerdicts(
      judged.map(({ ref }) => ({ slug: ref.slug, locale: ref.locale ?? null })),
      caller,
      // Kept by slug, as the list's own verdicts are (`kindsReadOf`).
      kindsReadOf(documents)
    ));
  const kept = judged.filter(
    ({ ref }) =>
      verdicts.readable.has(groupKeyOf(ref)) && !verdicts.failed.has(ref.slug)
  );
  return historyOfRemovedDocuments(
    kept.map(({ row }) => row),
    documents,
    options.onProbeFailure
  );
}

/**
 * Of the collections a reader's read rules refused, those refused only
 * because they are closed to super-admin and the reader holds super-admin
 * authority. Only an owner can be refused that way, so no one else is asked.
 */
async function closedToOwner(
  refused: readonly string[],
  viewer: ResolvedViewer
): Promise<ReadonlySet<string>> {
  const closed = new Set<string>();
  if (!viewer.owner) return closed;
  const caller = {
    userId: String(viewer.caller.user.id),
    ...(viewer.caller.authenticatedScope
      ? { scope: viewer.caller.authenticatedScope }
      : {}),
  };
  for (const slug of new Set(refused)) {
    if (await superAdminRefusedOn(slug, caller)) closed.add(slug);
  }
  return closed;
}

/** `metadata` in the form the row held it: a JSON string or an object. */
function storedAs(
  original: unknown,
  metadata: Record<string, unknown>
): unknown {
  return typeof original === "string" ? JSON.stringify(metadata) : metadata;
}

/**
 * Metadata keys of a security row that name one document or say what it is:
 * its id, its title, a file's name, and a link to it.
 */
const DOCUMENT_KEYS = [
  "entryId",
  "id",
  "title",
  "filename",
  "linkId",
  "url",
] as const;

/**
 * A security row with nothing left of the document it names: what
 * {@link withoutDocument} is for an activity row. The collection, the kind,
 * who acted and when stay.
 */
function auditWithoutDocument(
  row: Record<string, unknown>
): Record<string, unknown> {
  const metadata = activityMetadataOf(row.metadata);
  if (metadata === null) return { ...row, metadata: null };
  const kept: Record<string, unknown> = { ...metadata };
  for (const key of DOCUMENT_KEYS) delete kept[key];
  return { ...row, metadata: storedAs(row.metadata, kept) };
}

/**
 * A row whose document can no longer be judged, as an owner is shown it: the
 * event without the document, as the dashboard's card shows a deleted entry.
 * A removed collection's entries are deleted entries.
 */
function withoutDocumentFor<T extends ActivityLogRow>(entry: T): T {
  return {
    ...entry,
    row:
      entry.source === "activity"
        ? withoutDocument(entry.row)
        : auditWithoutDocument(entry.row),
  };
}

/**
 * A row about a collection closed to super-admin, as an owner is shown it.
 *
 * The one place that decides what an owner sees of such a collection. A
 * closed collection keeps its entries from owners everywhere else, so the log
 * does not show them either: the row keeps the collection, who acted, the
 * action, when and the names of the fields it changed, and loses the title,
 * the document's id and any link, marked `closedToOwners` so a reader of it
 * can say why. An activity row is redacted by the same redaction as a deleted
 * document's. Anyone whose roles let them read the entry is shown it whole.
 */
function asClosedToOwners<T extends ActivityLogRow>(entry: T): T {
  const { row } = entry;
  if (entry.source === "activity") {
    const changedFields = changedFieldsOf(row.metadata);
    return {
      ...entry,
      row: {
        ...withoutDocument(row),
        metadata:
          changedFields === undefined
            ? null
            : storedAs(row.metadata, { changedFields }),
        closedToOwners: true,
      },
    };
  }
  return {
    ...entry,
    row: { ...auditWithoutDocument(row), closedToOwners: true },
  };
}

/**
 * A content row the reader's read rules refused, as it may still be shown:
 * a deleted entry's security row to an owner without the entry, a deleted
 * entry's activity row redacted as the card shows it, or a row about a
 * collection closed to super-admin as an owner is shown it. Otherwise nothing.
 */
function refusedContent<T extends ActivityLogRow>(
  entry: T,
  slug: string,
  content: ContentVerdicts<T>
): T[] {
  if (content.goneToOwner.has(entry)) {
    // Marked as gone, as a deleted entry's activity row is
    // (`keptHistoryOfRemovedDocuments`), so its target says so.
    const gone = withoutDocumentFor(entry);
    return [{ ...gone, row: { ...gone.row, documentGone: true } }];
  }
  const kept = content.redacted.get(entry.row);
  if (kept) return [{ ...entry, row: kept }];
  return content.closedToOwner.has(slug) ? [asClosedToOwners(entry)] : [];
}

/**
 * Whether the access rules now hold `need.slug` as another kind than the row
 * was judged as: a Single's slug a collection with rules of its own has
 * taken since the registry was read, or the reverse. The rule the decision
 * read is then not the one the row was judged for, so nothing judges it. A
 * slug with no rules of its own is decided by its permission, which a
 * collection and a Single of one name share, so it is the same either way.
 */
function rulesJudgeAnotherKind(
  need: Pick<Extract<RowNeed, { kind: "entity" }>, "slug" | "expected">
): boolean {
  const target = getRBACService()?.getRegisteredTarget(need.slug);
  return target !== undefined && target.kind !== need.expected;
}

/**
 * A row judged by a collection's or Single's read rule, with no document
 * named, as `viewer` is shown it: whole, without its link for anyone but an
 * owner where the row says so, or as a refused row may still be shown.
 */
function shownForEntity<T extends ActivityLogRow>(
  entry: T,
  need: Extract<RowNeed, { kind: "entity" }>,
  viewer: ResolvedViewer,
  content: ContentVerdicts<T>
): T[] {
  if (rulesJudgeAnotherKind(need)) {
    return viewer.owner ? [withoutDocumentFor(entry)] : [];
  }
  if (!content.entities.has(verdictKey(need.slug, need.locale))) {
    return refusedContent(entry, need.slug, content);
  }
  return need.linkForOwnersOnly && !viewer.owner
    ? [withoutDocumentFor(entry)]
    : [entry];
}

/**
 * A settings area's row naming a document, or a plugin's held to its entry, as
 * `viewer` is shown it (`settingsRowAsShown`): whole to a reader of the area, owner or not, who
 * may read the document; to an owner who may not, without the document's id;
 * to no one else.
 */
function shownForAreaDocument<T extends ActivityLogRow>(
  entry: T,
  need: Extract<RowNeed, { kind: "areaDocument" }>,
  viewer: ResolvedViewer,
  content: ContentVerdicts<T>
): T[] {
  if (!viewer.owner && !viewer.areas.has(need.area)) return [];
  const readable =
    need.ref !== null &&
    !documentCheckFailed(need.ref, content) &&
    content.shown.has(entry);
  // A plugin's row names its entry as any security row does.
  if (entry.source === "audit") {
    if (readable) return [entry];
    return viewer.owner ? [withoutDocumentFor(entry)] : [];
  }
  const row = settingsRowAsShown(entry.row, {
    readable,
    owner: viewer.owner,
  });
  return row === undefined ? [] : [{ ...entry, row }];
}

/**
 * An agent's tool call as `viewer` is shown it: to every reader of the area,
 * naming the entry it was about where they may read that, else its collection or
 * Single where they may read that, else neither. An owner is shown the
 * collection or Single whatever its rule, as they are of any record about one.
 * A check that could not be answered shows less, never more.
 */
function shownForCall<T extends ActivityLogRow>(
  entry: T,
  need: Extract<RowNeed, { kind: "areaCall" }>,
  viewer: ResolvedViewer,
  content: ContentVerdicts<T>
): T[] {
  if (!viewer.owner && !viewer.areas.has(need.area)) return [];
  if (
    need.ref !== null &&
    !documentCheckFailed(need.ref, content) &&
    content.shown.has(entry)
  ) {
    return [entry];
  }
  const namesIt =
    viewer.owner ||
    (viewer.documents.kinds.get(need.slug) === need.expected &&
      !rulesJudgeAnotherKind(need) &&
      !content.failed.has(need.slug) &&
      content.entities.has(verdictKey(need.slug, need.locale)));
  return [
    {
      ...entry,
      row: namesIt ? withoutMemberEntry(entry.row) : withoutMember(entry.row),
    },
  ];
}

/** `entry` as `viewer` is shown it, or nothing. */
function shownAs<T extends ActivityLogRow>(
  { entry, need }: Judged<T>,
  viewer: ResolvedViewer,
  content: ContentVerdicts<T>
): T[] {
  switch (need.kind) {
    case "unjudgeable":
      return viewer.owner ? [withoutDocumentFor(entry)] : [];
    case "entity":
      if (content.failed.has(need.slug)) return [];
      return shownForEntity(entry, need, viewer, content);
    case "document":
      if (documentCheckFailed(need.ref, content)) return [];
      return content.shown.has(entry)
        ? [entry]
        : refusedContent(entry, need.ref.slug, content);
    case "areaDocument":
      return shownForAreaDocument(entry, need, viewer, content);
    case "areaCall":
      return shownForCall(entry, need, viewer, content);
    default:
      return meetsWithoutContent(need, viewer) ? [entry] : [];
  }
}

/**
 * `rows`, in their order, keeping those `viewer` may see; an activity row
 * about a document that has since been deleted is kept as the dashboard's
 * card keeps it, with the title, the id and the metadata taken out, and an
 * owner's row about a collection closed to super-admin is kept as
 * {@link asClosedToOwners} says.
 *
 * A row's IP address and browser are left in for an owner only, and taken
 * out of every row anyone else is given.
 *
 * `incomplete` is true when rows were left out, or a tool call's row was shown
 * without the document it names, because a check could not be answered: a
 * collection's or Single's read rule that could not run (its
 * query waited out the database's connection bound), a document read that
 * failed, a reader whose access could not be worked out, or an owner check
 * that could not be answered. A door can then say the answer is partial. One
 * warning a call for each of the two names the collections and Singles it is
 * about and a code saying why.
 *
 * Every door onto the log takes its rows through this: the list, a row read
 * by id (refused when this leaves it out), the counts, the filter choices
 * and the export.
 *
 * @experimental
 */
export async function visibleActivityRows<T extends ActivityLogRow>(
  rows: readonly T[],
  viewer: ActivityViewer
): Promise<VisibleActivityRows<T>> {
  if (viewer.kind === "none") {
    return {
      rows: [],
      incomplete: viewer.reason === "unresolved" && rows.length > 0,
    };
  }
  if (rows.length === 0) return { rows: [], incomplete: false };
  const judged = needsOf(rows, viewer.documents);
  const content = await contentVerdicts(judged, viewer);
  // A tool call's row is shown whatever its document's check says, naming less.
  const callsShown = judged.filter(({ need }) => need.kind === "areaCall");
  const withheld = withheldRows(
    judged.filter(({ need }) => need.kind !== "areaCall"),
    content
  );
  const unnamed = withheldRows(
    callsShown.filter(
      ({ entry, need }) =>
        need.kind === "areaCall" &&
        (viewer.owner || viewer.areas.has(need.area)) &&
        !content.shown.has(entry)
    ),
    content
  );
  // Each said once per request, naming whose check and why (a code), never a
  // row's content.
  if (withheld.length > 0) {
    getNextlyLogger().warn({
      msg: "The Activity log left out rows whose read could not be checked.",
      withheld,
    });
  }
  if (unnamed.length > 0) {
    getNextlyLogger().warn({
      msg: "The Activity log showed agents' tool calls without the document they name, whose read could not be checked.",
      unnamed,
    });
  }
  // The owner-only fields are taken out here, so nothing this returns carries
  // them for anyone else, whichever door reads it.
  return {
    rows: judged
      .flatMap(row => shownAs(row, viewer, content))
      .map(entry =>
        viewer.owner
          ? entry
          : { ...entry, row: withoutOwnerOnlyFields(entry.row) }
      ),
    incomplete:
      withheld.length > 0 || unnamed.length > 0 || viewer.ownerUnknown,
  };
}

/** Whether a row naming `ref`'s document could not be checked. */
function documentCheckFailed<T>(
  ref: DocumentRef,
  content: ContentVerdicts<T>
): boolean {
  return (
    content.failed.has(ref.slug) || content.documentsFailed.has(groupKeyOf(ref))
  );
}

/** A collection or Single some of whose rows say less than they might, or nothing, and why. */
interface WithheldRows {
  slug: string;
  code: string;
}

/**
 * The collections and Singles a check of whose could not be answered for some
 * of these rows, each with the code saying why, once each.
 */
function withheldRows<T extends ActivityLogRow>(
  judged: readonly Judged<T>[],
  content: ContentVerdicts<T>
): WithheldRows[] {
  const withheld = new Map<string, WithheldRows>();
  for (const { need } of judged) {
    for (const entry of withheldBy(need, content)) {
      withheld.set(`${entry.slug} ${entry.code}`, entry);
    }
  }
  return [...withheld.values()].sort((a, b) =>
    `${a.slug} ${a.code}`.localeCompare(`${b.slug} ${b.code}`)
  );
}

/**
 * Each check of one row that could not be answered, with its code: its
 * collection's or Single's read, and for a document row its document's.
 */
function withheldBy<T extends ActivityLogRow>(
  need: RowNeed,
  content: ContentVerdicts<T>
): WithheldRows[] {
  const slug =
    need.kind === "entity" || need.kind === "areaCall"
      ? need.slug
      : need.kind === "document" || need.kind === "areaDocument"
        ? need.ref?.slug
        : undefined;
  if (slug === undefined) return [];
  const codes = [
    content.unanswered.get(slug),
    content.failed.has(slug) ? "RULE_COULD_NOT_RUN" : undefined,
    (need.kind === "document" ||
      need.kind === "areaDocument" ||
      need.kind === "areaCall") &&
    need.ref !== null
      ? content.documentsFailed.get(groupKeyOf(need.ref))
      : undefined,
  ];
  return codes.flatMap(code => (code === undefined ? [] : [{ slug, code }]));
}

/**
 * Of security rows a content read rule refused, those whose document no
 * longer exists. A deleted document's rule cannot be asked, so such a row is
 * one nothing can judge, and an owner's. Asked only about rows already
 * refused, by the same privileged existence probe the card's redaction uses;
 * a probe that fails answers nothing, so nothing is kept on its strength.
 */
async function goneDocuments<T>(
  refused: readonly DocumentRow<T>[],
  onProbeFailure: (slug: string, error: unknown) => void
): Promise<Set<T>> {
  const units = new Map<string, DocumentRow<T>[]>();
  for (const row of refused) {
    // A Single's document is replaced rather than removed, so it is never gone.
    if (row.ref.kind !== "collection") continue;
    const key = `${row.ref.slug} ${row.ref.locale ?? ""}`;
    const unit = units.get(key);
    if (unit) unit.push(row);
    else units.set(key, [row]);
  }
  const gone = new Set<T>();
  for (const unit of units.values()) {
    const { slug, locale } = unit[0].ref;
    const existing = await existingDocumentIds(
      slug,
      unit.map(row => row.ref.entryId),
      locale
    ).catch((error: unknown) => {
      onProbeFailure(slug, error);
      return undefined;
    });
    // Told nothing: nothing is kept, and the answer says it is incomplete.
    if (existing === undefined) continue;
    for (const row of unit) {
      if (!existing.has(row.ref.entryId)) gone.add(row.entry);
    }
  }
  return gone;
}

/**
 * The fields of a row only an owner is given: a security row's IP address and
 * browser, in the schema's spelling and the column's, so a door reading
 * either shape cannot hand them on.
 */
const OWNER_ONLY_FIELDS = [
  "ipAddress",
  "userAgent",
  "ip_address",
  "user_agent",
] as const;

/**
 * `row` without its IP address and browser. The keys are removed, not
 * emptied, so neither the response nor an export says whether the row ever
 * held one.
 */
function withoutOwnerOnlyFields(
  row: Record<string, unknown>
): Record<string, unknown> {
  const kept: Record<string, unknown> = { ...row };
  for (const field of OWNER_ONLY_FIELDS) delete kept[field];
  return kept;
}

/**
 * What the database may leave out of a reader's log before a row is read:
 * the rows no rule here could ever show them.
 *
 * NOT a gate. Every row read is still judged by {@link visibleActivityRows},
 * which stays the one decision; this only saves reading rows that decision
 * would refuse anyway, so a page fills from rows the reader may see. It is
 * derived from the same reader and the same rules, here beside them, and it
 * must stay a SUPERSET of what they show: a row it leaves out that the rules
 * would show is a row the reader never sees, with nothing to say so.
 *
 * - `everything`: an owner, whom every rule passes; nothing is left out.
 * - `nothing`: a reader who sees no row; nothing is read.
 * - `some`: the security kinds whose rule the reader could meet (a list's
 *   read they hold, a document's rule, a plugin's kind under the settings
 *   read), the kinds of which they could be shown only the rows they made
 *   themselves, the settings areas they read, and the collections and
 *   Singles whose rows they could be shown.
 *
 * A collection or Single is left out only where its verdict is exact: it
 * declares no read rule of its own, so whether the reader may read it is
 * their permission alone, the same for every document, language and
 * request, and the verdict refuses it in every language the site has. One
 * that declares a rule is always kept: a rule can admit a document the
 * collection's own verdict refuses (a filter that only a document's read
 * applies), and only the rows' own judging can tell. One whose check could
 * not be answered is kept too: its rows are then left out by the rules,
 * which say the answer is incomplete, and leaving them out here would hide
 * that.
 *
 * @experimental
 */
export type ActivityRowNarrowing =
  | { readonly kind: "everything" }
  | { readonly kind: "nothing" }
  | {
      readonly kind: "some";
      /** The security kinds the reader's rules could show. */
      readonly securityKinds: readonly string[];
      /**
       * The security kinds of which the reader could be shown only their own
       * rows, those `actorUserId` names, and who they are.
       */
      readonly ownRows: {
        readonly kinds: readonly string[];
        readonly actorUserId: string;
      };
      /** Whether a plugin's kinds (`<plugin>.<name>`) could be shown. */
      readonly pluginKinds: boolean;
      /** The settings areas the reader reads. */
      readonly settingsAreas: readonly string[];
      /** The collections whose rows the reader could be shown. */
      readonly collections: readonly string[];
      /** The Singles whose rows the reader could be shown. */
      readonly singles: readonly string[];
    };

const SHOWS_EVERYTHING: ActivityRowNarrowing = { kind: "everything" };
const SHOWS_NOTHING: ActivityRowNarrowing = { kind: "nothing" };

/**
 * {@link ActivityRowNarrowing} for `viewer`. Asks each registered collection's
 * and Single's read once per language the site has, and once in none, through
 * the same decision the rows are judged by.
 *
 * @experimental
 */
export async function activityRowNarrowing(
  viewer: ActivityViewer
): Promise<ActivityRowNarrowing> {
  if (viewer.kind === "none") return SHOWS_NOTHING;
  if (viewer.owner) return SHOWS_EVERYTHING;
  const { slugs, verdicts } = await registeredVerdicts(viewer);
  const rbac = getRBACService();
  const ruled = (slug: string): boolean => {
    // Without the access service no rule can be read, so none is ruled out.
    if (!rbac) return true;
    const target = rbac.getRegisteredTarget(slug);
    return target !== undefined && declaresRule(target, "read");
  };
  const reachable = slugs.filter(
    slug =>
      ruled(slug) ||
      verdicts.readableSlugs.has(slug) ||
      verdicts.failed.has(slug) ||
      verdicts.unanswered.has(slug)
  );
  const kindOf = (slug: string) => viewer.documents.kinds.get(slug);
  const collections = reachable.filter(slug => kindOf(slug) === "collection");
  const singles = reachable.filter(slug => kindOf(slug) === "single");
  const anyContent = reachable.length > 0;
  const securityKinds = Object.keys(SECURITY_KINDS).filter(kind => {
    const named = securityKindRule(kind);
    if (named === undefined) return false;
    switch (named.rule) {
      case "lists":
        return named.lists.every(list => viewer.lists.has(list));
      case "document":
        return anyContent;
      case "owner":
      case "own":
        // An owner's alone, or with the reader's own rows, which the
        // narrowing keeps apart (`ownRows`).
        return false;
      default: {
        const unhandled: never = named;
        return unhandled;
      }
    }
  });
  return {
    kind: "some",
    securityKinds,
    ownRows: {
      kinds: [...OWN_ROW_AUDIT_KINDS],
      actorUserId: viewerUserId(viewer),
    },
    // A plugin's kind is read under the site settings read (`auditNeed`).
    pluginKinds: viewer.areas.has("settings"),
    settingsAreas: [...viewer.areas],
    collections,
    singles,
  };
}

/**
 * Each registered collection's and Single's read verdict for `viewer`, asked
 * once per language the site has and once in none, through the one decision
 * the rows are judged by.
 */
async function registeredVerdicts(
  viewer: ResolvedViewer
): Promise<{ slugs: string[]; verdicts: EntityVerdicts }> {
  const languages: (string | null)[] = [
    null,
    ...(viewer.documents.locales ?? []),
  ];
  const slugs = [...viewer.documents.kinds.keys()];
  const verdicts = await logEntityVerdicts(
    slugs.flatMap(slug => languages.map(locale => ({ slug, locale }))),
    viewer
  );
  return { slugs, verdicts };
}

/**
 * The content and settings areas a reader may read, as the filter choices
 * offer them: by the access decision itself, never by the narrowing, which
 * keeps what the rules may refuse.
 *
 * A collection or Single is offered only where the decision admits the reader
 * in some language the site has. One whose check could not be answered is
 * not offered, and the answer says it is incomplete, so a reader is never
 * told of an entity on the strength of a check that did not run.
 *
 * @experimental
 */
export interface ReadableActivityContent {
  collections: string[];
  singles: string[];
  settingsAreas: string[];
  incomplete: boolean;
}

/**
 * {@link ReadableActivityContent} for `viewer`.
 *
 * @experimental
 */
export async function readableActivityContent(
  viewer: ActivityViewer
): Promise<ReadableActivityContent> {
  if (viewer.kind === "none") {
    return {
      collections: [],
      singles: [],
      settingsAreas: [],
      incomplete: viewer.reason === "unresolved",
    };
  }
  const { slugs, verdicts } = await registeredVerdicts(viewer);
  const readable = slugs.filter(
    slug =>
      verdicts.readableSlugs.has(slug) &&
      !verdicts.failed.has(slug) &&
      !verdicts.unanswered.has(slug)
  );
  const kindOf = (slug: string) => viewer.documents.kinds.get(slug);
  return {
    collections: readable.filter(slug => kindOf(slug) === "collection"),
    singles: readable.filter(slug => kindOf(slug) === "single"),
    settingsAreas: [...viewer.areas],
    incomplete:
      viewer.ownerUnknown ||
      verdicts.failed.size > 0 ||
      verdicts.unanswered.size > 0,
  };
}
