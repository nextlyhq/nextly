/**
 * "Not approved": workflows' hard check on a release, and the hold that keeps the release's run,
 * and a reader shown a due release, to the same answer.
 *
 * A member going live is held when any part its run would publish is not approved by the publish
 * gate's own per-part decision (`partApproved`), asked of each part and never decided here. The
 * parts a run publishes are those a document-wide publish moves: each language kept with a status
 * of its own that holds something (stored, or a pending draft), and the shared part; a part with
 * nothing to publish (live, with no pending draft) is not asked about, as `partStage` puts it in
 * no stage. A member coming down, and a document no workflow is attached to, is never held,
 * unless its collection's or Single's own Schema Builder row names a workflow the judgement in force
 * has not judged under its slug (`unjudgedBuilderWorkflow`): the publish gate refuses every part of
 * such a document, so the member is held whole, its finding naming that workflow (`workflow`).
 *
 * What it reads, for a batch: each scope's review states, stored statuses and pending drafts once
 * for the whole batch, in runs of ids no statement binds too many of; for a Single's part that is
 * otherwise approved, the content it shows, since a Single's save leaves an approval in place; and
 * for a member held, whom its parts wait for. Liveness is the stored status, not a due release's
 * projection of it: the run judges a document as it is stored before it writes it, and the
 * projection asks this hold, so reading through it would ask the hold again.
 *
 * A finding names, for each held part, its stage and whom it waits for, as the review read names
 * them (`partsWaitingFor`): `user:<id>` for a person, `roles:<id>,<id>` for anyone holding one of
 * those roles (a role assigned or a stage's default reviewer, else the roles that may take the
 * stage's primary step), and `none` for a stage with no step out of it. Parts are named by language, and the shared part as
 * `shared`, as a publish's refusal names them.
 *
 * @module domains/workflows/release-approval-source
 */
import type { DrizzleAdapter } from "@nextlyhq/adapter-drizzle";

import { readCompanionLocaleStatusAllOf } from "../i18n/companion-join";
import { appLocalization } from "../i18n/configured-locales";
import { buildCompanionSchema } from "../i18n/runtime/companion-io";
import { resolveCompanionReadiness } from "../i18n/runtime/companion-readiness";
import { languageIsLive } from "../i18n/runtime/language-lifecycle";
import type {
  GoingLiveDocument,
  GoingLiveHold,
} from "../releases/going-live-hold";
import {
  defineReleaseCheckSource,
  type ReleaseCheckFinding,
  type ReleaseCheckSource,
} from "../releases/readiness/check-sources";
import { idBatches } from "../releases/releases-repository";
import { VersionsRepository } from "../versions/versions-repository";

import { entityOf, partStage, pendingPartsOf } from "./implicit-stage";
import { partApproved } from "./part-approval";
import { documentTableOn, type DocumentTable } from "./part-versions";
import { partsWaitingFor, type PartWaitingFor } from "./part-waits-for";
import {
  currentWorkflowJudgement,
  type RegisteredWorkflow,
  workflowAttachedTo,
} from "./registry";
import { keepReleaseRecheck } from "./release-recheck-signal";
import {
  readScopeReviewStates,
  type ReviewDocument,
  type ReviewState,
} from "./review-state-repository";
import { unjudgedBuilderWorkflow } from "./unjudged-builder-workflow";
import { stillApprovedOn } from "./workflow-publish-gate";

/** The one code this check reports. */
type NotApproved = "NOT_APPROVED";

/** How a finding names the shared part, as a publish's refusal names it. */
const SHARED_PART = "shared";

/** A part a member going live would publish that its workflow holds back. */
interface HeldPart {
  part: string | null;
  stage: string;
  state: ReviewState | null;
}

/**
 * A document held back, with the parts held and the workflow they are held by; or, where the
 * judgement has not judged its entity, held whole by the workflow its row names.
 */
type HeldDocument =
  | {
      registered: RegisteredWorkflow;
      document: ReviewDocument;
      parts: HeldPart[];
    }
  | { registered: null; workflow: string; document: ReviewDocument };

/** What one part of a document holds: whether it is live, and whether a draft is pending. */
interface PartContent {
  live: boolean;
  pending: boolean;
}

/** One scope's stored statuses and pending drafts, read once for every document of a batch. */
interface ScopeContent {
  /** The languages a publish moves one by one: none where the scope publishes a document whole. */
  languages: readonly string[];
  /** What the part holds, or null for a language with nothing stored or pending. */
  of(entryId: string, part: string | null): PartContent | null;
  /** The document's review states, one per part that has one. */
  statesOf(entryId: string): readonly ReviewState[];
  /**
   * Where a Single's content is read from, for comparing a part's content with its approval; null
   * for a collection, whose save withdraws an approval its content moved off.
   */
  table: DocumentTable | null;
}

/**
 * One scope's stored statuses, pending drafts and review states for `entryIds`, or null when its
 * collection or Single is gone. Four reads at most per run of ids, whatever the number of
 * documents: the main rows, the languages' own statuses, the pending drafts and the review states.
 */
async function scopeContent(
  adapter: DrizzleAdapter,
  scope: Pick<ReviewDocument, "scopeKind" | "scopeSlug">,
  entryIds: readonly string[]
): Promise<ScopeContent | null> {
  const entity = await entityOf(scope);
  if (entity === null) return null;
  const localization = appLocalization();
  const ids = [...new Set(entryIds)];
  // Each read below binds the ids in runs (`perIdBatch`): a component of several releases can
  // name more documents of one scope than SQLite binds in a statement.
  const mainStatus = await mainStatusesOf(adapter, entity, ids);
  const { perLanguage, ownStatuses } = await languageStatusesOf(
    adapter,
    entity,
    localization,
    ids
  );
  const versions = new VersionsRepository(adapter);
  const pendingByEntry = await perIdBatch(ids, batch =>
    versions.findPendingChangeLocales(scope.scopeKind, scope.scopeSlug, batch)
  );
  // Read for the whole batch rather than per document, as the reads above are.
  const statesByEntry = await perIdBatch(ids, batch =>
    readScopeReviewStates(adapter, scope, batch)
  );
  const stored: StoredParts = {
    hasStatus: entity.status === true,
    mainStatus,
    ownStatuses,
    pendingByEntry,
    perLanguage,
    localized: entity.localized === true,
    defaultLocale: localization?.defaultLocale ?? null,
  };
  return {
    table: scope.scopeKind === "single" ? await documentTableOn(scope) : null,
    languages: perLanguage
      ? (localization?.locales.map(locale => locale.code) ?? [])
      : [],
    statesOf: entryId => statesByEntry.get(entryId) ?? [],
    of: (entryId, part) => partContentOf(stored, entryId, part),
  };
}

/** The collection or Single a scope names, as `entityOf` finds it. */
type ScopeEntity = NonNullable<Awaited<ReturnType<typeof entityOf>>>;

/** Each document's stored main-row status, by id, read in runs of ids. */
function mainStatusesOf(
  adapter: DrizzleAdapter,
  entity: ScopeEntity,
  ids: readonly string[]
): Promise<Map<string, unknown>> {
  return perIdBatch(ids, async batch => {
    const rows = await adapter.select<{ id: unknown; status?: unknown }>(
      entity.tableName,
      {
        columns: ["id", "status"],
        where: { and: [{ column: "id", op: "IN", value: batch }] },
      }
    );
    return new Map(rows.map(row => [String(row.id), row.status]));
  });
}

/**
 * Whether the scope keeps a status per language, and each document's language statuses when it
 * does. Languages move one by one only where the entity keeps a status per language, as a
 * document-wide publish asks the publish gate about them.
 */
async function languageStatusesOf(
  adapter: DrizzleAdapter,
  entity: ScopeEntity,
  localization: ReturnType<typeof appLocalization>,
  ids: readonly string[]
): Promise<{
  perLanguage: boolean;
  ownStatuses: Map<string, Map<string, string | null>>;
}> {
  const companion =
    entity.localized === true && localization
      ? buildCompanionSchema({
          slug: entity.slug,
          tableName: entity.tableName,
          fields: entity.fields as { name: string; type: string }[],
          dialect: adapter.dialect,
          status: true,
        })
      : null;
  if (companion === null || companion.hasStatus !== true) {
    return { perLanguage: false, ownStatuses: new Map() };
  }
  const readiness = await resolveCompanionReadiness(adapter, {
    companionTableName: companion.companionTableName,
    mainTableName: entity.tableName,
    localizedColumns: companion.localizedFields.map(field => field.column),
  });
  const db =
    adapter.getDrizzle<Parameters<typeof readCompanionLocaleStatusAllOf>[0]>();
  return {
    perLanguage: true,
    ownStatuses: await perIdBatch(ids, batch =>
      readCompanionLocaleStatusAllOf(db, companion.table, batch, readiness)
    ),
  };
}

/** One scope's stored statuses and pending drafts, as `partContentOf` reads them. */
interface StoredParts {
  /** Whether the scope has a draft/published lifecycle at all. */
  hasStatus: boolean;
  mainStatus: ReadonlyMap<string, unknown>;
  ownStatuses: ReadonlyMap<string, ReadonlyMap<string, string | null>>;
  pendingByEntry: ReadonlyMap<string, ReadonlySet<string | null>>;
  perLanguage: boolean;
  /** Whether the scope keeps translations, as `pendingPartsOf` needs to place a draft's slot. */
  localized: boolean;
  defaultLocale: string | null;
}

/** What one part of a document holds, or null for a language with nothing stored or pending. */
function partContentOf(
  stored: StoredParts,
  entryId: string,
  part: string | null
): PartContent | null {
  const pending =
    stored.pendingByEntry.get(entryId) ?? new Set<string | null>();
  const own = stored.ownStatuses.get(entryId);
  if (part !== null && own?.has(part) !== true && !pending.has(part)) {
    return null;
  }
  // The decision every path reads liveness by, over the statuses as stored.
  const live =
    !stored.hasStatus ||
    languageIsLive({
      mainStatus: stored.mainStatus.get(entryId),
      ownStatus: part === null ? null : (own?.get(part) ?? null),
      locale: part,
      defaultLocale: stored.defaultLocale,
      perLanguageStatus: stored.perLanguage,
    });
  // Pending as the publish gate reads the same drafts (`pendingPartsOf`): the shared part only
  // where a draft's slot holds it, which a language's draft kept by part does not.
  return { live, pending: pendingPartsOf(pending, stored.localized)(part) };
}

/**
 * `read` over `ids` in runs the fewest-binding dialect accepts (`idBatches`), the answers merged:
 * one statement per run, so a large batch of documents never exceeds a statement's parameters.
 */
async function perIdBatch<V>(
  ids: readonly string[],
  read: (batch: string[]) => Promise<ReadonlyMap<string, V>>
): Promise<Map<string, V>> {
  const merged = new Map<string, V>();
  for (const batch of idBatches(ids)) {
    for (const [id, value] of await read(batch)) merged.set(id, value);
  }
  return merged;
}

/** Whom a part waits for, as a finding spells it: see the module. */
function waitsForOf(waiting: PartWaitingFor | null): string {
  if (waiting === null) return "none";
  if (waiting.kind === "user") return `user:${waiting.id}`;
  return `roles:${waiting.roles.map(role => role.id).join(",")}`;
}

/** The parts of one document going live that its workflow holds back, in publishing order. */
async function heldPartsOf(
  adapter: DrizzleAdapter,
  registered: RegisteredWorkflow,
  document: ReviewDocument,
  content: ScopeContent
): Promise<HeldPart[]> {
  const states = content.statesOf(document.entryId);
  const held: HeldPart[] = [];
  for (const part of [...content.languages, null]) {
    const holds = content.of(document.entryId, part);
    if (holds === null) continue;
    const state = states.find(candidate => candidate.part === part) ?? null;
    const stage = partStage(registered.workflow, state, holds);
    if (stage === null) continue;
    const table = content.table;
    const approved = await partApproved({
      registered,
      document,
      part,
      state,
      content: holds,
      // A Single's save leaves an approval in place, so its content is compared with it.
      ...(table !== null && state !== null
        ? {
            approvedNow: () =>
              stillApprovedOn(
                adapter,
                registered,
                document,
                table,
                part,
                state,
                "pool"
              ),
          }
        : {}),
    });
    if (!approved) held.push({ part, stage, state });
  }
  return held;
}

/**
 * The documents of one scope a workflow governs, among those asked about: the one attached, or
 * the one its row names where the judgement has not judged it (`unjudged`).
 */
type AttachedScope = {
  scope: Pick<ReviewDocument, "scopeKind" | "scopeSlug">;
  documents: GoingLiveDocument[];
} & (
  | { registered: RegisteredWorkflow; unjudged: null }
  | { registered: null; unjudged: string }
);

/**
 * `documents` grouped by scope, keeping only those of a collection or Single a workflow governs
 * (`governedScope`, asked once per scope, of one judgement).
 */
async function attachedScopes(
  documents: readonly GoingLiveDocument[]
): Promise<AttachedScope[]> {
  const judgement = currentWorkflowJudgement();
  const byScope = new Map<string, AttachedScope | null>();
  for (const document of documents) {
    const { scopeKind, scopeSlug } = document;
    // A page, and a document no workflow governs, are never held.
    if (scopeKind !== "collection" && scopeKind !== "single") continue;
    const key = JSON.stringify([scopeKind, scopeSlug]);
    if (!byScope.has(key)) {
      byScope.set(
        key,
        await governedScope(judgement, { scopeKind, scopeSlug })
      );
    }
    byScope.get(key)?.documents.push(document);
  }
  return [...byScope.values()].filter(
    (entry): entry is AttachedScope => entry !== null
  );
}

/**
 * The workflow governing one scope, as the publish gate judges it: the one attached in
 * `judgement`, else the one a row the judgement has not judged names (`unjudgedBuilderWorkflow`);
 * null where neither does. Its documents are added by the caller.
 */
async function governedScope(
  judgement: ReturnType<typeof currentWorkflowJudgement>,
  scope: { scopeKind: "collection" | "single"; scopeSlug: string }
): Promise<AttachedScope | null> {
  const { scopeKind, scopeSlug } = scope;
  const registered = workflowAttachedTo(
    scopeKind,
    scopeSlug,
    judgement.registered
  );
  if (registered !== undefined) {
    return { registered, unjudged: null, scope, documents: [] };
  }
  const unjudged = await unjudgedBuilderWorkflow(judgement, {
    kind: scopeKind,
    slug: scopeSlug,
  });
  return unjudged === null
    ? null
    : { registered: null, unjudged, scope, documents: [] };
}

/**
 * Of `documents` going live, those their workflow holds back now, each with the parts held, by
 * the document's key. The one answer the check, the run and a reader's projection all give.
 */
async function heldForApproval(
  adapter: DrizzleAdapter,
  documents: readonly GoingLiveDocument[]
): Promise<Map<string, HeldDocument>> {
  const held = new Map<string, HeldDocument>();
  for (const entry of await attachedScopes(documents)) {
    const { scope, documents: inScope } = entry;
    // Not judged under its slug: the gate refuses every part of each document, so each is held.
    if (entry.registered === null) {
      for (const document of inScope) {
        held.set(document.id, {
          registered: null,
          workflow: entry.unjudged,
          document: { ...scope, entryId: document.entryId },
        });
      }
      continue;
    }
    const { registered } = entry;
    const content = await scopeContent(
      adapter,
      scope,
      inScope.map(document => document.entryId)
    );
    // A collection or Single gone from the registry has no documents to publish; the release
    // checks name it as removed.
    if (content === null) continue;
    for (const document of inScope) {
      const reviewed = { ...scope, entryId: document.entryId };
      const parts = await heldPartsOf(adapter, registered, reviewed, content);
      if (parts.length > 0) {
        held.set(document.id, { registered, document: reviewed, parts });
      }
    }
  }
  return held;
}

/**
 * A finding's detail: each held part, its stage and whom it waits for, in step. Who a part waits
 * for is read here, for a finding alone: the run and a reader's projection need only whether a
 * document is held.
 */
async function detailOf(
  adapter: DrizzleAdapter,
  held: HeldDocument
): Promise<NonNullable<ReleaseCheckFinding["detail"]>> {
  // Held whole, by a workflow not in effect yet: no stage or reviewer to name, only the workflow.
  if (held.registered === null) return { workflow: held.workflow };
  const waiting = await partsWaitingFor(
    adapter,
    held.registered,
    held.document.scopeSlug,
    held.parts.map(entry => ({
      stage: entry.stage,
      assignee: entry.state?.assignee ?? null,
      // Who brought the part into its stage: an assignee the step refuses as that person (no
      // self-approval) cannot move it, so the part waits for every holder, as its read names.
      enteredBy: entry.state?.enteredBy ?? null,
    }))
  );
  return {
    parts: held.parts.map(entry => entry.part ?? SHARED_PART),
    stages: held.parts.map(entry => entry.stage),
    waitsFor: held.parts.map((_entry, index) =>
      waitsForOf(waiting[index] ?? null)
    ),
  };
}

/**
 * The check: a finding for each member going live that its workflow holds back. Its signal keeps
 * the function the release checks hand it, which workflows call where an approval goes without a
 * save (`release-recheck-signal`).
 */
export function releaseApprovalSource(
  adapter: DrizzleAdapter
): ReleaseCheckSource<NotApproved> {
  return defineReleaseCheckSource({
    key: "workflows.approval",
    severity: "hard",
    codes: ["NOT_APPROVED"],
    async check(batch) {
      // A member coming down is never blocked.
      const goingLive = batch.filter(member => member.action === "publish");
      const held = await heldForApproval(adapter, goingLive);
      const findings: ReleaseCheckFinding<NotApproved>[] = [];
      for (const member of goingLive) {
        const document = held.get(member.id);
        if (document === undefined) continue;
        findings.push({
          memberId: member.id,
          code: "NOT_APPROVED",
          detail: await detailOf(adapter, document),
        });
      }
      return findings;
    },
    signal: keepReleaseRecheck,
  });
}

/** The hold the release's run and a reader's projection ask: the same answer as the check. */
export function releaseApprovalHold(adapter: DrizzleAdapter): GoingLiveHold {
  return {
    held: async documents =>
      new Set((await heldForApproval(adapter, documents)).keys()),
  };
}
