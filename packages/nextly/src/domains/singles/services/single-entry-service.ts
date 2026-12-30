/**
 * Single Entry Service
 *
 * Thin facade that preserves the original SingleEntryService public API
 * while delegating to the split query and mutation services. This keeps
 * every existing caller (API routes, DI container, direct API, CLI)
 * working unchanged
 *
 * See:
 * - {@link SingleQueryService} — read operations (get, auto-create, expansion)
 * - {@link SingleMutationService} — write operations (update, hook mutation flow)
 *
 * @module domains/singles/services/single-entry-service
 * @since 1.0.0
 */

import type { DrizzleAdapter } from "@nextlyhq/adapter-drizzle";

import {
  everyLanguageOf,
  readLanguagesFor,
  withRuleLanguage,
  writeAsNamedLanguagesFor,
  writeLanguagesFor,
} from "../../../auth/access/rule-language";
import type { RBACAccessControlService } from "../../../domains/auth/services/rbac-access-control-service";
import type { RetentionRunner } from "../../../domains/retention/runner";
import { withWriteParts } from "../../../hooks/hook-language";
import type { HookRegistry } from "../../../hooks/hook-registry";
import type { CacheRevalidator } from "../../../revalidation/types";
import type { FieldGroupDataService } from "../../../services/field-groups/field-group-data-service";
import { BaseService } from "../../../shared/base-service";
import type { Logger } from "../../../shared/types";
import { movesShared } from "../../collections/services/all-locales-lifecycle";
import type { CollectionServiceResult } from "../../collections/services/collection-types";
import {
  publishCallerOf,
  publishGate,
} from "../../collections/services/publish-gate";
import {
  publishParts,
  type PublishPartsAnswer,
  type PublishPartsEngines,
  type PublishPartsRequest,
} from "../../collections/services/publish-parts";
import { publishingSave } from "../../collections/services/save-door-gate";
import type { SanitizedLocalizationConfig } from "../../i18n/config/types";
import {
  type LocalizationSource,
  localizationNow,
} from "../../i18n/localization-source";
import { settleTranslationsTogether } from "../../i18n/provenance/record-provenance";
import {
  readInFirstPublishedLanguage,
  readOfEveryLanguage,
} from "../../i18n/read-in-language";
import { resolveLocaleChain } from "../../i18n/resolve-locale";
import { releaseVisibilityFor } from "../../releases/release-visibility";
import type { WebhookFastDrainScheduler } from "../../webhooks/after-drain";
import type {
  GetSingleOptions,
  PublishAllSingleLocalesOptions,
  SingleResult,
  UpdateSingleOptions,
} from "../types";

import {
  SingleMutationService,
  type SingleFieldRewriteCall,
} from "./single-mutation-service";
import {
  SinglePublishAllService,
  type PublishAllSinglePreview,
  type PublishAllSingleResult,
  type SinglePartsOptions,
} from "./single-publish-all";
import { SingleQueryService } from "./single-query-service";
import type { SingleRegistryService } from "./single-registry-service";

// Re-export types so legacy imports from this module keep working.
export type {
  GetSingleOptions,
  PublishAllSingleLocalesOptions,
  UpdateSingleOptions,
  UserContext,
  SingleResult,
  SingleDocument,
} from "../types";

/**
 * Single Entry Service facade.
 *
 * Constructs a {@link SingleQueryService} and {@link SingleMutationService}
 * from the provided dependencies and delegates every public method. The
 * constructor signature mirrors the pre-decomposition god file so DI
 * registration and tests do not need to change.
 */
export class SingleEntryService extends BaseService {
  private readonly queryService: SingleQueryService;
  private readonly mutationService: SingleMutationService;
  private readonly publishAllService: SinglePublishAllService;

  /** The site's languages as they are now: the source may be the language registry. */
  private get localization(): SanitizedLocalizationConfig | undefined {
    return localizationNow(this.localizationSource);
  }

  constructor(
    adapter: DrizzleAdapter,
    logger: Logger,
    singleRegistryService: SingleRegistryService,
    hookRegistry: HookRegistry,
    fieldGroupDataService?: FieldGroupDataService,
    rbacAccessControlService?: RBACAccessControlService,
    // i18n: normalized localization config so a localized single resolves/writes
    // translatable fields via its companion `single_<slug>_locales` table.
    // Kept here too: every operation runs inside `withRuleLanguage` with the
    // languages it involves, so each rule it asks is told them. A read is told
    // its language and the ones it falls back to, a write the language it
    // writes, and an operation on the whole Single every language.
    private readonly localizationSource?: LocalizationSource,
    /**
     * Retention passes offered after a write, so a frequently-written single
     * trims what it fills without waiting for a scheduled drain. The shared
     * runner carries both — the webhook outbox and the audit trails — each on
     * its own window and its own gate, and decides which are configured.
     *
     * Absent only when NEITHER has anything to prune: an install with webhook
     * retention off and audit retention on still gets a runner. A construction
     * site forwarding one policy and not the other leaves that domain unpruned
     * rather than failing, so both belong here.
     */
    private readonly retentionRunner?: RetentionRunner,
    /**
     * Kicks an immediate, bounded drain after a write (via Next `after()`) so a
     * single's outbox rows are delivered without waiting for the scheduled
     * trigger. Shared with the collection write path; absent when webhooks were
     * never registered.
     */
    private readonly fastDrainScheduler?: WebhookFastDrainScheduler,
    /**
     * Resolves the cache revalidator that flushes a single write's revalidation
     * intent post-commit. Shared with the collection write path. A resolver (not
     * the instance) so it is read at flush time: this service is constructed
     * during boot, before a Next cache adapter registers, and an eager capture
     * would memoize the no-op default. Returns undefined when no adapter present.
     */
    private readonly resolveCacheRevalidator?: () =>
      | CacheRevalidator
      | undefined
  ) {
    super(adapter, logger);

    // What a due release makes visible. Built once and shared, so the cheap
    // check's memo is shared too — a cache per read would reload the earliest
    // scheduled instant on every request and lose the point of having one.
    const releaseVisibility = releaseVisibilityFor(adapter);

    this.queryService = new SingleQueryService(
      adapter,
      logger,
      singleRegistryService,
      hookRegistry,
      fieldGroupDataService,
      rbacAccessControlService,
      localizationSource,
      releaseVisibility,
      // The write's own judgement, asked when a read shows a pending change to
      // a caller who may publish and not update. Read when a read asks it,
      // after the mutation service below exists.
      args => this.mutationService.workingDraftPromotionRefused(args),
      // The judgement a publish of one language alone is refused by when its
      // change kept whole edits shared values, asked by the editor read of
      // that language so both give one answer. Read when a read asks it,
      // after the publish service below exists.
      args => this.publishAllService.wholeChangeEditsShared(args)
    );

    this.mutationService = new SingleMutationService(
      adapter,
      logger,
      singleRegistryService,
      hookRegistry,
      fieldGroupDataService,
      rbacAccessControlService,
      localizationSource
    );

    // Publishing every language is its own write path — no caller content, no
    // write locale, one status across every companion row — so it gets its own
    // service rather than a further method on the update path.
    this.publishAllService = new SinglePublishAllService(
      adapter,
      logger,
      singleRegistryService,
      fieldGroupDataService,
      rbacAccessControlService,
      localizationSource,
      // Publishing every language promotes every language's pending change,
      // and judging one before it is promoted means reading: the stored
      // snapshot in its logical shape, and the live document of the language
      // it belongs to. The read service is the one that answers both, and
      // this path is built here where it already exists.
      this.queryService,
      // A publish is an update of the Single, so it runs the Single's
      // in-transaction handlers, registered here as its other hooks are.
      hookRegistry
    );
  }

  // ============================================================
  // Read Operations → SingleQueryService
  // ============================================================

  /**
   * Get a Single document by slug.
   *
   * If the document doesn't exist, it will be auto-created with default
   * field values.
   */
  get(slug: string, options?: GetSingleOptions): Promise<SingleResult> {
    const read = (locale: string | undefined) => {
      const inLanguage = { ...options, locale };
      return withRuleLanguage(
        readLanguagesFor(
          this.localization,
          inLanguage.locale,
          inLanguage.fallbackLocale,
          inLanguage
        ),
        // The query reads what the request stands for: `locale=all` is the
        // default language with every language's values beside it.
        () => this.queryService.get(slug, readOfEveryLanguage(inLanguage))
      );
    };
    const [first, ...rest] = options?.wholeDocumentFallback
      ? (resolveLocaleChain(
          this.localization,
          options.locale,
          options.fallbackLocale
        ) ?? [])
      : [];
    if (first === undefined) return read(options?.locale);
    return readInFirstPublishedLanguage([first, ...rest], read);
  }

  // ============================================================
  // Write Operations → SingleMutationService
  // ============================================================

  /**
   * Update a Single document by slug.
   *
   * If the document doesn't exist, it will be auto-created first,
   * then updated with the provided data.
   */
  async update(
    slug: string,
    data: Record<string, unknown>,
    options?: UpdateSingleOptions
  ): Promise<SingleResult> {
    const result = await this.writeUpdate(slug, data, options);
    await this.afterWrite(result, options?.disableRevalidate === true);
    return result;
  }

  /** The write {@link update} makes, without the side effects a committed one owes. */
  private writeUpdate(
    slug: string,
    data: Record<string, unknown>,
    options?: UpdateSingleOptions
  ): Promise<SingleResult> {
    return withRuleLanguage(
      writeLanguagesFor(this.localization, options?.locale),
      () => this.mutationService.update(slug, data, options)
    );
  }

  /**
   * Rewrite one field of a Single on its live copy and on every pending draft
   * that holds it, without publishing. See the mutation service.
   *
   * @experimental
   */
  async rewriteField(
    call: SingleFieldRewriteCall
  ): ReturnType<SingleMutationService["rewriteField"]> {
    // Judged as an update in the language it writes: a translated field's
    // language, or every rule's default for a shared one.
    const result = await withRuleLanguage(
      writeLanguagesFor(this.localization, call.request.locale),
      () => this.mutationService.rewriteField(call)
    );
    // The live copy changed, so its pages revalidate and its event is
    // delivered, as an update of it does.
    await this.afterWrite(result, false);
    return result;
  }

  /**
   * Remove a Single's pending working-draft sidecar for one language.
   *
   * Deliberately without the post-write plumbing `update` and
   * `publishAllLocales` carry. Those flush cache tags and offer a retention pass
   * because they changed the LIVE document; a discard removes an unpublished
   * sidecar and leaves the live row byte-identical, so there is nothing for a
   * reader's cache to be stale about and no new version to prune.
   */
  async discardWorkingDraft(
    params: Parameters<SingleMutationService["discardWorkingDraft"]>[0]
  ): Promise<void> {
    await this.discardWorkingDraftCounted(params);
  }

  /**
   * Rebuild the record of which media items a Single uses, for
   * `nextly media reindex-usage`. Returns whether it had a document to read.
   */
  // Reached only through the DI container, which the dead-code gate cannot trace.
  // fallow-ignore-next-line unused-class-member
  async rebuildMediaUsage(
    slug: string,
    heldLanguages: readonly string[]
  ): Promise<boolean> {
    return this.mutationService.rebuildMediaUsage(slug, heldLanguages);
  }

  /**
   * The restore write's Single seam, passed through to the mutation service
   * with the key its caller handed it; see
   * `SingleMutationService.restoreSingleOnTx`. Only the restore write holds
   * the key, so the seam refuses any other caller that reaches it here.
   */
  // Reached only through the DI container, which the dead-code gate cannot trace.
  // fallow-ignore-next-line unused-class-member
  restoreSingleOnTx(
    ...args: Parameters<SingleMutationService["restoreSingleOnTx"]>
  ): ReturnType<SingleMutationService["restoreSingleOnTx"]> {
    return this.mutationService.restoreSingleOnTx(...args);
  }

  /** What a restore of this Single needs made ready before its transaction. */
  // Reached only through the DI container, which the dead-code gate cannot trace.
  // fallow-ignore-next-line unused-class-member
  prepareSingleRestore(slug: string): Promise<void> {
    return this.mutationService.prepareSingleRestore(slug);
  }

  /**
   * {@link discardWorkingDraft}, answering how many drafts it removed, counted
   * by the delete made under the Single's lock. A separate method so the
   * published `discardWorkingDraft` keeps its contract.
   */
  async discardWorkingDraftCounted(
    params: Parameters<SingleMutationService["discardWorkingDraft"]>[0]
  ): Promise<number> {
    // The draft is deleted under the language as named, so one the site no
    // longer configures is told every language, not the default.
    return withRuleLanguage(
      writeAsNamedLanguagesFor(this.localization, params.locale ?? undefined),
      () => this.mutationService.discardWorkingDraft(params)
    );
  }

  /**
   * Discard the shared changes waiting in a language's pending work, so the language can be
   * published alone. See the mutation service.
   *
   * @experimental
   */
  // Reached through the service container (`getService`), which the dead-code gate cannot trace.
  // fallow-ignore-next-line unused-class-member
  async discardSharedChanges(
    params: Parameters<SingleMutationService["discardSharedChanges"]>[0]
  ): ReturnType<SingleMutationService["discardSharedChanges"]> {
    // A write to one language's pending work: its rules see that language, as a save of it does.
    return withRuleLanguage(
      writeLanguagesFor(this.localization, params.locale ?? undefined),
      () => this.mutationService.discardSharedChanges(params)
    );
  }

  /**
   * Bring a language's pending change up to date with the shared values
   * someone else published since it began. See the mutation service.
   *
   * @experimental
   */
  async takeLiveSharedValues(
    params: Parameters<SingleMutationService["takeLiveSharedValues"]>[0]
  ): ReturnType<SingleMutationService["takeLiveSharedValues"]> {
    // A write to one language's change: its rules see that language, as a
    // save of it does.
    return withRuleLanguage(
      writeLanguagesFor(this.localization, params.locale ?? undefined),
      () => this.mutationService.takeLiveSharedValues(params)
    );
  }

  /**
   * What a release's publish of this Single would be refused with by
   * validation, judged without writing. See the mutation service.
   */
  async releasePublishIssues(
    params: Parameters<SingleMutationService["releasePublishIssues"]>[0]
  ): ReturnType<SingleMutationService["releasePublishIssues"]> {
    return withRuleLanguage(everyLanguageOf(this.localization), () =>
      this.mutationService.releasePublishIssues(params)
    );
  }

  /**
   * The Single's document as a release would put it live, never creating its
   * row. See the mutation service.
   */
  async releaseGoingLiveDocument(
    params: Parameters<SingleMutationService["releaseGoingLiveDocument"]>[0]
  ): ReturnType<SingleMutationService["releaseGoingLiveDocument"]> {
    return this.mutationService.releaseGoingLiveDocument(params);
  }

  /**
   * The languages whose unreleased work a release's document-wide write of
   * this Single would be refused over. See the mutation service.
   */
  async releaseHeldDraftLocales(
    params: Parameters<SingleMutationService["releaseHeldDraftLocales"]>[0]
  ): ReturnType<SingleMutationService["releaseHeldDraftLocales"]> {
    return withRuleLanguage(everyLanguageOf(this.localization), () =>
      this.mutationService.releaseHeldDraftLocales(params)
    );
  }

  /**
   * Publish every language of a Single at once.
   *
   * The main row's status and every companion `_status` move in one
   * transaction, so the document is never observable half-live. Carries the
   * same post-write plumbing as an update, because it is the same kind of
   * event: a committed content write with an outbox record and a cache tag.
   */
  async publishAllLocales(
    slug: string,
    options?: PublishAllSingleLocalesOptions
  ): Promise<SingleResult<PublishAllSingleResult>> {
    // Its hooks are told whether it moves the shared part, by the rule a
    // collection's publish of every language follows: a Single's chooses no
    // parts, so it moves the shared part with every language.
    const result = await withRuleLanguage(
      everyLanguageOf(this.localization),
      () =>
        withWriteParts({ shared: movesShared(undefined) }, () =>
          // Every language it puts live, and each held draft it promotes, is settled in one
          // pass for the translators once it commits, rather than one pass per language.
          settleTranslationsTogether(() =>
            this.publishAllService.publishAllLocales(slug, options)
          )
        )
    );
    await this.afterWrite(result, options?.disableRevalidate === true);
    return result;
  }

  /**
   * What publishing every language of a Single would do, language by
   * language, without doing it. Asked in every language, as the publish is,
   * and writing nothing, so it owes none of a write's side effects.
   */
  previewPublishAllLocales(
    slug: string,
    options?: PublishAllSingleLocalesOptions
  ): Promise<SingleResult<PublishAllSinglePreview>> {
    return withRuleLanguage(everyLanguageOf(this.localization), () =>
      this.publishAllService.previewPublishAllLocales(slug, options)
    );
  }

  /**
   * Publish or unpublish the parts of a Single the request chooses: some of its languages, or
   * every one, and its shared part, or say what doing so would do. The Single's counterpart of a
   * collection entry's publish of chosen parts, carried out by the same service and answered in
   * the same shape. A publish asks the publish gate under the Single's row lock.
   *
   * @experimental
   */
  async publishParts(
    params: PublishAllSingleLocalesOptions & {
      slug: string;
      /** A publish made without review, and why; handed to the publish gate. */
      withoutReview?: { reason: string };
    },
    request: PublishPartsRequest
  ): Promise<SingleResult<PublishPartsAnswer>> {
    const { slug, withoutReview, ...options } = params;
    // The document's id, which the answer and the gate name; a Single with none ends here.
    const document = await this.publishAllService.documentIdOf(slug);
    if ("result" in document) return document.result;
    // Asked in every language, as a publish of every language is; each part's own rule is then
    // asked in its own language.
    const everyLanguage = everyLanguageOf(this.localization);
    const engines = {
      reads: ask =>
        withRuleLanguage(everyLanguage, async () => {
          const read = await this.publishAllService.publishPartsReads(
            slug,
            options,
            { action: request.direction, ...ask }
          );
          return "state" in read ? read : asServiceResult(read);
        }),
      standing: () =>
        this.publishAllService.documentStanding(slug, document.id),
      gate: publishGate(),
      collection: slug,
      scopeKind: "single",
      caller: publishCallerOf(options),
      // Who moves the parts and whether without review, for the gate beside the caller.
      ...(options.actor === undefined ? {} : { actor: options.actor }),
      ...(withoutReview === undefined ? {} : { withoutReview }),
      // The side effects it owes are run once, with any other move's, below.
      save: async locale =>
        asServiceResult(
          await this.writeUpdate(
            slug,
            publishingSave(options.data, withoutReview),
            { ...options, ...(locale && { locale }) }
          )
        ),
      move: async (direction, parts, describe) => {
        // The parts it moves, and a publish without review told to the gate under the lock.
        const moveOptions: SinglePartsOptions = {
          ...options,
          partsMove: parts === undefined ? {} : { parts },
          ...(withoutReview === undefined ? {} : { withoutReview }),
        };
        if (describe) {
          return asServiceResult(
            await withRuleLanguage(everyLanguage, () =>
              this.publishAllService.previewPublishAllLocales(slug, moveOptions)
            )
          );
        }
        if (direction === "publish") {
          return asServiceResult(
            await withRuleLanguage(everyLanguage, () =>
              // Settled in one pass for the translators, as a publish of every language is.
              settleTranslationsTogether(() =>
                this.publishAllService.publishAllLocales(slug, moveOptions)
              )
            )
          );
        }
        // Asked of the languages it takes down: every one, or the chosen ones.
        return asServiceResult(
          await withRuleLanguage(
            parts === undefined
              ? everyLanguage
              : { locales: [...parts.locales] },
            () => this.publishAllService.unpublishParts(slug, moveOptions)
          )
        );
      },
    } satisfies PublishPartsEngines;
    const result = asPartsResult(
      await publishParts(document.id, request, engines)
    );
    // A committed move owes what every committed Single write owes: its cache tag flushed, a
    // retention pass, and the fast drain where it recorded an event.
    await this.afterWrite(result, options.disableRevalidate === true);
    return result;
  }

  /**
   * The side effects every committed Single write owes, whatever produced it.
   *
   * Cache revalidation AND the opportunistic retention pass both follow the
   * CONTENT write, not the webhook event: a committed write (even one that opts
   * out of recording) must still bust its ISR tags, and — since the write path
   * is the only prune trigger for installs with no webhook drain — must still
   * offer a retention pass. Keyed off the explicit `committed` flag, set the
   * moment a row is written independent of the opt-outs, so a Single with BOTH
   * `webhooks: false` and `revalidate: { disable: true }` whose post-commit hook
   * then throws (reporting `success:false`, no event, no intent) is still
   * covered. NOT keyed off `success`, which a no-op also reports.
   */
  private async afterWrite(
    result: SingleResult<unknown>,
    disableRevalidate: boolean
  ): Promise<void> {
    // A write inside an enclosing SQLite transaction is a savepoint it can
    // still undo, so all of this waits for that commit there.
    await this.afterCommit(() =>
      this.runPostWriteEffects(result, disableRevalidate)
    );
  }

  /** The post-write side effects {@link afterWrite} runs once durable. */
  private async runPostWriteEffects(
    result: SingleResult<unknown>,
    disableRevalidate: boolean
  ): Promise<void> {
    if (
      result.committed === true ||
      result.eventRecorded === true ||
      result.revalidationIntent != null
    ) {
      // The per-operation escape hatch skips cache revalidation (a CLI / seed /
      // bulk-import write); the retention pass still runs.
      if (!disableRevalidate) {
        await this.flushRevalidation(result);
      }
      await this.retentionRunner?.maybeRun(
        SingleEntryService.WRITE_PATH_PRUNE_BATCHES
      );
    }
    // The fast drain, by contrast, only matters when an outbox event was
    // actually recorded. A successful opted-out write (`webhooks: false`)
    // records nothing, so scheduling it would only drain unrelated pending
    // events — gate strictly on `eventRecorded`.
    if (result.eventRecorded === true) {
      this.fastDrainScheduler?.offer();
    }
  }

  /**
   * Flush a committed single write's cache-revalidation intent through the
   * registered revalidator (a no-op when no cache adapter is present). Awaited so
   * an async revalidator is not left detached; absorbs its own failure so
   * revalidation never turns a committed write into an error.
   */
  private async flushRevalidation(
    result: SingleResult<unknown>
  ): Promise<void> {
    if (!result.revalidationIntent) return;
    // Resolve at flush time so a Next cache adapter registered after this
    // service was constructed (at request time, well after boot) is honored.
    const revalidator = this.resolveCacheRevalidator?.();
    if (!revalidator) return;
    try {
      await revalidator.flush([result.revalidationIntent]);
    } catch (error) {
      this.logger.error("Cache revalidation failed after a write", { error });
    }
  }

  /** Retention batches to attempt per write, matching the collection path. */
  private static readonly WRITE_PATH_PRUNE_BATCHES = 2;
}

/** One validation issue as a result carries it, or as its error's public data lists it. */
interface ResultIssue {
  path: string;
  code?: string;
  message: string;
}

/** The issues a validation error's public data lists, read defensively. */
function issuesOf(publicData: unknown): ResultIssue[] {
  if (typeof publicData !== "object" || publicData === null) return [];
  const { errors } = publicData as { errors?: unknown };
  if (!Array.isArray(errors)) return [];
  return errors.flatMap((issue: unknown): ResultIssue[] => {
    if (typeof issue !== "object" || issue === null) return [];
    const { path, code, message } = issue as Record<string, unknown>;
    return typeof path === "string" && typeof message === "string"
      ? [{ path, message, ...(typeof code === "string" ? { code } : {}) }]
      : [];
  });
}

/**
 * A Single's result as the publish of chosen parts reads its engines' answers: the same fields,
 * a message always present, and each issue named by its path rather than its field.
 */
function asServiceResult(
  result: SingleResult<unknown>
): CollectionServiceResult {
  const { errors, message, data, ...rest } = result;
  return {
    ...rest,
    message: message ?? "",
    data: data ?? null,
    ...(errors === undefined
      ? {}
      : {
          errors: errors.map(issue => ({
            path: issue.field ?? "",
            code: issue.code ?? "INVALID",
            message: issue.message,
          })),
        }),
  };
}

/** Whether `data` is a publish of chosen parts' answer, as a successful request carries it. */
function isPartsAnswer(data: unknown): data is PublishPartsAnswer {
  return (
    typeof data === "object" &&
    data !== null &&
    "languages" in data &&
    "shared" in data
  );
}

/**
 * The answer of a publish of chosen parts as a Single's result: the same fields, with each
 * refused part as a field issue, as every Single result names them.
 */
function asPartsResult(
  result: CollectionServiceResult
): SingleResult<PublishPartsAnswer> {
  const { errors, data, ...rest } = result;
  const issues: ResultIssue[] = errors ?? issuesOf(result.publicData);
  return {
    ...rest,
    ...(isPartsAnswer(data) ? { data } : {}),
    ...(issues.length === 0
      ? {}
      : {
          errors: issues.map(issue => ({
            field: issue.path,
            ...(issue.code === undefined ? {} : { code: issue.code }),
            message: issue.message,
          })),
        }),
  };
}
