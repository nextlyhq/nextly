/**
 * Core's own release checks.
 *
 * Each asks the question the release's run would answer at its instant, as
 * the run would answer it: the run performs every member as its recorded
 * author, through the ordinary write, so these ask as that author and through
 * that write's own gate and validation.
 *
 *   core.author          hard  who the run acts as: none, gone, or a locale
 *   core.permission      hard  the author may no longer perform the action
 *   core.exists          hard  the document is gone
 *   core.removed-from-code hard its collection or Single was removed from
 *                              code, so nothing may write to it; the checks
 *                              that read a document's own tables are not
 *                              asked about such a document
 *   core.lifecycle       hard  its collection or Single has no lifecycle now
 *   core.companion-status hard its translations have no per-language status
 *   core.held-drafts     hard  another language holds unreleased work the
 *                              write does not leave waiting
 *   core.required-fields hard  a document going live would fail its publish's
 *                              validation or field rules
 *   core.other-release   soft  another scheduled release holds the document
 *
 * `core.author` and `core.permission` are two sources rather than one so the
 * blocking reasons — the three `core.author` codes, which a stopped release is
 * explained by — are that one source's findings and nothing else.
 *
 * @module domains/releases/readiness/core-sources
 */
import { NextlyError } from "../../../errors";
import type { ReleaseBlockerReason } from "../../../schemas/releases/types";
import type { ValidationIssue } from "../../../shared/lib/entry-validation";
import type { UserContext } from "../../collections/services/collection-types";
import { leavesChangesWaiting } from "../../versions/waiting-change-offline";
import { documentRefKey, type ReleaseMemberRow } from "../releases-repository";
import {
  resolveReleaseEffect,
  type DueMember,
} from "../resolve-release-effect";

import {
  defineReleaseCheckSource,
  membersInDeclaredScopes,
  scopeStanding,
  registerReleaseCheckSource,
  releaseCheckSources,
  type ReleaseCheckContext,
  type ReleaseCheckFinding,
  type ReleaseCheckSource,
} from "./check-sources";

/**
 * Why this member cannot be run as anybody, or `null` if it can.
 *
 * The order is the drain's: a member that is BOTH locale-scoped and authorless
 * is reported as the one the drain would actually stop on, rather than
 * whichever a loop noticed first.
 */
function blockerReasonFor(
  member: ReleaseMemberRow,
  liveAuthors: ReadonlySet<string>
): ReleaseBlockerReason | null {
  if (member.locale !== null) return "LOCALE_SCOPED";
  if (member.createdBy === null) return "NO_AUTHOR";
  if (!liveAuthors.has(member.createdBy)) return "AUTHOR_GONE";
  return null;
}

/** Every author named in the batch, once. */
function authorsOf(batch: readonly ReleaseMemberRow[]): string[] {
  return [
    ...new Set(
      batch
        .map(member => member.createdBy)
        .filter((id): id is string => id !== null)
    ),
  ];
}

/**
 * The members the run could act on at all: document-wide, with an author.
 * The others are `core.author`'s to report, and are not asked about again.
 */
function runnable(
  batch: readonly ReleaseMemberRow[]
): Array<ReleaseMemberRow & { createdBy: string }> {
  return batch.filter(
    (member): member is ReleaseMemberRow & { createdBy: string } =>
      member.locale === null && member.createdBy !== null
  );
}

/** The scope a member's document lives in, as one key. */
function scopeKey(member: ReleaseMemberRow): string {
  return `${member.scopeKind}:${member.scopeSlug}`;
}

/**
 * Members grouped by a key, in the order each group is first met, each group
 * in member order. A key may be a list of parts, joined unambiguously.
 */
function groupedBy<M>(
  members: readonly M[],
  keyOf: (member: M) => string | ReadonlyArray<string | null>
): M[][] {
  const groups = new Map<string, M[]>();
  for (const member of members) {
    const key = keyOf(member);
    const flat = typeof key === "string" ? key : JSON.stringify(key);
    groups.set(flat, [...(groups.get(flat) ?? []), member]);
  }
  return [...groups.values()];
}

/**
 * The run's identity for each author, looked up once per check. `null` for an
 * author with nobody to act as, which `core.author` reports.
 */
function identities(
  ctx: ReleaseCheckContext
): (authorId: string) => Promise<UserContext | null> {
  const known = new Map<string, Promise<UserContext | null>>();
  return authorId => {
    let found = known.get(authorId);
    if (found === undefined) {
      found = ctx.reads.actingAs(authorId);
      known.set(authorId, found);
    }
    return found;
  };
}

/** Who the run acts as for each member: nobody, somebody gone, or a locale. */
export const CORE_AUTHOR_SOURCE = defineReleaseCheckSource({
  key: "core.author",
  severity: "hard",
  codes: [
    "LOCALE_SCOPED",
    "NO_AUTHOR",
    "AUTHOR_GONE",
  ] satisfies readonly ReleaseBlockerReason[],
  async check(batch, ctx) {
    const authors = authorsOf(batch);
    // Asked once for every author in the batch, so fifty documents cost one
    // lookup.
    const live =
      authors.length === 0
        ? new Set<string>()
        : await ctx.reads.liveAuthors(authors);
    return batch.flatMap(member => {
      const code = blockerReasonFor(member, live);
      return code === null ? [] : [{ memberId: member.id, code }];
    });
  },
});

/**
 * Whether each member's author may still perform its action.
 *
 * Asked once per author, scope and action rather than per member, with the
 * group's documents together: a release of two hundred documents by three
 * people in one collection costs a handful of questions.
 */
export const CORE_PERMISSION_SOURCE = defineReleaseCheckSource({
  key: "core.permission",
  severity: "hard",
  codes: ["AUTHOR_MAY_NOT_ACT"],
  async check(batch, ctx) {
    const actingAs = identities(ctx);
    const findings: ReleaseCheckFinding<"AUTHOR_MAY_NOT_ACT">[] = [];
    const groups = groupedBy(
      await membersInDeclaredScopes(runnable(batch), ctx),
      member => [member.createdBy, scopeKey(member), member.action]
    );
    for (const members of groups) {
      const [first] = members;
      const user = await actingAs(first.createdBy);
      if (user === null) continue;
      // A rule that answers a filter admits some of the group's documents and
      // not others, so each member is answered by its own document.
      const allowed = await ctx.reads.mayPerform(
        user,
        first,
        first.action,
        members.map(member => member.entryId)
      );
      for (const member of members) {
        if (allowed.has(member.entryId)) continue;
        findings.push({ memberId: member.id, code: "AUTHOR_MAY_NOT_ACT" });
      }
    }
    return findings;
  },
});

/** Whether each member's document is still there. */
export const CORE_EXISTS_SOURCE = defineReleaseCheckSource({
  key: "core.exists",
  severity: "hard",
  codes: ["DOCUMENT_GONE"],
  async check(batch, ctx) {
    const members = await membersInDeclaredScopes(batch, ctx);
    const existing =
      members.length === 0
        ? new Set<string>()
        : await ctx.reads.existing(members);
    const missing = new Set(
      members.filter(member => !existing.has(documentRefKey(member)))
    );
    // A gone entity's documents went with its tables: none is asked about.
    for (const member of batch) {
      if ((await scopeStanding(member, ctx)) === "gone") missing.add(member);
    }
    return batch
      .filter(member => missing.has(member))
      .map(member => ({ memberId: member.id, code: "DOCUMENT_GONE" as const }));
  },
});

/**
 * Whether each member's collection or Single was removed from code: the
 * configuration no longer declares it, and its registry row says the app's
 * code defines it. Every write to such an entity's entries is refused, the
 * release's own included, until it is retired or declared again, so each of
 * its members is a hard problem, naming the entity. The owner fixes it by
 * taking the document out of the release or declaring the entity again.
 *
 * Every member is reported, whatever its author or language: none of them
 * can be written by anyone. Asked once per scope.
 */
export const CORE_REMOVED_FROM_CODE_SOURCE = defineReleaseCheckSource({
  key: "core.removed-from-code",
  severity: "hard",
  codes: ["ENTITY_REMOVED_FROM_CODE"],
  async check(batch, ctx) {
    const findings: ReleaseCheckFinding<"ENTITY_REMOVED_FROM_CODE">[] = [];
    for (const members of groupedBy(batch, scopeKey)) {
      const [first] = members;
      if (!(await ctx.reads.removedFromCode(first))) continue;
      for (const member of members) {
        findings.push({
          memberId: member.id,
          code: "ENTITY_REMOVED_FROM_CODE",
          detail: { kind: member.scopeKind, slug: member.scopeSlug },
        });
      }
    }
    return findings;
  },
});

/**
 * Whether each member's collection or Single still has a draft/published
 * lifecycle, going live or coming down alike: the release's write moves a
 * document's lifecycle, and refuses where there is none.
 *
 * Asked once per scope. A document that is no longer there is not reported
 * here: `core.exists` says so, and a deleted collection has no lifecycle to
 * speak of either.
 */
export const CORE_LIFECYCLE_SOURCE = defineReleaseCheckSource({
  key: "core.lifecycle",
  severity: "hard",
  codes: ["NO_LIFECYCLE"],
  async check(batch, ctx) {
    const findings: ReleaseCheckFinding<"NO_LIFECYCLE">[] = [];
    for (const members of groupedBy(
      await membersInDeclaredScopes(runnable(batch), ctx),
      scopeKey
    )) {
      if (await ctx.reads.declaresLifecycle(members[0])) continue;
      const existing = await ctx.reads.existing(members);
      for (const member of members) {
        if (!existing.has(documentRefKey(member))) continue;
        findings.push({ memberId: member.id, code: "NO_LIFECYCLE" });
      }
    }
    return findings;
  },
});

/**
 * Whether each member's collection declares a per-language lifecycle its
 * translation table physically lacks, going live or coming down alike: the
 * release's document-wide write cannot move every language's status there.
 * Asked once per scope.
 */
export const CORE_COMPANION_STATUS_SOURCE = defineReleaseCheckSource({
  key: "core.companion-status",
  severity: "hard",
  codes: ["COMPANION_WITHOUT_LIFECYCLE"],
  async check(batch, ctx) {
    const findings: ReleaseCheckFinding<"COMPANION_WITHOUT_LIFECYCLE">[] = [];
    for (const members of groupedBy(
      await membersInDeclaredScopes(runnable(batch), ctx),
      scopeKey
    )) {
      if (!(await ctx.reads.companionLacksLifecycle(members[0]))) continue;
      for (const member of members) {
        findings.push({
          memberId: member.id,
          code: "COMPANION_WITHOUT_LIFECYCLE",
        });
      }
    }
    return findings;
  },
});

/**
 * Whether another language holds unreleased work that the release's
 * document-wide write would be refused over: going live, and coming down where
 * the take-down does not leave it waiting (`leavesChangesWaiting`). The write
 * will not decide the fate of work nobody has released.
 */
export const CORE_HELD_DRAFTS_SOURCE = defineReleaseCheckSource({
  key: "core.held-drafts",
  severity: "hard",
  codes: ["DRAFT_HELD_IN_LOCALE"],
  async check(batch, ctx) {
    const findings: ReleaseCheckFinding<"DRAFT_HELD_IN_LOCALE">[] = [];
    // One read per scope for every member of the batch in it.
    for (const members of groupedBy(
      await membersInDeclaredScopes(runnable(batch), ctx),
      scopeKey
    )) {
      const asked = members.filter(
        member =>
          member.scopeKind === "page" ||
          !leavesChangesWaiting(
            member.scopeKind,
            member.scopeSlug,
            member.action === "publish" ? "published" : "draft"
          )
      );
      if (asked.length === 0) continue;
      const held = await ctx.reads.heldDraftLocales(
        asked[0],
        asked.map(member => member.entryId)
      );
      for (const member of asked) {
        const locales = held.get(member.entryId) ?? [];
        if (locales.length === 0) continue;
        findings.push({
          memberId: member.id,
          code: "DRAFT_HELD_IN_LOCALE",
          detail: { locales: [...locales] },
        });
      }
    }
    return findings;
  },
});

/** What a refused publish's issues are reported as, in this order. */
const FIELD_FINDINGS = [
  "REQUIRED_FIELD_MISSING",
  "FIELD_NOT_PERMITTED",
  "FIELD_INVALID",
] as const;
type FieldFinding = (typeof FIELD_FINDINGS)[number];

/**
 * The finding one refused field is reported under: a missing required value,
 * which an author fixes by filling the field in; a field the author may no
 * longer write, which a pending change edits; or any other failure.
 */
function fieldFindingFor(issueCode: string): FieldFinding {
  if (issueCode === "REQUIRED") return "REQUIRED_FIELD_MISSING";
  if (issueCode === "FORBIDDEN") return "FIELD_NOT_PERMITTED";
  return "FIELD_INVALID";
}

/**
 * Whether each document would pass what the release's write judges: the
 * field rules its status meets, and the validation and field rules of what
 * goes live or of a pending change the write folds in. A document coming down
 * whose pending change stays waiting, or that has none, is judged on its status
 * alone, so invalid content can still be taken down.
 *
 * Judged as the author, the person the write is made as.
 */
export const CORE_REQUIRED_FIELDS_SOURCE = defineReleaseCheckSource({
  key: "core.required-fields",
  severity: "hard",
  codes: FIELD_FINDINGS,
  async check(batch, ctx) {
    const actingAs = identities(ctx);
    const findings: ReleaseCheckFinding<FieldFinding>[] = [];
    // One read per author, scope and action: a write is judged as its author
    // and for its action, and a scope's schema, rows and drafts are read once
    // for its members.
    for (const members of groupedBy(
      await membersInDeclaredScopes(runnable(batch), ctx),
      m => [m.createdBy, scopeKey(m), m.action]
    )) {
      const user = await actingAs(members[0].createdBy);
      if (user === null) continue;
      const issues = await ctx.reads.publishProblems(
        members[0],
        members.map(member => member.entryId),
        user,
        members[0].action
      );
      for (const member of members) {
        findings.push(
          ...fieldFindings(member.id, issues.get(member.entryId) ?? [])
        );
      }
    }
    return findings;
  },
});

/** One member's refused fields, as findings, one per kind of refusal. */
function fieldFindings(
  memberId: string,
  issues: readonly ValidationIssue[]
): ReleaseCheckFinding<FieldFinding>[] {
  return FIELD_FINDINGS.flatMap(code => {
    const fields = issues
      .filter(issue => fieldFindingFor(issue.code) === code)
      .map(issue => issue.path);
    return fields.length === 0 ? [] : [{ memberId, code, detail: { fields } }];
  });
}

/**
 * Other scheduled releases holding each member's document, and which of the
 * two decides where the document ends up: the later at its instant, by the
 * rule the read path and the run decide with. `null` while this release has
 * no instant to compare.
 */
export const CORE_OTHER_RELEASE_SOURCE = defineReleaseCheckSource({
  key: "core.other-release",
  severity: "soft",
  codes: ["IN_OTHER_RELEASE"],
  async check(batch, ctx) {
    if (batch.length === 0) return [];
    const held = await ctx.reads.scheduledMemberships(batch);
    return batch.flatMap(member =>
      (held.get(documentRefKey(member)) ?? [])
        .filter(other => other.releaseId !== member.releaseId)
        .map(other => ({
          memberId: member.id,
          code: "IN_OTHER_RELEASE" as const,
          detail: {
            releaseId: other.releaseId,
            winningReleaseId: winnerOf(ctx, member, other),
          },
        }))
    );
  },
});

/** Which of two memberships of one document stands once both have run. */
function winnerOf(
  ctx: ReleaseCheckContext,
  member: ReleaseMemberRow,
  other: DueMember
): string | null {
  const at = ctx.release.scheduledAt;
  if (at === null) return null;
  const mine = {
    memberId: member.id,
    releaseId: member.releaseId,
    action: member.action,
    scheduledAt: at,
    createdAt: member.createdAt,
  };
  // Asked at the later of the two instants, when both are due, so the rule
  // answers which one is applied last.
  const now = new Date(Math.max(at.getTime(), other.scheduledAt.getTime()));
  return resolveReleaseEffect({ members: [mine, other], now }).releaseId;
}

/** Core's sources, in the order their findings are listed for one member. */
export const CORE_RELEASE_CHECK_SOURCES: readonly ReleaseCheckSource[] = [
  CORE_AUTHOR_SOURCE,
  CORE_PERMISSION_SOURCE,
  CORE_EXISTS_SOURCE,
  CORE_REMOVED_FROM_CODE_SOURCE,
  CORE_LIFECYCLE_SOURCE,
  CORE_COMPANION_STATUS_SOURCE,
  CORE_HELD_DRAFTS_SOURCE,
  CORE_REQUIRED_FIELDS_SOURCE,
  CORE_OTHER_RELEASE_SOURCE,
];

/** Register core's sources. Called by the releases feature's registration. */
export function registerCoreReleaseCheckSources(): void {
  for (const source of CORE_RELEASE_CHECK_SOURCES) {
    registerReleaseCheckSource(source);
  }
}

/**
 * The registered sources, refusing a registry missing any of core's.
 *
 * Without them a release would read as ready and schedule however broken its
 * members are, and nothing about the answer would say the checks never ran.
 */
export function registeredReleaseCheckSources(): readonly ReleaseCheckSource[] {
  const registered = releaseCheckSources();
  const keys = new Set(registered.map(source => source.key));
  const missing = CORE_RELEASE_CHECK_SOURCES.filter(s => !keys.has(s.key));
  if (missing.length > 0) {
    throw NextlyError.internal({
      logContext: {
        reason: "core-release-check-sources-unregistered",
        missing: missing.map(source => source.key),
      },
    });
  }
  return registered;
}
