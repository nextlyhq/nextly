/**
 * Core's AI service: run a task, stream a task's text, embed text, report
 * status, and check who may start a bulk job.
 *
 * Holds no provider code, model names or keys. It answers the questions core
 * owns (is AI here, may this person use it on this content, does the task's
 * role have a model) and hands the rest to the package that provides the "ai"
 * capability. Every run that core admits or refuses ends in one usage event.
 *
 * Built over its dependencies so its decisions are tested without a database;
 * {@link aiService} wires the real ones.
 *
 * @module domains/ai/ai-service
 */
import { z } from "zod";

import {
  type AuthenticatedScope,
  keyAuthorityLapsesAtWallClock,
} from "../../auth/authenticated-scope";
import type { AuthContext } from "../../auth/middleware";
import { accountIsActive } from "../../auth/session/session-standing";
import { getService } from "../../di/service-access";
import { NextlyError } from "../../errors/nextly-error";
import {
  asTaskPerson,
  createAITaskContext,
  type AITaskRunDeclaration,
  type AITaskSinglesSource,
} from "../../plugins/ai-tasks/registry";
import type {
  AITaskClaims,
  AITaskContentReader,
  AITaskPerson,
} from "../../plugins/ai-tasks/types";
import { pluginRouteScope } from "../../plugins/routes/route-caller";
import type {
  PluginCollectionService,
  ServiceOpts,
} from "../../plugins/service-opts";
import { consoleLogger } from "../../shared/types";
import type { AuthUserId } from "../../types/auth";
import type { ApiKeyStanding } from "../auth/services/api-key-service";
import { appLocalization } from "../i18n/configured-locales";
import { detachedSnapshot } from "../widgets/detached-snapshot";

import {
  AI_FIELDS_LEFT_OUT_MAX,
  AI_MODEL_ROLES,
  AI_LOCK_OFF,
  AI_LOCK_VARIABLE,
  type AIAgent,
  type AIModelRole,
  type AINotConfiguredReason,
  type AIPermissionKey,
  type AIPermissionRef,
  type AIProvider,
  type AIProviderRunRequest,
  type AIProviderStream,
  type AIRunContentReader,
  type AIRunDraftSaved,
  type AIRunResult,
  type AIRunStartedBy,
  type AIRunTarget,
  type AIRunUsage,
  type AISaveWithin,
  type AIStatus,
  type AITaskRef,
  type AITaskStatus,
  type AIUsageEvent,
} from "./ai-contract";
import type { AdmittedDraft } from "./ai-run-drafts";
import type { AdmittedSuggestion, SuggestedFrom } from "./ai-run-suggestions";
// How a run started, kept in a file of its own: attribution only, never
// authority, decided in that one place.
import {
  askedOfRun,
  checkRunBounds,
  type AIRunBounds,
  type AIRunFreshness,
} from "./run-asked";
import { runAttribution, type RunAttribution } from "./run-attribution";

/**
 * Who a call is made as: the checked caller, or `null` for trusted server
 * code, which every check lets through.
 */
export type AICaller = AuthContext | null;

/** What the service reads from the rest of core. */
export interface AIServiceDeps {
  /** The started "ai" provider, or undefined when none provides it. */
  provider(): AIProvider | undefined;
  /** Whether the site's environment turns AI off. */
  turnedOff(): boolean;
  /**
   * The plugins the boot kept quiet while AI is turned off, by name, as it
   * recorded them: read, never judged again here.
   */
  quietPlugins(): readonly string[];
  /** The registered tasks. */
  tasks(): readonly AITaskRef[];
  /** Whether the caller holds one permission, judged on the grant alone. */
  holds(
    caller: AuthContext,
    permission: { action: string; resource: string }
  ): Promise<boolean>;
  /**
   * Refuse a caller who lacks one permission, judged as {@link holds} judges
   * it, with core's own refusal: worded for a person ("You can't use AI.")
   * and recorded as every refusal is. Resolves when they hold it.
   */
  requirePermission(
    caller: AuthContext,
    permission: { action: string; resource: string }
  ): Promise<void>;
  /**
   * Refuse, as the content routes refuse, a caller who may not `action` the
   * target; resolves when they may.
   */
  authorizeTarget(
    caller: AuthContext,
    action: "read" | "update",
    target: AIRunTarget
  ): Promise<void>;
  /**
   * {@link authorizeTarget}'s answer as yes or no, for the status: the same
   * decision, asked without answering anybody with a refusal.
   */
  mayTarget(
    caller: AuthContext,
    action: "read" | "update",
    target: AIRunTarget
  ): Promise<boolean>;
  /** Tell the usage listeners about one run. */
  emit(event: AIUsageEvent): Promise<void>;
  now(): Date;
  /**
   * A registered task's declaration, read once per run: its shapes check the
   * run at this boundary (its input before the provider is asked, the
   * provider's output before it is handed back), and the provider is handed
   * the description of it the start made. Undefined for a task with no
   * declaration.
   */
  declaration?(task: AITaskRef): AITaskRunDeclaration | undefined;
  /**
   * What a run's reader reads through, asked once per run. Absent where
   * nothing can read, and the run's request then carries no reader.
   */
  contentSources?(): AIRunContentSources;
  /**
   * Judges the place a run keeps its result as a draft in, made as `caller`,
   * before the provider is asked. Absent, such a run is refused.
   */
  admitDraft?(
    caller: ServiceOpts,
    target: AIRunTarget | null
  ): Promise<AdmittedDraft>;
  /**
   * Judges, the same way, the place a task proposes its result beside: one that reads the fields
   * `reads`, run with `input`.
   */
  admitSuggestion?(
    caller: ServiceOpts,
    target: AIRunTarget | null,
    from: SuggestedFrom
  ): Promise<AdmittedSuggestion>;
  /**
   * Where a run asks again whether its caller still stands, before each read
   * and each model call. Absent, the process's own: the key service and the
   * account standing sessions read, which is what a run must ask; a test
   * hands its own.
   */
  callerStanding?: AICallerStanding;
}

/**
 * @experimental Where a run asks again whether the caller it captured still
 * stands: the answers authentication would give the same caller now.
 */
export interface AICallerStanding {
  /** The key's standing now, by its id, as authentication would judge it. */
  keyStanding(keyId: string): Promise<ApiKeyStanding>;
  /** Whether the person's account is active, read as sessions read it. */
  accountIsActive(userId: string): Promise<boolean>;
}

/**
 * The process's own answers: the key service's lookup by id, which judges a
 * key as authentication does, and the account-standing cache sessions and
 * keys are judged through, so a run's caller is cached no longer than a
 * request's would be. A process with no services registered fails the
 * lookup, and the run is refused.
 */
const LIVE_CALLER_STANDING: AICallerStanding = {
  keyStanding: keyId => getService("apiKeyService").keyStandingById(keyId),
  accountIsActive,
};

/**
 * Why a captured caller no longer stands, for the run's record. The caller is
 * told none of it: every cause is answered alike.
 */
type AICallerRefusal =
  | "key-revoked"
  | "key-expired"
  | "key-changed"
  | "account-inactive"
  | "ai-access-off"
  | "standing-unreadable";

/** A key's refusal by authentication, as a run records it. */
const KEY_REFUSAL: Readonly<
  Record<Exclude<ApiKeyStanding["verdict"], "active">, AICallerRefusal>
> = {
  revoked: "key-revoked",
  // A key whose row is gone (its creator's account deleted with it) stands
  // no more than a revoked one.
  unknown: "key-revoked",
  expired: "key-expired",
  "creator-inactive": "account-inactive",
  // A key marked as an agent's, while AI access is Off.
  "ai-access-off": "ai-access-off",
};

/** The same values, each counted once, in any order. */
function sameSet(left: readonly string[], right: readonly string[]): boolean {
  const a = [...new Set(left)].sort();
  const b = [...new Set(right)].sort();
  return a.length === b.length && a.every((value, i) => value === b[i]);
}

/** A grant's identity: its slug with the action and resource it grants. */
const grantIdentity = (grant: {
  slug: string;
  action: string;
  resource: string;
}): string => JSON.stringify([grant.slug, grant.action, grant.resource]);

/**
 * Whether the key acts now with exactly the authority the caller captured:
 * the same creator, the same roles and the same grants. Any difference,
 * narrower or wider, is a change, since the run would otherwise go on with
 * an authority the key no longer has, or one it never had when the caller
 * was captured. A caller captured with slugs alone is compared on the slugs.
 */
function keyUnchanged(
  caller: AuthContext,
  now: Extract<ApiKeyStanding, { verdict: "active" }>
): boolean {
  if (now.userId !== caller.userId) return false;
  if (!sameSet(caller.roles, now.roles)) return false;
  return caller.grants === undefined
    ? sameSet(
        caller.permissions,
        now.grants.map(grant => grant.slug)
      )
    : sameSet(caller.grants.map(grantIdentity), now.grants.map(grantIdentity));
}

/** Why `caller` no longer stands, or undefined while they do. */
async function whyCallerFell(
  caller: AuthContext,
  standing: AICallerStanding
): Promise<AICallerRefusal | undefined> {
  if (caller.authMethod !== "api-key") {
    return (await standing.accountIsActive(caller.userId))
      ? undefined
      : "account-inactive";
  }
  // A key caller that names no key (a Direct API scope, which carries no
  // id) can't be looked up, and an authority nobody can ask about is not
  // carried on.
  if (caller.apiKeyId === undefined) return "standing-unreadable";
  const now = await standing.keyStanding(caller.apiKeyId);
  if (now.verdict !== "active") return KEY_REFUSAL[now.verdict];
  return keyUnchanged(caller, now) ? undefined : "key-changed";
}

/**
 * Ask again whether a run's captured caller stands as authentication would
 * judge them now, and refuse when they don't or when it can't be told.
 *
 * Refused with authentication's own answer, the same whatever the cause, so
 * the caller (and a provider passing the refusal on) learns nothing of a key,
 * a person or why; the cause, the person and the key go in the log context,
 * for the run's record.
 */
async function recheckCaller(
  caller: AuthContext,
  standing: AICallerStanding
): Promise<void> {
  let cause: AICallerRefusal | undefined;
  try {
    cause = await whyCallerFell(caller, standing);
  } catch {
    cause = "standing-unreadable";
  }
  if (cause === undefined) return;
  throw NextlyError.authRequired({
    logContext: {
      reason: "ai-run-caller-no-longer-stands",
      cause,
      userId: caller.userId,
      ...(caller.apiKeyId === undefined ? {} : { apiKeyId: caller.apiKeyId }),
    },
  });
}

/**
 * What a run's reader reads through: the collection service a plugin is
 * handed, and the Singles service, so a run's reads are judged by the gate
 * every plugin read is.
 */
export interface AIRunContentSources {
  content: PluginCollectionService;
  singles: AITaskSinglesSource;
}

/** A task named by its owner and name. */
export interface AITaskName {
  owner: string;
  name: string;
}

/** What a run or a stream is asked to do. */
export interface AIRunArgs extends AIRunFreshness, AIRunBounds {
  task: AITaskName;
  input: unknown;
  target?: AIRunTarget | null;
  agent?: AIAgent | null;
  /**
   * @experimental How the caller says the run started. A claim, kept only
   * where core can stand behind it ({@link runAttribution}): an agent's run
   * is recorded as `"agent"` whatever is claimed, and a claim core can't
   * verify as `"api"`. None is `"api"`.
   *
   * Attribution only, never authority: core decides no permission, budget,
   * limit or anything else on it.
   */
  startedBy?: AIRunStartedBy;
  /**
   * @experimental The bulk job the run belongs to: given only with
   * `startedBy: "bulk"`, and 1 to 64 letters, digits, underscores or
   * hyphens. Refused otherwise.
   *
   * Attribution only, never authority: core decides nothing on it.
   */
  jobId?: string | null;
}

/** What an embedding is asked to do. */
export interface AIEmbedArgs {
  texts: readonly string[];
  agent?: AIAgent | null;
}

/** @experimental A finished run: the task's checked output and its usage. */
export interface AIRunOutput {
  output: unknown;
  usage: AIRunUsage;
  /** What was kept as a draft, for a task whose result goes to one. */
  draft?: AIRunDraftSaved;
  /** The suggestion that was kept, for a task whose result goes to one. */
  suggestion?: { readonly id: string };
}

/** @experimental Embedded text, one vector per text, and the usage. */
export interface AIEmbedOutput {
  vectors: number[][];
  usage: AIRunUsage;
}

/** What core's AI service offers. */
export interface AIService {
  /**
   * Whether AI is configured and what the caller may do with it. Given a
   * target, each task's availability also asks what its run would: may the
   * caller read the target, and edit it where the task writes its result.
   */
  status(
    caller: AICaller,
    options?: { target?: AIRunTarget }
  ): Promise<AIStatus>;
  run(caller: AICaller, args: AIRunArgs): Promise<AIRunOutput>;
  stream(caller: AICaller, args: AIRunArgs): Promise<AsyncIterable<string>>;
  embed(caller: AICaller, args: AIEmbedArgs): Promise<AIEmbedOutput>;
  /** Refuse a caller who may not start, cancel or resume a bulk job. */
  checkBulkJob(caller: AICaller): Promise<void>;
  /**
   * @experimental Refuse a caller who doesn't stand as authentication would
   * judge them now: the check a run's reads and `recheckCaller` ask. For a
   * key caller, its key by its id must be active, made by the same person,
   * and act with exactly the roles and grants the caller carries. Asked
   * where a caller is put together rather than authenticated, as the Direct
   * API's from a key scope and the key's id, before a run is made as them.
   */
  confirmCaller(caller: AuthContext): Promise<void>;
}

const NO_USAGE: AIRunUsage = {
  model: null,
  tokensIn: 0,
  tokensOut: 0,
  estimatedCostMicroUsd: null,
};

/** Every role, none with a model: the answer while AI is not configured. */
function noRoles(): Record<AIModelRole, boolean> {
  return Object.fromEntries(
    AI_MODEL_ROLES.map(role => [role, false])
  ) as Record<AIModelRole, boolean>;
}

/**
 * The refusal while AI is not configured. Names what to do, since waiting
 * will not change it.
 */
function notConfiguredError(reason: AINotConfiguredReason): NextlyError {
  return NextlyError.serviceUnavailable({
    publicMessage:
      reason === "turned-off"
        ? `AI is turned off for this site, by ${AI_LOCK_VARIABLE}=${AI_LOCK_OFF} where it is deployed or ai: "${AI_LOCK_OFF}" in its Nextly config. Nothing in the admin turns it back on; AI's settings are kept.`
        : "AI isn't set up on this site. Add @nextlyhq/plugin-ai to the plugins in your Nextly config.",
    logContext: { reason: `ai-${reason}` },
  });
}

/** The refusal for a task whose role has no model. */
function noModelError(task: AITaskRef): NextlyError {
  return NextlyError.serviceUnavailable({
    publicMessage: `The AI task "${task.owner}/${task.name}" needs a model for the "${task.role}" role, and none is set. Choose one in the AI settings.`,
    logContext: { reason: "ai-no-model-for-role", role: task.role },
  });
}

/**
 * What a provider reports it used, read at the boundary: counts are whole
 * and never negative, and the cost is whole millionths of a dollar, so one
 * faulty answer cannot corrupt what listeners sum.
 */
const usageSchema = z
  .object({
    model: z.string().max(200).nullable(),
    tokensIn: z.number().int().nonnegative(),
    tokensOut: z.number().int().nonnegative(),
    estimatedCostMicroUsd: z.number().int().nonnegative().nullable(),
    // A count alone: an object keeps only the keys it declares, so field
    // names or values a provider reports beside it never reach a listener.
    // Unlike the tokens and the cost, a bad count is dropped rather than
    // failing the run: it is a note about the request, and refusing it would
    // lose what the run was paid for. Logged without the value, which might
    // be the very names it must not carry.
    fieldsLeftOut: z
      .number()
      .int()
      .nonnegative()
      .max(AI_FIELDS_LEFT_OUT_MAX)
      // -0 passes the checks above; listeners summing or comparing counts
      // should see a plain 0.
      .transform(count => (count === 0 ? 0 : count))
      .optional()
      .catch(() => {
        consoleLogger.warn(
          "An AI provider reported a count of fields left out that isn't a whole number in range; it was dropped.",
          { reason: "ai-usage-fields-left-out-unreadable" }
        );
        return undefined;
      }),
  })
  // A dropped count leaves no `fieldsLeftOut: undefined` behind, so the
  // usage and its event read the same as when none was reported.
  .transform(({ fieldsLeftOut, ...usage }) =>
    fieldsLeftOut === undefined ? usage : { ...usage, fieldsLeftOut }
  );

/** The provider's status: for each role it names, whether it has a model. */
const providerStatusSchema = z.object({
  roles: z.record(z.string(), z.boolean()),
});

/** A finished run's answer: the output, checked by the task's own shape later, and its usage. */
const runOutcomeSchema = z.object({
  output: z.unknown(),
  usage: usageSchema,
  suggestionId: z.string().min(1).max(64).optional(),
});

/** A probe's answer: whether a saved answer exists, and nothing else. */
const probeAnswerSchema = z.object({ cached: z.boolean() }).strict();

/** An embedding's answer: one vector of numbers per text, and its usage. */
const embedOutcomeSchema = z.object({
  vectors: z.array(z.array(z.number())),
  usage: usageSchema,
});

/** The refusal for a provider answer that does not have the contract's shape. */
function unreadableAnswer(issues: unknown): NextlyError {
  return NextlyError.externalService({
    publicMessage:
      "The AI provider's answer could not be read, so the run was stopped.",
    logContext: { reason: "ai-provider-answer-unreadable", issues },
  });
}

/**
 * One step of a provider's stream, checked: an iterator result whose text,
 * while the stream has not ended, is a string.
 */
function readStep(step: unknown): IteratorResult<string> {
  if (typeof step === "object" && step !== null) {
    const { done, value } = step as { done?: unknown; value?: unknown };
    if (done === true) return { done: true, value: undefined };
    if ((done === false || done === undefined) && typeof value === "string") {
      return { done: false, value };
    }
  }
  throw unreadableAnswer([{ message: "a stream step that is not text" }]);
}

/**
 * A provider's stream, checked for what core reads from it: text it can
 * iterate, and a usage it can wait for. Both are read later, so only their
 * kind is checked here; the usage is parsed when it settles.
 */
function readStream(answer: unknown): AIProviderStream {
  const candidate = answer as Partial<Record<"text" | "usage", unknown>> | null;
  const text = candidate?.text as
    | { [Symbol.asyncIterator]?: unknown }
    | null
    | undefined;
  const usage = candidate?.usage as { then?: unknown } | null | undefined;
  if (
    typeof text?.[Symbol.asyncIterator] !== "function" ||
    typeof usage?.then !== "function"
  ) {
    throw unreadableAnswer([{ message: "not a stream with text and usage" }]);
  }
  return answer as AIProviderStream;
}

/** A provider's answer, parsed with `schema`, or the refusal for it. */
function readAnswer<T>(schema: z.ZodType<T>, answer: unknown): T {
  const parsed = schema.safeParse(answer);
  if (!parsed.success) throw unreadableAnswer(parsed.error.issues);
  return parsed.data;
}

/**
 * A provider's answer read with a task's own output shape, which a plugin
 * wrote and may refine or transform asynchronously: parsed on zod's async
 * path, which also runs a synchronous shape.
 *
 * Handed back inside a wrapper: an answer a loose shape lets a `then`
 * through on would otherwise be taken for a promise when this one settles,
 * and its `then` called.
 */
async function readTaskAnswer(
  shape: z.ZodType,
  answer: unknown
): Promise<{ value: unknown }> {
  const parsed = await shape.safeParseAsync(answer);
  if (!parsed.success) throw unreadableAnswer(parsed.error.issues);
  return { value: parsed.data };
}

/**
 * What an admission learned besides its answer: whether it failed because
 * the provider did (its status could not be read), which ends the run as
 * failed, not refused.
 */
interface Admission {
  providerFailed: boolean;
}

/** A permission as stored and as the rules spell it: `use-ai`. */
function slugOf(permission: AIPermissionRef | undefined): string | undefined {
  return permission === undefined
    ? undefined
    : `${permission.action}-${permission.resource}`;
}

/** The errors that are core's own answers to an admission, not failures. */
const REFUSAL_CODES = new Set([
  "INVALID_INPUT",
  // A run's attribution core refuses (`runAttribution`).
  "VALIDATION_ERROR",
  "FORBIDDEN",
  "NOT_FOUND",
  "AUTH_REQUIRED",
  "SERVICE_UNAVAILABLE",
]);

/**
 * How an admission that threw ended the run: refused when core's checks
 * answered no, failed when the provider failed or a check could not be
 * answered at all (a database that is down is not a refusal).
 */
function admissionResult(admission: Admission, error: unknown): AIRunResult {
  if (admission.providerFailed) return "failed";
  return NextlyError.is(error) && REFUSAL_CODES.has(error.code)
    ? "refused"
    : "failed";
}

/**
 * A run's arguments with its own copy of the target, taken once: the target
 * the checks admit is then the one the provider is handed, whatever the
 * caller does to its object while the run is admitted.
 */
function fixedArgs(args: AIRunArgs): AIRunArgs {
  const target =
    args.target === undefined || args.target === null
      ? null
      : Object.freeze({ ...args.target });
  return { ...args, target };
}

/** Refuse a run in any language but the site's default one, before anything is asked of a provider. */
function refuseOtherLanguage(target: AIRunTarget | null): void {
  const locale = target?.locale;
  if (locale === undefined || locale === appLocalization()?.defaultLocale) {
    return;
  }
  throw NextlyError.invalidInput({
    message:
      "An AI task runs in the site's default language only. Nothing was sent to a model.",
    logContext: { reason: "ai-run-other-language", locale },
  });
}

/**
 * An admitted run: its provider, its task, the task's declaration (read once,
 * so the answer is checked against the shapes the input was, and the
 * provider is told of the same task), and the input the provider is handed,
 * parsed by the task's input shape when it declares one.
 */
interface AdmittedTask {
  provider: AIProvider;
  task: AITaskRef;
  shapes: AITaskRunDeclaration | undefined;
  input: unknown;
  /** How the run started, as core derived it from the caller and the claim. */
  attribution: RunAttribution;
  /** Where it keeps its result, for a task whose result is a draft. */
  draft?: AdmittedDraft;
  /** Where it proposes its result, for a task whose result is a suggestion. */
  suggestion?: AdmittedSuggestion;
}

/**
 * The caller a run reads as, taken once, when the run is asked for: the
 * person, the API key's own scope when the run came on one, and the claims
 * their token carried. Taken from the caller the run was handed, never from
 * a request around it, so a run with no request (a job, a retry) that is
 * handed the caller captured when it was first asked for reads as that
 * caller, and no wider; and a copy, so the caller object changed while the
 * run is admitted changes nothing it reads.
 */
interface AskedCaller {
  person: AITaskPerson;
  scope: AuthenticatedScope | null;
  claims: AITaskClaims;
  /** The capture itself, which the run asks again about before each read. */
  captured: AuthContext;
}

/**
 * @experimental The caller as a run captures it, and as a job keeps it to run
 * later as them: a copy, its grants copied and frozen one by one, its claims
 * deep-copied and frozen, and a key's super-admin authority bound by the
 * wall-clock time it lapses at, worked out once, here
 * (`keyHoldsSuperAdminUntil`). A standing's stamp is this process's clock,
 * which means nothing in another, so a caller kept and replayed later, after
 * a restart included, never holds the authority past that time; within this
 * process the stamp still bounds it too, whatever the wall clock is set to.
 * A key caller with no stamp, as a Direct API call's has none, holds none.
 *
 * A replay reads with what was captured: the key's grants as they were, and
 * the person by their id. Before each of its reads and model calls the run
 * asks again whether that caller still stands (the key by its id: not
 * revoked, expired or changed; the account active), and is refused once
 * they don't.
 */
export function captureAICaller(caller: AuthContext): AuthContext {
  const {
    keyHoldsSuperAdmin: held,
    keyHoldsSuperAdminUntil: _until,
    ...rest
  } = caller;
  const lapses = keyAuthorityLapsesAtWallClock(caller);
  return {
    ...rest,
    permissions: [...caller.permissions],
    roles: [...caller.roles],
    ...(caller.grants === undefined
      ? {}
      : {
          grants: caller.grants.map(grant =>
            Object.freeze({
              slug: grant.slug,
              action: grant.action,
              resource: grant.resource,
            })
          ),
        }),
    // A deep, frozen copy, so claims changed after the capture change
    // nothing it holds.
    ...(caller.claims === undefined
      ? {}
      : {
          claims: detachedSnapshot(caller.claims, () => {
            // A token's claims are JSON, so this cannot fail; were it to, the
            // run is refused rather than read without them.
            throw NextlyError.internal({
              logContext: { reason: "ai-run-claims-uncopyable" },
            });
          }),
        }),
    // Said only where authentication said it, yes or no, as a scope reads it.
    ...(held === undefined ? {} : { keyHoldsSuperAdmin: lapses !== undefined }),
    ...(lapses === undefined ? {} : { keyHoldsSuperAdminUntil: lapses }),
  };
}

/** The caller `caller` reads as, or null for trusted code, which reads nothing. */
function askedCaller(given: AICaller): AskedCaller | null {
  if (given === null) return null;
  const caller = captureAICaller(given);
  return {
    // The identity as a plugin route hands its person on.
    person: {
      id: caller.userId as AuthUserId,
      email: caller.userEmail ?? "",
      name: caller.userName ?? null,
    },
    // The scope a plugin route judges the same caller with: the key's own
    // grants and roles, never its owner's; none for a session.
    scope: pluginRouteScope(caller) ?? null,
    // Already a frozen copy, made by the capture.
    claims: caller.claims ?? null,
    captured: caller,
  };
}

/**
 * Whether a run is still going. Its reader and its answer check work only
 * while it is, so a provider that keeps them can do nothing with them once
 * the run has ended, however it ended.
 */
interface RunLease {
  open: boolean;
  /** Whether anything was asked of the run's reader, answered or not. */
  contentRead?: true;
  /** What closes it after its longest life, where it has one. */
  limit?: ReturnType<typeof setTimeout>;
}

/**
 * @experimental The longest a run's reader and answer check stay open, a
 * run's or a stream's: a stream nobody reads to its end or stops never
 * ends, nor does a run whose provider never answers, and neither's reader
 * may outlive it for good.
 */
export const AI_RUN_READER_MAX_MS = 10 * 60_000;

/** A run's lease, closed when it ends or after its longest life, if sooner. */
function openLease(): RunLease {
  const lease: RunLease = { open: true };
  lease.limit = setTimeout(() => closeLease(lease), AI_RUN_READER_MAX_MS);
  // A lease left to time out must not keep the process running.
  lease.limit.unref?.();
  return lease;
}

/** End a run's lease: its reader and its answer check refuse from now on. */
function closeLease(lease: RunLease): void {
  lease.open = false;
  if (lease.limit !== undefined) clearTimeout(lease.limit);
}

/**
 * The answers a run's provider checked, each beside a copy of what the check
 * made of it, so an answer the provider returns after checking it is not
 * parsed a second time: a shape's refinements and transforms run once. Kept
 * by the answer the provider handed the check (the very object, or the same
 * value) and by the result it was handed back, when that is an object, so
 * either one returned is found. A copy, so nothing the provider does to the
 * answer or the result afterwards changes what core hands back.
 */
type CheckedAnswers = Map<unknown, { value: unknown }>;

/**
 * Core's check of one answer for the provider: a copy of the answer taken
 * before anything is awaited is what is parsed, so a provider changing the
 * answer while the check runs changes nothing it checks or keeps. A good
 * answer is kept; one refused, or one that can't be copied, is no longer
 * kept, so the end check parses it again.
 */
async function checkForProvider(
  shapes: AITaskRunDeclaration,
  checked: CheckedAnswers,
  answer: unknown
): Promise<{ value: unknown }> {
  let copy: { answer: unknown } | undefined;
  try {
    copy = { answer: structuredClone(answer) };
  } catch {
    copy = undefined;
  }
  // Forgotten before the check: a second check of a changed answer must not
  // leave the first one's result to be taken for it.
  checked.delete(answer);
  const result = await checkedOutput(shapes, copy?.answer ?? answer);
  if (copy !== undefined) {
    try {
      const kept = { value: structuredClone(result.value) };
      checked.set(answer, kept);
      if (typeof result.value === "object" && result.value !== null) {
        checked.set(result.value, kept);
      }
    } catch {
      // Not kept: the end check parses this answer again.
    }
  }
  // The wrapper itself, never its value: a parsed answer with a `then` must
  // not be taken for a promise when this one settles.
  return result;
}

/** `work`, while the run is going; refused, before any work, once it has ended. */
async function whileRunning<T>(
  lease: RunLease,
  work: () => Promise<T>
): Promise<T> {
  stillRunning(lease);
  return work();
}

/** {@link whileRunning} for a read of content, which the run is marked for before it is asked. */
function reading<T>(lease: RunLease, work: () => Promise<T>): Promise<T> {
  lease.contentRead = true;
  return whileRunning(lease, work);
}

/** Refuse once the run has ended. */
function stillRunning(lease: RunLease): void {
  if (!lease.open) {
    throw NextlyError.forbidden({ logContext: { reason: "ai-run-ended" } });
  }
}

/**
 * The task's own output shape checking an answer: the one check, which core
 * runs on a run's output once the provider returns and the provider runs
 * through `checkAnswer` before it writes or keeps one. No check for a task
 * core holds no declaration for.
 */
function checkedOutput(
  shapes: AITaskRunDeclaration | undefined,
  output: unknown
): Promise<{ value: unknown }> {
  return shapes === undefined
    ? Promise.resolve({ value: output })
    : readTaskAnswer(shapes.output, output);
}

/**
 * What the provider is handed for one admitted task run. The input is the
 * admitted one, not the caller's: what the task's shape strips, defaults or
 * transforms is what the provider sees. The task is a copy, so a provider
 * that changes it changes nothing the next run or the status reads. The
 * declaration is this task's alone, described and frozen when it was registered.
 *
 * The reader reads as the caller the run was asked for, and with the answer
 * check and the caller's recheck works only while `lease` is open. The
 * recheck is the one each read asks first, handed to the provider to ask
 * before each model call; for trusted server code it asks nothing. The check is bound here to the
 * shapes the run was admitted with, which the registry holds: it takes the
 * answer alone, so nothing the provider passes or changes on the request
 * alters which shape it checks with.
 */
function providerRequest(
  args: AIRunArgs,
  admitted: AdmittedTask,
  run: {
    asked: AskedCaller | null;
    reader: RunReader;
    recheck: (caller: AuthContext) => Promise<void>;
    lease: RunLease;
    checked: CheckedAnswers;
    /** Told what the run's draft holds, once it is saved. */
    drafted?: (saved: AIRunDraftSaved) => void;
    /** Told what a run had used by its failure, where the provider says. */
    spent?: (usage: AIRunUsage) => void;
  },
  kind: "run" | "stream" | "probe"
): AIProviderRunRequest {
  const { asked, reader, recheck, lease, checked } = run;
  // The lease is asked again once the caller has been: the run may have
  // ended while the recheck waited, and what follows it (a read) must not
  // start then.
  const recheckAsked = async (): Promise<void> => {
    await whileRunning(lease, () =>
      asked === null ? Promise.resolve() : recheck(asked.captured)
    );
    stillRunning(lease);
  };
  const content =
    asked === null ? undefined : reader(asked, recheckAsked, lease);
  const { shapes, draft, suggestion } = admitted;
  /** Whether the value to propose is made, and so everything it was made from is known. */
  let proposalMade = false;
  /** The task's result, made from the provider's answer once core's check passes it. */
  const resultOf = async (answer: unknown): Promise<unknown> => {
    // A probe is told of the place, as its run would be, and makes nothing to keep there.
    if (kind !== "run" || shapes === undefined) {
      throw NextlyError.internal({
        logContext: { reason: "ai-result-kept-outside-a-run" },
      });
    }
    await recheckAsked();
    const { value } =
      checked.get(answer) ?? (await checkForProvider(shapes, checked, answer));
    if (shapes.toResult !== undefined && content === undefined) {
      throw NextlyError.internal({
        logContext: { reason: "ai-result-without-reader" },
      });
    }
    // The task's own words for its result, where it has any.
    const result =
      shapes.toResult === undefined || content === undefined
        ? value
        : await shapes.toResult(value, { content });
    stillRunning(lease);
    return result;
  };
  return {
    task: { ...admitted.task },
    input: admitted.input,
    target: args.target ?? null,
    personId: asked === null ? null : String(asked.person.id),
    agent: args.agent ?? null,
    ...askedOfRun(args, admitted.attribution),
    ...(shapes === undefined
      ? {}
      : { declaration: shapes.providerDeclaration }),
    ...(content === undefined ? {} : { content }),
    recheckCaller: recheckAsked,
    // A stream's text is not checked against the output shape, and a probe
    // gets no answer, so neither has an answer to check.
    ...(shapes === undefined || kind !== "run"
      ? {}
      : {
          checkAnswer: (output: unknown) =>
            whileRunning(lease, () =>
              checkForProvider(shapes, checked, output)
            ),
        }),
    ...(run.spent === undefined
      ? {}
      : {
          // One that can't be read is as none told: the run's own failure
          // is the one its caller sees.
          used: (usage: AIRunUsage) => {
            const told = usageSchema.safeParse(usage);
            if (told.success) run.spent?.(told.data);
          },
        }),
    ...(draft === undefined
      ? {}
      : {
          draft: Object.freeze({
            entry: draft.entry,
            save: async (answer: unknown, within?: AISaveWithin) => {
              // Made first: the task's own reads are none of the save's transaction.
              const result = await resultOf(answer);
              const saved = await draft.save(result, within);
              run.drafted?.(saved);
              return saved;
            },
          }),
        }),
    ...(suggestion === undefined
      ? {}
      : {
          suggestion: Object.freeze({
            entry: suggestion.entry,
            get reads() {
              return proposalMade && lease.contentRead === undefined
                ? suggestion.reads
                : suggestion.readsOfItsPerson;
            },
            propose: async (answer: unknown) => {
              const value = proposedValue(await resultOf(answer));
              proposalMade = true;
              return value;
            },
          }),
        }),
  };
}

/** A task's result as a suggestion keeps it: a copy, as JSON holds it. */
function proposedValue(result: unknown): unknown {
  const kept = JSON.stringify(result);
  if (kept === undefined) {
    throw NextlyError.externalService({
      publicMessage: "The AI task gave no result. Nothing was kept.",
      logContext: { reason: "ai-suggestion-no-value" },
    });
  }
  return JSON.parse(kept) as unknown;
}

/**
 * A run's reader for `asked`, asking `recheckCaller` before each read, while
 * `lease` is open, or none where nothing reads.
 */
type RunReader = (
  asked: AskedCaller,
  recheckCaller: () => Promise<void>,
  lease: RunLease
) => AITaskContentReader | undefined;

/**
 * How long a stopped or broken stream's usage is waited for. The provider
 * settles it once its text has ended or been stopped; one that never does
 * must not hold the reader that stopped it.
 */
export const STREAM_USAGE_WAIT_MS = 5_000;

/** What a stream reported it used, or none if it fails or takes too long. */
async function usageWithin(usage: Promise<AIRunUsage>): Promise<AIRunUsage> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<AIRunUsage>(resolve => {
    timer = setTimeout(() => resolve(NO_USAGE), STREAM_USAGE_WAIT_MS);
  });
  try {
    return await Promise.race([usage.catch(() => NO_USAGE), late]);
  } finally {
    clearTimeout(timer);
  }
}

export function createAIService(deps: AIServiceDeps): AIService {
  const standing = deps.callerStanding ?? LIVE_CALLER_STANDING;
  /** Ask again whether a run's captured caller stands. */
  const recheck = (caller: AuthContext): Promise<void> =>
    recheckCaller(caller, standing);

  /**
   * A run's reader: the task reader made as the caller the run was asked for
   * (`createAITaskContext`), each read refused once the run has ended.
   */
  const runReader: RunReader = (asked, recheck, lease) => {
    const sources = deps.contentSources?.();
    if (sources === undefined) return undefined;
    const { person, scope, claims } = asked;
    const { content } = createAITaskContext({
      ...sources,
      person,
      scope,
      claims,
      recheckCaller: recheck,
    });
    const reader: AITaskContentReader = {
      listEntries: (collection, options) =>
        reading(lease, () => content.listEntries(collection, options)),
      findEntryById: (collection, id) =>
        reading(lease, () => content.findEntryById(collection, id)),
      count: (collection, options) =>
        reading(lease, () => content.count(collection, options)),
      findSingle: (slug, options) =>
        reading(lease, () => content.findSingle(slug, options)),
    };
    // The task reader's own type, held by the compiler to what the contract
    // tells a provider it is handed.
    const forProvider: AIRunContentReader & AITaskContentReader =
      Object.freeze(reader);
    return forProvider;
  };

  /** Why AI is not configured, or undefined when it is. */
  function notConfigured(): AINotConfiguredReason | undefined {
    if (deps.turnedOff()) return "turned-off";
    return deps.provider() === undefined ? "no-ai-package" : undefined;
  }

  /** The started provider, refusing while AI is not configured. */
  function requireProvider(): AIProvider {
    const reason = notConfigured();
    if (reason !== undefined) throw notConfiguredError(reason);
    // Checked just above: not configured is the only way to have none.
    const provider = deps.provider();
    if (provider === undefined) throw notConfiguredError("no-ai-package");
    return provider;
  }

  /**
   * Whether the caller may do `key` with AI, asked of core's one access
   * decision with the permission the provider says stands for it. Without a
   * provider there is nothing to hold; trusted code holds everything.
   */
  async function holds(
    caller: AICaller,
    key: AIPermissionKey,
    provider: AIProvider | undefined
  ): Promise<boolean> {
    if (caller === null) return true;
    if (provider === undefined) return false;
    return deps.holds(caller, provider.permissions[key]);
  }

  /** Refuse a checked caller who lacks `key`, as {@link holds} judges it. */
  async function requirePermission(
    caller: AICaller,
    key: AIPermissionKey,
    provider: AIProvider
  ): Promise<void> {
    if (caller !== null) {
      await deps.requirePermission(caller, provider.permissions[key]);
    }
  }

  async function rolesWithModels(
    provider: AIProvider
  ): Promise<Record<AIModelRole, boolean>> {
    // Read at the boundary like every provider answer: a role marked
    // anything but yes or no, or no roles at all, is the provider failing,
    // not a role without a model.
    const { roles } = readAnswer(providerStatusSchema, await provider.status());
    const answer = noRoles();
    for (const role of AI_MODEL_ROLES) answer[role] = roles[role] === true;
    return answer;
  }

  /**
   * The started provider, as reached for during an admission: AI off or no
   * provider is core's refusal; a provider that cannot even be reached (its
   * factory throws, or its service has the wrong shape) is the provider
   * failing, so the admission is marked.
   */
  function admittedProvider(admission: Admission): AIProvider {
    if (deps.turnedOff()) throw notConfiguredError("turned-off");
    let provider: AIProvider | undefined;
    try {
      provider = deps.provider();
    } catch (error) {
      admission.providerFailed = true;
      throw error;
    }
    if (provider === undefined) throw notConfiguredError("no-ai-package");
    return provider;
  }

  /**
   * The roles with a model, as asked during an admission: a provider that
   * cannot say is the provider failing, so the admission is marked.
   */
  async function admittedRoles(
    provider: AIProvider,
    admission: Admission
  ): Promise<Record<AIModelRole, boolean>> {
    try {
      return await rolesWithModels(provider);
    } catch (error) {
      admission.providerFailed = true;
      throw error;
    }
  }

  function findTask(name: AITaskName): AITaskRef {
    const task = deps
      .tasks()
      .find(t => t.owner === name.owner && t.name === name.name);
    if (task === undefined) {
      throw NextlyError.notFound({
        logContext: { reason: "ai-task-unknown", task: name },
      });
    }
    return task;
  }

  /**
   * Every check a task run passes before the provider is asked, in order:
   * AI is here, the caller may use it, may read the target and edit it where
   * the result is written, the input fits the task's shape, how it says it
   * started is one it may claim, and the task's role has a model.
   * Preconditions, so all of them run before any work.
   */
  async function admitTask(
    caller: AICaller,
    args: AIRunArgs,
    admission: Admission,
    asked: AskedCaller | null
  ): Promise<AdmittedTask> {
    // How far the run goes and how long it may take, checked before the
    // provider is reached at all.
    checkRunBounds(args);
    const provider = admittedProvider(admission);
    const task = findTask(args.task);
    await requirePermission(caller, "use", provider);
    const target = args.target ?? null;
    refuseOtherLanguage(target);
    if (caller !== null && target !== null) {
      await deps.authorizeTarget(caller, "read", target);
      if (task.writesToTarget) {
        await deps.authorizeTarget(caller, "update", target);
      }
    }
    // The caller's input, checked against the task's own shape before the
    // provider is asked anything, its status included: a run the task can't
    // take is refused here, and costs the provider no work. The parsed value
    // is what the provider gets, so a key the shape doesn't declare never
    // reaches the model. Parsed on zod's async path, since a plugin's shape
    // may refine or transform asynchronously.
    const shapes = deps.declaration?.(task);
    const input =
      shapes === undefined
        ? args.input
        : await parsedInput(task, shapes, args.input);
    // How the run started, checked with its input, so a claim the run can't
    // carry is refused before the provider is asked anything.
    const attribution = runAttribution(caller, args);
    if (!(await admittedRoles(provider, admission))[task.role]) {
      throw noModelError(task);
    }
    const place =
      shapes === undefined
        ? {}
        : await resultPlace(shapes.providerDeclaration, asked, target, input);
    return { provider, task, shapes, input, attribution, ...place };
  }

  /** Where a run keeps its result as a draft or a suggestion: only ever a person's own. */
  async function resultPlace(
    { resultGoesTo, reads }: AITaskRunDeclaration["providerDeclaration"],
    asked: AskedCaller | null,
    target: AIRunTarget | null,
    input: unknown
  ): Promise<Pick<AdmittedTask, "draft" | "suggestion">> {
    if (resultGoesTo === "caller") return {};
    if (asked === null) {
      throw NextlyError.invalidInput({
        message: `This AI task keeps its result as a ${resultGoesTo}, so its run names the person it is for. Nothing was sent to a model.`,
        logContext: { reason: `ai-${resultGoesTo}-without-person` },
      });
    }
    const caller = asTaskPerson(asked);
    if (resultGoesTo === "draft" && deps.admitDraft !== undefined) {
      return { draft: await deps.admitDraft(caller, target) };
    }
    if (resultGoesTo === "suggestion" && deps.admitSuggestion !== undefined) {
      const from = { reads, input };
      return { suggestion: await deps.admitSuggestion(caller, target, from) };
    }
    throw NextlyError.serviceUnavailable({
      logContext: { reason: `ai-${resultGoesTo}-nowhere-to-keep` },
    });
  }

  /** A run's input parsed by its task's input shape, or refused. */
  async function parsedInput(
    task: AITaskRef,
    shapes: AITaskRunDeclaration,
    given: unknown
  ): Promise<unknown> {
    const parsed = await shapes.input.safeParseAsync(given);
    if (!parsed.success) {
      throw NextlyError.invalidInput({
        message: `The input doesn't match what the AI task "${task.owner}/${task.name}" takes.`,
        logContext: {
          reason: "ai-task-input",
          task: { owner: task.owner, name: task.name },
          paths: parsed.error.issues.map(issue => issue.path.join(".")),
        },
      });
    }
    return parsed.data;
  }

  /** The one usage event for a run that ended. */
  function emitEnd(
    kind: AIUsageEvent["kind"],
    caller: AICaller,
    task: AITaskName | null,
    agent: AIAgent | null | undefined,
    usage: AIRunUsage,
    result: AIRunResult
  ): Promise<void> {
    return deps.emit({
      kind,
      task: task === null ? null : { owner: task.owner, name: task.name },
      ...usage,
      personId: caller?.userId ?? null,
      // Only what an agent is declared to carry, whatever object was passed.
      agent:
        agent === null || agent === undefined
          ? null
          : agent.name === undefined
            ? { id: agent.id }
            : { id: agent.id, name: agent.name },
      result,
      endedAt: deps.now(),
    });
  }

  /**
   * Admit the run, then do it, emitting one event when it ends however it
   * ends: refused when `admit` throws because core's checks said no, failed
   * when the provider failed (during the admission or in `work`), succeeded
   * otherwise. The error is rethrown as it came.
   *
   * `work` tells `spent` what the provider reported using as soon as it is
   * read, so a run that fails after the provider answered (its answer
   * refused by the task's output shape), or after a model answered the
   * provider (its result refused), still reports what was paid for.
   */
  async function withUsageEvent<A, T extends { usage: AIRunUsage }>(
    kind: AIUsageEvent["kind"],
    caller: AICaller,
    task: AITaskName | null,
    agent: AIAgent | null | undefined,
    admit: (admission: Admission) => Promise<A>,
    work: (admitted: A, spent: (usage: AIRunUsage) => void) => Promise<T>
  ): Promise<T> {
    const admission: Admission = { providerFailed: false };
    let admitted: A;
    try {
      admitted = await admit(admission);
    } catch (error) {
      await emitEnd(
        kind,
        caller,
        task,
        agent,
        NO_USAGE,
        admissionResult(admission, error)
      );
      throw error;
    }
    let outcome: T;
    let used: AIRunUsage = NO_USAGE;
    try {
      outcome = await work(admitted, usage => {
        used = usage;
      });
    } catch (error) {
      await emitEnd(kind, caller, task, agent, used, "failed");
      throw error;
    }
    await emitEnd(kind, caller, task, agent, outcome.usage, "succeeded");
    return outcome;
  }

  /**
   * The provider's text, passed through as it comes, with the run's one
   * event emitted when the reading ends, however it ends: succeeded once the
   * text has all been read and its usage reported; failed when the text or
   * its usage breaks; cancelled when the reader stops, before or during the
   * reading, after the provider has been told to stop and has said what it
   * used (waited for at most {@link STREAM_USAGE_WAIT_MS}). Written by hand
   * rather than as a generator, because a generator stopped before its first
   * read never runs its cleanup, and its event would be lost.
   *
   * A stream nobody reads or stops never ends, so it emits nothing.
   */
  function streamed(
    caller: AICaller,
    args: AIRunArgs,
    stream: AIProviderStream,
    lease: RunLease
  ): AsyncIterable<string> {
    const source = stream.text[Symbol.asyncIterator]();
    // Handled from the moment the stream is accepted: a usage that fails
    // while the text is still being read must not be a rejection nobody
    // handles, which can stop the process.
    const usage: Promise<
      { ok: true; usage: AIRunUsage } | { ok: false; error: unknown }
    > = stream.usage.then(
      (reported: unknown) => {
        const parsed = usageSchema.safeParse(reported);
        return parsed.success
          ? { ok: true as const, usage: parsed.data }
          : {
              ok: false as const,
              error: unreadableAnswer(parsed.error.issues),
            };
      },
      (error: unknown) => ({ ok: false as const, error })
    );
    const usageOrNone = usage.then(r => (r.ok ? r.usage : NO_USAGE));
    // One end, claimed synchronously by whichever read or stop gets there
    // first; every later one waits for it and emits nothing.
    let ending: Promise<void> | undefined;
    // Settles when the end is claimed, so a read waiting on the usage is let
    // go by a stop rather than held until a usage that may never come.
    let announceClaim!: () => void;
    const claim = new Promise<void>(resolve => {
      announceClaim = resolve;
    });
    // Read through a call, since a read or a stop may claim it while another
    // read waits on the provider.
    const claimed = (): Promise<void> | undefined => ending;
    const end = (
      result: AIRunResult,
      used: () => AIRunUsage | Promise<AIRunUsage>
    ) => {
      if (ending === undefined) {
        // The run has ended, however it ended: its reader reads no more.
        closeLease(lease);
        ending = (async () => {
          await emitEnd(
            "stream",
            caller,
            args.task,
            args.agent,
            await used(),
            result
          );
        })();
        announceClaim();
      }
      return ending;
    };
    const finished = { done: true as const, value: undefined };
    const iterator: AsyncIterator<string> = {
      async next() {
        const before = claimed();
        if (before) {
          await before;
          return finished;
        }
        let step: IteratorResult<string>;
        try {
          step = readStep(await source.next());
        } catch (error) {
          // A step that is not text is the provider failing too: told to
          // stop, best effort, as a reader stopping would.
          if (NextlyError.isCode(error, "EXTERNAL_SERVICE_ERROR")) {
            void Promise.resolve()
              .then(() => source.return?.())
              .catch(() => undefined);
          }
          await end("failed", () => usageWithin(usageOrNone));
          throw error;
        }
        const meanwhile = claimed();
        if (meanwhile) {
          await meanwhile;
          return finished;
        }
        if (!step.done) return { done: false, value: step.value };
        // The usage, or a stop claiming the end first, whichever comes.
        const reported = await Promise.race([usage, claim.then(() => null)]);
        // A stop may have claimed the end while this read waited on usage.
        const stoppedMeanwhile = claimed();
        if (stoppedMeanwhile !== undefined || reported === null) {
          await stoppedMeanwhile;
          return finished;
        }
        if (!reported.ok) {
          await end("failed", () => NO_USAGE);
          throw reported.error;
        }
        await end("succeeded", () => reported.usage);
        return finished;
      },
      async return() {
        const before = claimed();
        if (before) {
          await before;
          return finished;
        }
        const stopped = end("cancelled", () => {
          // The provider is told to stop, but not waited on: a stop queued
          // behind a read still pending, or one that fails, must neither hold
          // the reader nor lose the event. Its usage is waited for, bounded.
          void Promise.resolve()
            .then(() => source.return?.())
            .catch(() => undefined);
          return usageWithin(usageOrNone);
        });
        await stopped;
        return finished;
      },
    };
    return { [Symbol.asyncIterator]: () => iterator };
  }

  /**
   * A probe: admitted exactly as a run (every check a run's admission makes,
   * and the caller asked again before the provider is), its request carrying
   * `probe` and a reader that reads as the caller, so it can learn nothing a
   * run couldn't. The provider answers whether a saved answer exists. Nothing
   * is spent, so no usage event is emitted however it ends, and the usage
   * handed back is none, whatever the provider said.
   */
  async function probe(
    caller: AICaller,
    args: AIRunArgs
  ): Promise<AIRunOutput> {
    const lease = openLease();
    const admission: Admission = { providerFailed: false };
    try {
      const asked = askedCaller(caller);
      const admitted = await admitTask(caller, args, admission, asked);
      if (asked !== null) await recheck(asked.captured);
      const outcome = readAnswer(
        runOutcomeSchema,
        await admitted.provider.run(
          providerRequest(
            args,
            admitted,
            { asked, reader: runReader, recheck, lease, checked: new Map() },
            "probe"
          )
        )
      );
      const { cached } = readAnswer(probeAnswerSchema, outcome.output);
      return { output: { cached }, usage: NO_USAGE };
    } finally {
      closeLease(lease);
    }
  }

  return {
    async status(caller, options = {}) {
      const reason = notConfigured();
      // Not resolved at all while AI is off or absent: resolving runs the
      // provider's factory, and a broken provider must not fail the status.
      const provider = reason === undefined ? deps.provider() : undefined;
      const roles =
        reason === undefined && provider !== undefined
          ? await rolesWithModels(provider)
          : noRoles();
      const permissions = {
        use: await holds(caller, "use", provider),
        bulk: await holds(caller, "bulk", provider),
        manage: await holds(caller, "manage", provider),
      };
      // What the caller may do to the target, asked once for every task, and
      // only of a checked caller: trusted code may do anything.
      const target = options.target;
      const may =
        target === undefined || caller === null
          ? { read: true, update: true }
          : {
              read: await deps.mayTarget(caller, "read", target),
              update: deps.tasks().some(t => t.writesToTarget)
                ? await deps.mayTarget(caller, "update", target)
                : true,
            };
      const tasks = deps.tasks().map((task): AITaskStatus => {
        const base = {
          owner: task.owner,
          name: task.name,
          role: task.role,
          // As the task declares it, read from what its provider is told.
          bulk: deps.declaration?.(task)?.providerDeclaration.bulk === true,
        };
        if (reason !== undefined) {
          return { ...base, available: false, reason: "not-configured" };
        }
        if (!permissions.use) {
          return {
            ...base,
            available: false,
            reason: "missing-permission",
            permission: slugOf(provider?.permissions.use),
          };
        }
        const lacking = !may.read
          ? "read"
          : task.writesToTarget && !may.update
            ? "update"
            : undefined;
        if (lacking !== undefined && target !== undefined) {
          return {
            ...base,
            available: false,
            reason: "missing-permission",
            permission: `${lacking}-${target.collection}`,
          };
        }
        if (!roles[task.role]) {
          return { ...base, available: false, reason: "no-model-for-role" };
        }
        return { ...base, available: true };
      });
      return {
        configured: reason === undefined,
        ...(reason === undefined ? {} : { reason }),
        // Only while AI is turned off: the plugins kept quiet for it, so the
        // admin can leave their kept but unenforced permissions off the
        // roles screen. Absent otherwise, as no plugin is quiet for AI then.
        ...(reason === "turned-off"
          ? { quietPlugins: [...deps.quietPlugins()] }
          : {}),
        roles,
        permissions,
        tasks,
      };
    },

    run(caller, given) {
      const args = fixedArgs(given);
      if (args.probe === true) return probe(caller, args);
      const lease = openLease();
      const checked: CheckedAnswers = new Map();
      let asked: AskedCaller | null = null;
      return withUsageEvent(
        "run",
        caller,
        args.task,
        args.agent,
        async admission => {
          // Before anything is awaited: the caller as the run was asked for.
          asked = askedCaller(caller);
          const admitted = await admitTask(caller, args, admission, asked);
          // Core asks again itself, once, before the provider is asked, so a
          // caller who no longer stands reaches no provider whatever the
          // provider does with `recheckCaller`.
          if (asked !== null) await recheck(asked.captured);
          return admitted;
        },
        async (admitted, spent) => {
          const kept: { draft?: AIRunDraftSaved } = {};
          try {
            const outcome = readAnswer(
              runOutcomeSchema,
              await admitted.provider.run(
                providerRequest(
                  args,
                  admitted,
                  {
                    asked,
                    reader: runReader,
                    recheck,
                    lease,
                    checked,
                    drafted: saved => (kept.draft = saved),
                    spent,
                  },
                  "run"
                )
              )
            );
            // Read, so its usage is known: told even if the answer is refused.
            spent(outcome.usage);
            // The provider's output, checked against the task's own output
            // shape by the check the provider was handed: an answer that
            // doesn't match is one core can't read, and the run ends as
            // failed rather than handing it back.
            // An answer the provider already checked is not parsed again:
            // the result of that check, as it was made, is the output.
            const reused = checked.get(outcome.output);
            const { value } =
              reused ?? (await checkedOutput(admitted.shapes, outcome.output));
            if (admitted.draft !== undefined && kept.draft === undefined) {
              throw NextlyError.externalService({
                publicMessage:
                  "The AI package didn't save the result as a draft, so the run was stopped.",
                logContext: { reason: "ai-draft-not-saved" },
              });
            }
            const id = outcome.suggestionId;
            if (admitted.suggestion !== undefined && id === undefined) {
              throw NextlyError.externalService({
                publicMessage:
                  "The AI package didn't keep the result as a suggestion, so the run was stopped.",
                logContext: { reason: "ai-suggestion-not-kept" },
              });
            }
            return {
              output: value,
              usage: outcome.usage,
              ...kept,
              ...(admitted.suggestion === undefined || id === undefined
                ? {}
                : { suggestion: { id } }),
            };
          } finally {
            // Ended, however it ended: its reader and its check refuse now,
            // and nothing it checked is kept.
            closeLease(lease);
            checked.clear();
          }
        }
      );
    },

    async stream(caller, given) {
      const args = fixedArgs(given);
      if (args.probe === true) {
        // A probe asks whether a saved answer exists; a stream has none.
        throw NextlyError.invalidInput({
          message:
            "An AI stream can't be a probe. Run the task as a probe instead.",
        });
      }
      // A stream nobody reads to its end or stops never ends, so its reader
      // is closed after its longest life whatever happens to the stream.
      const lease = openLease();
      const admission: Admission = { providerFailed: false };
      let admitted: AdmittedTask;
      let asked: AskedCaller | null;
      try {
        // Before anything is awaited: the caller as the run was asked for.
        asked = askedCaller(caller);
        admitted = await admitTask(caller, args, admission, asked);
        if (admitted.draft !== undefined || admitted.suggestion !== undefined) {
          throw NextlyError.invalidInput({
            message: `This AI task keeps its result as a ${admitted.draft === undefined ? "suggestion" : "draft"}, which a streamed run can't. Run it instead.`,
            logContext: { reason: "ai-kept-result-streamed" },
          });
        }
        // Once by core before the provider is asked, as for a run.
        if (asked !== null) await recheck(asked.captured);
      } catch (error) {
        closeLease(lease);
        await emitEnd(
          "stream",
          caller,
          args.task,
          args.agent,
          NO_USAGE,
          admissionResult(admission, error)
        );
        throw error;
      }
      try {
        // Read at the boundary, like every provider answer, and wrapped
        // inside this failure path, so a container that is not a stream ends
        // the run as failed rather than throwing with no event.
        const stream = readStream(
          await admitted.provider.stream(
            providerRequest(
              args,
              admitted,
              {
                asked,
                reader: runReader,
                recheck,
                lease,
                checked: new Map(),
              },
              "stream"
            )
          )
        );
        return streamed(caller, args, stream, lease);
      } catch (error) {
        closeLease(lease);
        await emitEnd(
          "stream",
          caller,
          args.task,
          args.agent,
          NO_USAGE,
          "failed"
        );
        throw error;
      }
    },

    embed(caller, args) {
      return withUsageEvent(
        "embed",
        caller,
        null,
        args.agent,
        async admission => {
          const provider = admittedProvider(admission);
          await requirePermission(caller, "use", provider);
          if (!(await admittedRoles(provider, admission)).embedding) {
            throw NextlyError.serviceUnavailable({
              publicMessage:
                'Embedding text needs a model for the "embedding" role, and none is set. Choose one in the AI settings.',
              logContext: { reason: "ai-no-model-for-role", role: "embedding" },
            });
          }
          // Text goes to a model for this caller, so they are asked again
          // first, as a run's are; trusted code names none.
          if (caller !== null) await recheck(captureAICaller(caller));
          return provider;
        },
        async provider => {
          const answer = readAnswer(
            embedOutcomeSchema,
            await provider.embed({
              texts: args.texts,
              personId: caller?.userId ?? null,
              agent: args.agent ?? null,
            })
          );
          // One vector per text, in order: a different count cannot be
          // matched back to the texts, so it is refused, not guessed at.
          if (answer.vectors.length !== args.texts.length) {
            throw unreadableAnswer([
              {
                message: "vector count differs from text count",
                texts: args.texts.length,
                vectors: answer.vectors.length,
              },
            ]);
          }
          return answer;
        }
      );
    },

    confirmCaller: recheck,

    async checkBulkJob(caller) {
      const provider = requireProvider();
      await requirePermission(caller, "use", provider);
      await requirePermission(caller, "bulk", provider);
    },
  };
}
