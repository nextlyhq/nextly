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
import type { AuthenticatedScope } from "../../auth/authenticated-scope";
import type { AuthContext } from "../../auth/middleware";
import type {
  AIAgent,
  AIRunTarget,
  AIStatus,
  AITaskStatus,
  AIUsageListener,
} from "../../domains/ai/ai-contract";
import type {
  AICaller,
  AIEmbedArgs,
  AIEmbedOutput,
  AIRunArgs,
  AIRunOutput,
} from "../../domains/ai/ai-service";
import { onAIUsage } from "../../domains/ai/ai-usage-events";
import { aiService } from "../../domains/ai/ai-wiring";
import { NextlyError } from "../../errors/nextly-error";
import type { DirectAPIConfig, UserContext } from "../types/shared";

import type { NextlyContext } from "./context";
import { checkedCaller, mergeConfig, suppliedByCall } from "./helpers";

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
   * The API key a run is made for, by its id, where `actor` is that key's
   * scope. Required for a run or a stream with a key scope: the key is
   * confirmed to stand and to match the scope before the run, and asked
   * about again by this id before each of the run's reads and model calls.
   */
  apiKeyId?: string;
}

/** @experimental What a status is asked about: who, and optionally which content. */
export interface AIStatusArgs extends AICallerArgs {
  target?: AIRunTarget;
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
  /** Run a task, returning its checked output and what it used. */
  run(args: Omit<AIRunArgs, "agent"> & AICallerArgs): Promise<AIRunOutput>;
  /** Run a task, returning its text as it comes. */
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
   * Hear every AI run's usage event, inside this process. Returns the
   * function that stops it.
   */
  onUsage(listener: AIUsageListener): () => void;
}

export function createAINamespace(ctx: NextlyContext): AINamespace {
  /** The checked caller, or null for a call that asked to be trusted. */
  function callerOf(args: AICallerArgs = {}): AICaller {
    // `user` and `actor` passed on only when the call names them, so the
    // seam reads them as every namespace's are: a call naming a user and no
    // key is that person, and one naming neither keeps the instance's.
    const access: DirectAPIConfig = {
      overrideAccess: args.overrideAccess === true,
    };
    if ("user" in args) access.user = args.user;
    if ("actor" in args) access.actor = args.actor;
    const caller = checkedCaller(ctx.defaultConfig, access);
    if (caller === null) return null;
    // The person the call is checked as, merged from the instance's and the
    // call's as `checkedCaller` merges them.
    const { user } = mergeConfig(ctx.defaultConfig, suppliedByCall(access));
    return withPersonOf(caller, user);
  }

  /**
   * The caller a run or a stream is made as. A key scope's caller names its
   * key by `apiKeyId`, and the key is confirmed before the run: active, made
   * by the person the call names, with the roles and grants of the scope
   * given, so a run never reads on a scope no key stands behind. The caller
   * then carries the key's id, which every read and `recheckCaller` of the
   * run asks about again.
   *
   * @throws NextlyError (`VALIDATION_ERROR`, `API_KEY_ID_REQUIRED`) for a key
   *   scope that names no key.
   */
  async function runCallerOf(args: AICallerArgs): Promise<AICaller> {
    const caller = callerOf(args);
    if (caller === null || caller.authMethod !== "api-key") return caller;
    if (!args.apiKeyId) {
      throw NextlyError.validation({
        errors: [
          {
            path: "apiKeyId",
            code: "API_KEY_ID_REQUIRED",
            message: "An AI run made for an API key names the key, by its id.",
          },
        ],
      });
    }
    const keyed = { ...caller, apiKeyId: args.apiKeyId };
    await aiService().confirmCaller(keyed);
    return keyed;
  }

  return {
    status: async args =>
      aiService().status(callerOf(args), { target: args?.target }),
    tasks: async args =>
      (await aiService().status(callerOf(args), { target: args?.target }))
        .tasks,
    run: async args =>
      aiService().run(await runCallerOf(args), {
        task: args.task,
        input: args.input,
        target: args.target ?? null,
        agent: args.agent ?? null,
      }),
    stream: async args =>
      aiService().stream(await runCallerOf(args), {
        task: args.task,
        input: args.input,
        target: args.target ?? null,
        agent: args.agent ?? null,
      }),
    embed: async args =>
      aiService().embed(callerOf(args), {
        texts: args.texts,
        agent: args.agent ?? null,
      }),
    checkBulkJob: async args => aiService().checkBulkJob(callerOf(args)),
    onUsage: listener => onAIUsage(listener),
  };
}
