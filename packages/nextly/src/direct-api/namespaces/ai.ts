/**
 * Direct API `nextly.ai.*`: run an AI task, stream its text, embed text,
 * report what AI can do here, and hear about every run's usage.
 *
 * Thin over core's AI service, which owns every decision; this adds who the
 * call acts as.
 *
 * ## Checked by default
 *
 * Unlike the rest of the Direct API, these calls are checked unless the call
 * itself says `overrideAccess: true`: an AI run sends content to an outside
 * service and spends the site's money, so code that forgets to name a person
 * must be refused rather than trusted. The instance's own `overrideAccess`
 * default does not reach here; only an explicit `true` on the call does.
 *
 * @experimental The contract settles as the first AI feature exercises it.
 * @module direct-api/namespaces/ai
 */
import { z } from "zod";

import {
  type AuthenticatedScope,
  scopeKeyId,
} from "../../auth/authenticated-scope";
import type { AuthContext } from "../../auth/middleware";
import type {
  AIAgent,
  AIKeyTestReport,
  AIRunTarget,
  AIStatus,
  AITaskStatus,
  AIUsageListener,
} from "../../domains/ai/ai-contract";
import { testAIKeys, type AIKeyTestArgs } from "../../domains/ai/ai-key-test";
import type {
  AICaller,
  AIEmbedArgs,
  AIEmbedOutput,
  AIRunArgs,
  AIRunOutput,
} from "../../domains/ai/ai-service";
import { withAISettings } from "../../domains/ai/ai-settings-summary";
import { onAIUsage } from "../../domains/ai/ai-usage-events";
import { aiService } from "../../domains/ai/ai-wiring";
import { NextlyError } from "../../errors/nextly-error";
import type { DirectAPIConfig, UserContext } from "../types/shared";

import type { NextlyContext } from "./context";
import {
  anotherKeyNamed,
  checkedCaller,
  checkedScope,
  mergeConfig,
  ownCallerOption,
  requestsKeyIdFor,
  suppliedByCall,
} from "./helpers";

/**
 * The fields of a Direct API person that are its identity and roles, which
 * travel in an AI caller's own fields: everything else it carries is a claim,
 * as a REST caller's token claims are everything beside its identity.
 */
const IDENTITY_FIELDS = new Set(["id", "email", "name", "role", "roles"]);

/**
 * `caller` with the email, the name and the claims of the person a Direct API
 * call names, so an AI run's reads are judged as that call's own reads are:
 * a Direct API read hands its hooks and rules the person as the call named
 * them, claims and all. The caller decided by `checkedCaller` is otherwise
 * left as it is.
 */
function withPersonOf(caller: AuthContext, person: UserContext | undefined) {
  if (person === undefined) return caller;
  const claims = Object.fromEntries(
    Object.entries(person).filter(([field]) => !IDENTITY_FIELDS.has(field))
  );
  const { email, name } = person;
  return {
    ...caller,
    ...(typeof email === "string" ? { userEmail: email } : {}),
    ...(typeof name === "string" ? { userName: name } : {}),
    ...(Object.keys(claims).length > 0 ? { claims } : {}),
  };
}

/** A key's id as a call may name it: a string with something in it. */
const API_KEY_ID = z.string().min(1);

/** A call's `apiKeyId` refused, in plain words, under `code`. */
function apiKeyIdRefused(code: string, message: string): NextlyError {
  return NextlyError.validation({
    errors: [{ path: "apiKeyId", code, message }],
  });
}

/** @experimental Who an AI call acts as. */
export interface AICallerArgs {
  /** The person the call acts for. Required unless the call is trusted. */
  user?: UserContext;
  /**
   * `true` runs the call as trusted server code, with no permission checks.
   * Defaults to `false` here, whatever the instance's default.
   */
  overrideAccess?: boolean;
  /**
   * The API key's own scope, when the transport authenticated one: the call
   * is then judged on the key's grants, never its owner's. The same field,
   * and the same meaning, as everywhere else in the Direct API.
   */
  actor?: AuthenticatedScope;
  /**
   * The agent acting for the person, recorded with the run. The checks are
   * the person's, never more.
   */
  agent?: AIAgent | null;
  /**
   * The API key a run, a stream or an embedding is made for, by its id,
   * where `actor` is that key's scope. Required with a key scope, and refused
   * without one: it must be the key authentication made the scope from, and
   * the key is confirmed to stand and to match the scope before anything is
   * sent to a model, and asked about again by this id before each of a run's
   * reads and model calls. A scope built by hand names no key, so it is
   * refused with any key id.
   */
  apiKeyId?: string;
}

/** @experimental What a status is asked about: who, and optionally which content. */
export interface AIStatusArgs extends AICallerArgs {
  target?: AIRunTarget;
  /**
   * @experimental Also answer the AI settings in summary (`settings`), for a
   * caller who may manage them: each provider and where its key comes from,
   * each role's model, the budgets and this month's spend. Read from config
   * and the site's records: nothing is sent and nothing is spent. Left out
   * for anyone else, and where AI is not configured.
   */
  settings?: boolean;
}

/** @experimental `nextly.ai.*`. */
export interface AINamespace {
  /**
   * Whether AI is configured, which roles have a model, and what the caller
   * may run. With a `target`, each task is judged as its run on that content
   * would be: the caller must be able to read it, and edit it where the task
   * writes its result.
   */
  status(args?: AIStatusArgs): Promise<AIStatus>;
  /** Every registered task, and whether the caller may run it. */
  tasks(args?: AIStatusArgs): Promise<AITaskStatus[]>;
  /**
   * Run a task, returning its checked output and what it used. `startedBy`
   * and `jobId` say how it started, as attribution only, never authority:
   * core keeps a claim only where it can stand behind it, and decides no
   * permission, budget or limit on either.
   */
  run(args: Omit<AIRunArgs, "agent"> & AICallerArgs): Promise<AIRunOutput>;
  /**
   * Run a task, returning its text as it comes. `startedBy` and `jobId` are
   * attribution only, as for {@link AINamespace.run}.
   */
  stream(
    args: Omit<AIRunArgs, "agent"> & AICallerArgs
  ): Promise<AsyncIterable<string>>;
  /** Embed text: one vector per text, in order. */
  embed(
    args: Omit<AIEmbedArgs, "agent"> & AICallerArgs
  ): Promise<AIEmbedOutput>;
  /**
   * Refuse a caller who may not start, cancel or resume a bulk AI job:
   * "Use AI" and "Run bulk AI jobs", both the person's own.
   */
  checkBulkJob(args?: AICallerArgs): Promise<void>;
  /**
   * @experimental Test the site's AI keys: each configured provider's key and
   * each role's model, with the smallest request that proves it, reported in
   * plain words. Needs "Manage AI settings", the person's own; refused, with
   * nothing sent, otherwise. `startedBy` is attribution only, as for
   * {@link AINamespace.run}.
   */
  test(args?: AICallerArgs & AIKeyTestArgs): Promise<AIKeyTestReport>;
  /**
   * Hear every AI run's usage event, inside this process. Returns the
   * function that stops it.
   */
  onUsage(listener: AIUsageListener): () => void;
}

export function createAINamespace(
  // Only the instance's defaults: who a call is made as is all it reads.
  ctx: Pick<NextlyContext, "defaultConfig">
): AINamespace {
  /** Who the call names, as the seam reads every namespace's call. */
  function accessOf(args: AICallerArgs = {}): DirectAPIConfig {
    // `user` and `actor` passed on only when the call names them, so the
    // seam reads them as every namespace's are: a call naming a user and no
    // key is that person, and one naming neither keeps the instance's.
    const access: DirectAPIConfig = {
      overrideAccess: args.overrideAccess === true,
    };
    if ("user" in args) access.user = args.user;
    if ("actor" in args) access.actor = args.actor;
    return access;
  }

  /** The checked caller, or null for a call that asked to be trusted. */
  function callerOf(args: AICallerArgs = {}): AICaller {
    const access = accessOf(args);
    const caller = checkedCaller(ctx.defaultConfig, access);
    if (caller === null) return null;
    // The person the call is checked as, merged from the instance's and the
    // call's as `checkedCaller` merges them.
    const { user } = mergeConfig(ctx.defaultConfig, suppliedByCall(access));
    return withPersonOf(caller, user);
  }

  /**
   * The caller a call that sends to a model (a run, a stream, an embedding)
   * is made as. A key scope's caller names its key by `apiKeyId`, read as the
   * call's own option and checked as outside input. The key named must be the
   * one authentication made the scope from: two keys of one person with one
   * role carry the same grants, so without it a scope could name a key alike
   * and run on after its own key is revoked. The key is then confirmed before
   * anything is asked: active, made by the person the call names, with the
   * roles and grants of the scope given, so nothing reaches a model on a
   * scope no key stands behind. The caller then carries the key's id, which
   * every read and `recheckCaller` of a run asks about again. A key id with
   * no key scope is a call that contradicts itself, and is refused rather
   * than ignored.
   *
   * @throws NextlyError (`VALIDATION_ERROR`) for a key id that isn't one
   *   (`API_KEY_ID_INVALID`), a key scope that names no key
   *   (`API_KEY_ID_REQUIRED`), or a key id with no key scope
   *   (`API_KEY_ID_WITHOUT_KEY`); (`AUTH_REQUIRED`) for a key id that isn't
   *   the key the scope was made from, or a scope built by hand.
   */
  async function modelCallerOf(args: AICallerArgs): Promise<AICaller> {
    const named = ownCallerOption(args, "apiKeyId");
    const parsed = named.given ? API_KEY_ID.safeParse(named.value) : undefined;
    if (parsed !== undefined && !parsed.success) {
      throw apiKeyIdRefused(
        "API_KEY_ID_INVALID",
        "apiKeyId must be the id of an API key."
      );
    }
    const caller = callerOf(args);
    const byKey = caller !== null && caller.authMethod === "api-key";
    // The request's own key is known by the id its authentication gave.
    const requestsKey =
      parsed === undefined && byKey
        ? requestsKeyIdFor(ctx.defaultConfig, accessOf(args))
        : undefined;
    if (requestsKey !== undefined && caller !== null) {
      const keyed = { ...caller, apiKeyId: requestsKey };
      await aiService().confirmCaller(keyed);
      return keyed;
    }
    if (parsed === undefined) {
      if (byKey) {
        throw apiKeyIdRefused(
          "API_KEY_ID_REQUIRED",
          "An AI call made for an API key names the key, by its id."
        );
      }
      return caller;
    }
    if (!byKey) {
      throw apiKeyIdRefused(
        "API_KEY_ID_WITHOUT_KEY",
        "apiKeyId names an API key, so the call's actor must be that key's scope."
      );
    }
    // Asked before the key's standing, and without a lookup: the scope says
    // which key it came from. Refused as a key that no longer stands is,
    // telling the caller nothing of either key; the cause is for the record.
    const madeFrom = scopeKeyId(
      checkedScope(ctx.defaultConfig, accessOf(args))
    );
    if (madeFrom !== parsed.data) {
      throw anotherKeyNamed({
        reason: "ai-key-scope-not-from-named-key",
        userId: caller.userId,
        named: parsed.data,
        madeFor: madeFrom,
      });
    }
    const keyed = { ...caller, apiKeyId: parsed.data };
    await aiService().confirmCaller(keyed);
    return keyed;
  }

  return {
    status: async args => {
      const status = await aiService().status(callerOf(args), {
        target: args?.target,
      });
      // Only when asked: a summary reads the AI package's records, which
      // the plain status, read on every admin screen, has no need of.
      return args?.settings === true ? withAISettings(status) : status;
    },
    tasks: async args =>
      (await aiService().status(callerOf(args), { target: args?.target }))
        .tasks,
    run: async args =>
      aiService().run(await modelCallerOf(args), {
        task: args.task,
        input: args.input,
        target: args.target ?? null,
        agent: args.agent ?? null,
        // Claims only, passed on as given: the service checks them and
        // derives what the run records, as attribution and never authority.
        startedBy: args.startedBy,
        jobId: args.jobId,
        // Passed on as asked; core acts on it nowhere.
        fresh: args.fresh,
        // Checked by the service: a probe spends nothing, and a deadline
        // only shortens the run.
        ...(args.probe === undefined ? {} : { probe: args.probe }),
        ...(args.deadlineMs === undefined
          ? {}
          : { deadlineMs: args.deadlineMs }),
      }),
    stream: async args =>
      aiService().stream(await modelCallerOf(args), {
        task: args.task,
        input: args.input,
        target: args.target ?? null,
        agent: args.agent ?? null,
        // Claims only, passed on as given: the service checks them and
        // derives what the run records, as attribution and never authority.
        startedBy: args.startedBy,
        jobId: args.jobId,
        // Passed on as asked; core acts on it nowhere.
        fresh: args.fresh,
        // Checked by the service: a probe spends nothing, and a deadline
        // only shortens the run.
        ...(args.probe === undefined ? {} : { probe: args.probe }),
        ...(args.deadlineMs === undefined
          ? {}
          : { deadlineMs: args.deadlineMs }),
      }),
    embed: async args =>
      aiService().embed(await modelCallerOf(args), {
        texts: args.texts,
        agent: args.agent ?? null,
      }),
    checkBulkJob: async args => aiService().checkBulkJob(callerOf(args)),
    // Made as a run's caller is, since a test sends to models too; core's
    // key test holds the permission check every door shares.
    test: async (args = {}) =>
      testAIKeys(await modelCallerOf(args), { startedBy: args.startedBy }),
    onUsage: listener => onAIUsage(listener),
  };
}
