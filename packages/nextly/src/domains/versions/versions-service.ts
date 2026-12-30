/**
 * Public surface for content version history.
 *
 * Wraps the repository so callers (HTTP routes, the admin, and plugins via
 * `ctx.services.versions`) never touch `nextly_versions` directly. Listing is
 * metadata-only by construction: snapshots are large and a history list never
 * needs them.
 *
 * Reads, plus the one thing about a stored version that is editable: its label.
 * A snapshot itself is never rewritten — history is append-only, which is what
 * makes a restore recoverable.
 *
 * @module domains/versions/versions-service
 */

import type { DrizzleAdapter } from "@nextlyhq/adapter-drizzle";

import type { RequestActor } from "../../auth/request-actor";
import { NextlyError } from "../../errors";
import type {
  VersionScopeKind,
  VersionStatus,
} from "../../schemas/versions/types";
import { recordWriteEvent } from "../content-events/write-event";
import { refuseHistoryWriteIfRemovedFromCode } from "../dynamic-collections/services/removed-from-code-writes";

import type { PartVersion } from "./comparison-baselines";
import type { VersionsDbApi } from "./db-api";
import { lockDocument } from "./history-locks";
import { selectVersionsToPrune, type PrunableVersion } from "./retention";
import { versionPins } from "./version-pins";
import {
  VersionsRepository,
  type AutosaveSupersession,
  type AutosaveWriteResult,
  type PendingEditCursor,
  type PendingEditOrder,
  type VersionMeta,
  type VersionRef,
  type VersionRow,
} from "./versions-repository";

/** Options for a history listing. */
export interface VersionListOptions {
  /** Page size. */
  limit?: number;
  /** Return versions strictly older than this versionNo (keyset pagination). */
  cursor?: number;
  /** Include rolling autosave rows. Defaults to false (durable versions only). */
  includeAutosave?: boolean;
  /** Scope the listing to one locale's versions. Absent lists every locale. */
  locale?: string;
  /**
   * Only versions in these languages, and those in none. Absent applies no
   * such limit. A history read passes the languages its caller may read.
   */
  locales?: readonly string[];
}

export class VersionsService {
  private readonly repo: VersionsRepository;

  constructor(
    private readonly db: VersionsDbApi &
      Pick<DrizzleAdapter, "transaction" | "getCapabilities">
  ) {
    this.repo = new VersionsRepository(db);
  }

  /**
   * One page of pending-edit ROWS, newest first.
   *
   * 🔴 Rows rather than documents, and the caller collapses them itself — after
   * it has decided which it may show. A working draft is one row per document
   * per locale, and a localized Single is authorized per language, so collapsing
   * before that decision offers the newest locale alone and loses a readable
   * older one. This service used to take the install's locale count to size a
   * single read; that number does not bound the data, because drafts written
   * under a locale since removed from the configuration are still rows.
   */
  async pendingEditRows(input: {
    readableSlugs: readonly string[];
    limit: number;
    order: PendingEditOrder;
    after?: PendingEditCursor;
  }): Promise<VersionMeta[]> {
    return this.repo.findPendingEditRows({
      slugs: input.readableSlugs,
      limit: input.limit,
      order: input.order,
      ...(input.after ? { after: input.after } : {}),
    });
  }

  /**
   * Which languages of each of `entryIds` hold pending changes: a working
   * draft not yet published, null for a document's only or default language.
   * One query for the documents of one scope, absent for one with none.
   */
  async pendingChangeLocales(
    scopeKind: VersionScopeKind,
    scopeSlug: string,
    entryIds: readonly string[]
  ): Promise<Map<string, Set<string | null>>> {
    return this.repo.findPendingChangeLocales(scopeKind, scopeSlug, [
      ...entryIds,
    ]);
  }

  /** Version metadata for one document, newest-first. Never loads snapshots. */
  async list(
    ref: VersionRef,
    opts: VersionListOptions = {}
  ): Promise<VersionMeta[]> {
    return this.repo.listByDoc(ref, opts);
  }

  /**
   * Every durable version's number, status and part, newest first, without
   * snapshots: what resolving a comparison's baseline reads.
   */
  /** The parts that hold a working draft: a language, or null for none. */
  async listWorkingDraftParts(ref: VersionRef): Promise<(string | null)[]> {
    return this.repo.listWorkingDraftLocales(ref);
  }

  async listPartVersions(ref: VersionRef): Promise<PartVersion[]> {
    const rows = await this.repo.listDurableForPrune(ref);
    return rows.flatMap(row =>
      typeof row.versionNo === "number"
        ? [{ versionNo: row.versionNo, status: row.status, locale: row.locale }]
        : []
    );
  }

  /**
   * Name a version, or clear its name with `null`.
   *
   * The only mutation on a stored version. `get` runs first so an unknown
   * version answers not-found rather than silently updating nothing — the
   * repository's `UPDATE ... WHERE` matches no rows in that case and would
   * otherwise report success.
   */
  async setLabel(
    ref: VersionRef,
    versionNo: number,
    label: string | null,
    /**
     * Who named it. A name given is recorded in the document's history in the
     * same transaction; clearing one records nothing.
     */
    by?: { actor: RequestActor; personName?: string | null }
  ): Promise<VersionRow> {
    // Refused first when the document's collection or Single is removed from
    // code: a version's name is something recorded about the entry.
    await refuseHistoryWriteIfRemovedFromCode(ref);
    await this.get(ref, versionNo);
    await this.db.transaction(async tx => {
      // Under the document's lock, which retention's own pass waits for, the
      // version is read again: one pruned since the read above is refused
      // rather than named in history while no row takes the name.
      await lockDocument(tx, ref);
      const repo = new VersionsRepository(tx);
      const named = await repo.findByVersionNo(ref, versionNo);
      if (!named) {
        throw NextlyError.notFound({
          logContext: {
            reason: "version-pruned-while-naming",
            scopeKind: ref.scopeKind,
            scopeSlug: ref.scopeSlug,
            entryId: ref.entryId,
            versionNo,
          },
        });
      }
      await repo.updateLabel(ref, versionNo, label);
      // Collections and Singles keep a record of content events; a page's
      // history keeps none yet.
      if (
        label &&
        by &&
        (ref.scopeKind === "collection" || ref.scopeKind === "single")
      ) {
        await recordWriteEvent(
          tx,
          { adapter: this.db },
          {
            subject: {
              kind: ref.scopeKind,
              slug: ref.scopeSlug,
              id: ref.entryId,
            },
            kind: "named",
            actor: by.actor,
            personName: by.personName,
            versionNo,
            payload: { label },
            // The language of the version named, so a reader of the history
            // is shown its name only where they may read that language.
            ...(named.locale ? { parts: { locales: [named.locale] } } : {}),
          }
        );
      }
    });
    return this.get(ref, versionNo);
  }

  /**
   * The part a durable version records: its language, null for none, or
   * undefined when there is no such version. Reads no snapshot.
   */
  async partOfVersion(
    ref: VersionRef,
    versionNo: number
  ): Promise<string | null | undefined> {
    return this.repo.findPartOfVersion(ref, versionNo);
  }

  /**
   * The numbers of the versions that stay once the next save of a draft is recorded, newest first:
   * those the save's own retention leaves (`selectVersionsToPrune`), without the save's own.
   *
   * A change that waits beside what is live may be recorded after a version of the live document
   * (`recordSharedBase`). With `besideLive` both are counted, and a version that would stay only as
   * the latest published one is not, since the live document's takes its place. Whether the save
   * records it is known only as it is made, so this may leave out a version that stays, and never
   * names one that goes.
   */
  async leftByNextSave(
    ref: VersionRef,
    maxPerDoc: number | false,
    { besideLive = false }: { besideLive?: boolean } = {}
  ): Promise<number[]> {
    const rows = await this.repo.listDurableForPrune(ref);
    const newest = rows[0]?.versionNo ?? 0;
    const added = (besideLive ? [2, 1] : [1]).map(
      (after): PrunableVersion => ({
        id: "",
        versionNo: newest + after,
        status: "draft",
        locale: null,
        label: null,
        sourceVersionNo: null,
      })
    );
    const judged = besideLive
      ? rows.map((row): PrunableVersion => ({ ...row, status: "draft" }))
      : rows;
    const pinned = await versionPins.list(this.db, ref);
    const pruned = new Set(
      selectVersionsToPrune(
        [...added, ...judged],
        maxPerDoc,
        [],
        pinned.map(pin => pin.versionNo)
      )
    );
    return rows.flatMap(({ id, versionNo }) =>
      versionNo === null || pruned.has(id) ? [] : [versionNo]
    );
  }

  /** One full version, including its snapshot. */
  async get(ref: VersionRef, versionNo: number): Promise<VersionRow> {
    const row = await this.repo.findByVersionNo(ref, versionNo);
    if (!row) {
      // The public message stays generic; the document and version land in the
      // log context so an operator can trace the miss without the response
      // disclosing which documents exist.
      throw NextlyError.notFound({
        logContext: {
          reason: "version-not-found",
          scopeKind: ref.scopeKind,
          scopeSlug: ref.scopeSlug,
          entryId: ref.entryId,
          versionNo,
        },
      });
    }
    return row;
  }

  /**
   * Discard a document's pending working draft in one locale, returning the
   * number of rows removed (0 when none exists).
   *
   * The working draft is the status-less sidecar the draft/published split
   * writes for edits to a published document. Removing it reverts the editor to
   * the live published row; history is untouched, which is why this discards
   * unpublished edits rather than rewriting a version.
   */
  async deleteWorkingDraft(
    ref: VersionRef,
    locale: string | null
  ): Promise<number> {
    // Refused first when the document's collection or Single is removed from
    // code: its pending change is its own.
    await refuseHistoryWriteIfRemovedFromCode(ref);
    return this.repo.deleteWorkingDraft(ref, locale);
  }

  /**
   * Record one author's rolling recovery point for a document.
   *
   * Outside any transaction, unlike durable capture. A durable version is part
   * of the write that produced it and must land or roll back with it; a
   * recovery point describes work that has not been written at all, so there is
   * no surrounding write for it to join. That also keeps a slow snapshot from
   * holding a transaction open while somebody types.
   *
   * Rewrites the one row this author holds for this document rather than adding
   * to history, so an editing session costs a single row and durable history is
   * untouched.
   */
  async autosave(input: {
    ref: VersionRef;
    status: VersionStatus;
    snapshot: unknown;
    locale?: string | null;
    createdBy?: string | null;
  }): Promise<AutosaveWriteResult> {
    // Refused first when the document's collection or Single is removed from
    // code: a recovery point is a write to its history.
    await refuseHistoryWriteIfRemovedFromCode(input.ref);
    return this.repo.upsertAutosave(input);
  }

  /**
   * One author's current recovery point, or undefined when they have none.
   *
   * Scoped to the caller rather than the document: an autosave is unpublished,
   * unvalidated work in progress, so one author's must never be offered to
   * another. This is the only way a stored autosave can be read back --
   * history listings and version reads both exclude them by construction,
   * since a recovery point carries no version number to be addressed by.
   */
  async getAutosave(
    ref: VersionRef,
    createdBy: string | null
  ): Promise<(VersionRow & { superseded?: AutosaveSupersession }) | undefined> {
    const row = await this.repo.findAutosave(ref, createdBy);
    if (!row) return undefined;
    // Said by the server, from the counters it keeps: whether the document has
    // been written since this point began, and by whom, so an editor never
    // offers older work back as if it were current.
    const superseded = await this.repo.autosaveSupersession(row);
    return superseded === undefined ? row : { ...row, superseded };
  }
}
