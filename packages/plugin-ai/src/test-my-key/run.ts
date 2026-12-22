import { NextlyError } from "@nextlyhq/plugin-sdk";
import {
  embed,
  generateText,
  jsonSchema,
  NoObjectGeneratedError,
  Output,
} from "ai";
import {
  AI_MODEL_ROLES,
  type AIKeyTestCheck,
  type AIKeyTestReport,
  type AIKeyTestRequest,
  type AIModelRole,
} from "nextly/ai-contract";
import { z } from "zod";

import { checkSpend } from "../budgets/check";
import { tokensOfTexts } from "../budgets/rules";
import type { KeySourceKind, KeyStore, ProviderKeyView } from "../keys/store";
import { monthOf } from "../ledger/month";
import { ledgerOf, type LedgerSite } from "../ledger/started";
import { AI_PLUGIN_NAME } from "../name";
import type { ResolvedProvider } from "../options";
import { recordSpend } from "../pipeline/steps/usage";
import { keyVariable } from "../providers/catalog";
import { SDK_TELEMETRY_OFF } from "../providers/sdk-telemetry";
import type { ResolvedRole, RoleModelTarget } from "../roles/resolve";
import { noteTestedModels } from "../roles/tested";
import type { AIRuntime, RoleTarget } from "../runtime";

import { docsPageOf, type AITestCode } from "./codes";
import {
  failureOf,
  keyMissing,
  keyUnreadable,
  NOT_IN_SHAPE,
  NOT_SEEN,
  type CheckFailure,
  type FailedCheck,
} from "./failure";
import { namesTinyImageColour, tinyImage, TINY_IMAGE_TYPE } from "./image";
import { imageRoleCheck } from "./image-role";

/**
 * The name a key test is budgeted and recorded under: the package's own,
 * `test`. Not a task anyone can run: only a person who may manage AI's
 * settings starts a key test, and a task budget for it still applies.
 */
const KEY_TEST_TASK: Readonly<{ owner: string; name: string }> = {
  owner: AI_PLUGIN_NAME,
  name: "test",
};

/** Raised when what a check sends or how it is recorded changes. */
const KEY_TEST_VERSION = 1;

/** How long one check may take: one try, never retried. */
const CHECK_LIMIT_MS = 20_000;

/** The most tokens a check's answer may use: room for a short answer from a model that reasons first. */
const ANSWER_TOKENS = 200;

/** The tokens the tiny image is counted at before it is sent. */
const IMAGE_TOKENS = 100;

/** What the "fast" and "writer" roles are asked, with the shape their answer must have. */
const STRUCTURED_PROMPT =
  'This is a connection check. Answer with the JSON object {"ok": true} and nothing else.';
const STRUCTURED_SHAPE = jsonSchema<{ ok: boolean }>({
  type: "object",
  properties: { ok: { type: "boolean" } },
  required: ["ok"],
  additionalProperties: false,
});
const STRUCTURED_ANSWER = z.object({ ok: z.boolean() });

/** What the "vision" role is asked about the tiny image, whose answer must name its colour. */
const VISION_PROMPT = "Name the main colour of this image in one word.";

/** What the "embedding" role is asked to embed. */
const EMBEDDING_TEXT = "Nextly connection check";

/** Whether a role's check asks for a structured answer. */
function asksForShape(role: AIModelRole): boolean {
  return role === "fast" || role === "writer";
}

/** The tokens a role's check is estimated at, for the budgets. */
function estimateOf(role: AIModelRole): {
  tokensIn: number;
  tokensOut: number;
} {
  switch (role) {
    case "embedding":
      return { tokensIn: tokensOfTexts([EMBEDDING_TEXT]), tokensOut: 0 };
    case "vision":
      return {
        tokensIn: tokensOfTexts([VISION_PROMPT]) + IMAGE_TOKENS,
        tokensOut: ANSWER_TOKENS,
      };
    default:
      return {
        tokensIn: tokensOfTexts([
          STRUCTURED_PROMPT,
          JSON.stringify(STRUCTURED_SHAPE.jsonSchema),
        ]),
        tokensOut: ANSWER_TOKENS,
      };
  }
}

/** What one model call came back with: whether it answered as the role needs, and what it used. */
interface Asked {
  readonly answered: boolean;
  readonly tokensIn: number;
  readonly tokensOut: number;
}

/**
 * The smallest request that proves `target` answers as `role` needs: a
 * structured `{ ok }` for "fast" and "writer", a word about the tiny image
 * for "vision", a vector for "embedding". One try, stopped by `signal`.
 */
async function ask(
  role: AIModelRole,
  target: RoleTarget,
  signal: AbortSignal
): Promise<Asked> {
  const common = {
    maxRetries: 0,
    abortSignal: signal,
    telemetry: SDK_TELEMETRY_OFF,
  };
  if (role === "embedding") {
    const result = await embed({
      model: target.source.embeddingModel(target.model),
      value: EMBEDDING_TEXT,
      ...common,
    });
    return {
      answered: result.embedding.length > 0,
      tokensIn: result.usage.tokens,
      tokensOut: 0,
    };
  }
  if (role === "vision") {
    const result = await generateText({
      model: target.source.languageModel(target.model),
      messages: [
        {
          role: "user",
          content: [
            { type: "text", text: VISION_PROMPT },
            { type: "file", data: tinyImage(), mediaType: TINY_IMAGE_TYPE },
          ],
        },
      ],
      maxOutputTokens: ANSWER_TOKENS,
      ...common,
    });
    return {
      // A model that saw the image names its colour; any other answer, a
      // refusal or another colour, didn't see it.
      answered: namesTinyImageColour(result.text),
      tokensIn: result.usage.inputTokens ?? 0,
      tokensOut: result.usage.outputTokens ?? 0,
    };
  }
  try {
    const result = await generateText({
      model: target.source.languageModel(target.model),
      messages: [{ role: "user", content: STRUCTURED_PROMPT }],
      output: Output.object({ schema: STRUCTURED_SHAPE }),
      maxOutputTokens: ANSWER_TOKENS,
      ...common,
    });
    return {
      answered: STRUCTURED_ANSWER.safeParse(result.output).success,
      tokensIn: result.usage.inputTokens ?? 0,
      tokensOut: result.usage.outputTokens ?? 0,
    };
  } catch (error) {
    // An answer the SDK couldn't read as the shape asked is still an
    // answer, and what it used is known: the model doesn't do structured
    // output, which the check reports, with its cost.
    if (!NoObjectGeneratedError.isInstance(error)) throw error;
    return {
      answered: false,
      tokensIn: error.usage?.inputTokens ?? 0,
      tokensOut: error.usage?.outputTokens ?? 0,
    };
  }
}

/** One role's model to check: its own, or its fallback, on a line of its own. */
interface RoleLine {
  readonly role: AIModelRole;
  readonly fallback: boolean;
  /** The role as one target with no fallback, so only this model is asked. */
  readonly resolved: ResolvedRole;
}

/** Every mapped role's model, and each fallback after its role's own, in the roles' order. */
function roleLinesOf(
  roles: Partial<Record<AIModelRole, ResolvedRole>>
): RoleLine[] {
  const lines: RoleLine[] = [];
  for (const role of AI_MODEL_ROLES) {
    const resolved = roles[role];
    if (resolved === undefined) continue;
    const { fallback, ...own } = resolved;
    lines.push({ role, fallback: false, resolved: own });
    if (fallback !== undefined) {
      lines.push({
        role,
        fallback: true,
        resolved: { ...own, ...fallbackTarget(fallback) },
      });
    }
  }
  return lines;
}

/** A fallback as the one target its line asks. */
function fallbackTarget(fallback: RoleModelTarget): RoleModelTarget {
  return {
    provider: fallback.provider,
    model: fallback.model,
    tested: fallback.tested,
  };
}

/** What a key test is run over: the runtime, and the started keys' views. */
interface TestContext {
  readonly runtime: AIRuntime;
  readonly ledger: LedgerSite | undefined;
  readonly views: ReadonlyMap<string, ProviderKeyView>;
  readonly request: AIKeyTestRequest;
}

/** The codes that say a check failed at the provider's key. */
const KEY_CODES: ReadonlySet<AITestCode> = new Set([
  "AI_KEY_REFUSED",
  "AI_KEY_MISSING",
  "AI_KEY_UNREADABLE",
]);

/** The codes of a failure the provider gave after taking the key. */
const PAST_KEY_CODES: ReadonlySet<AITestCode> = new Set([
  "AI_MODEL_UNKNOWN",
  "AI_MODEL_NO_ACCESS",
  "AI_RATE_LIMITED",
  "AI_PROVIDER_QUOTA_USED_UP",
  "AI_STRUCTURED_OUTPUT_UNSUPPORTED",
  // The model answered, but without naming the image's colour: it was asked
  // with the key, so the key works even though the model can't see images.
  "AI_VISION_UNSUPPORTED",
  "AI_PROVIDER_REFUSED",
]);

/** A failed line, with its code's docs page. */
function failed<T extends object>(base: T, failure: CheckFailure) {
  return {
    ...base,
    result: "failed" as const,
    message: failure.message,
    code: failure.code,
    docs: failure.code === null ? null : docsPageOf(failure.code),
  };
}

/**
 * Records a check that sent something, as a run of the package's `test`:
 * its tokens, its cost at the day's price, who it was for and how it
 * ended. Answers its cost; a row that can't be written leaves the check as
 * it is, as a run's does, the recorder having logged it.
 */
async function record(
  context: TestContext,
  line: RoleLine,
  used: { tokensIn: number; tokensOut: number },
  result: "kept" | "failed"
): Promise<number | null> {
  const { ledger, runtime, request } = context;
  if (ledger === undefined) return null;
  const { provider, model } = line.resolved;
  try {
    const recorded = await recordSpend(
      ledger,
      runtime,
      {
        provider,
        model,
        ...used,
        personId: request.personId,
        ...KEY_TEST_TASK,
      },
      (at, costMicroUsd) => ({
        at,
        month: monthOf(at),
        taskOwner: KEY_TEST_TASK.owner,
        taskName: KEY_TEST_TASK.name,
        taskVersion: KEY_TEST_VERSION,
        provider,
        model,
        role: line.role,
        ...used,
        costMicroUsd,
        personId: request.personId,
        agentId: null,
        startedBy: request.startedBy,
        jobId: null,
        result,
      })
    );
    return recorded.estimatedCostMicroUsd;
  } catch {
    return null;
  }
}

/** Whether `error` stopped a check before anything could be sent: no key to send it with. */
function beforeSending(error: unknown): boolean {
  const reason = NextlyError.is(error)
    ? error.logContext?.["reason"]
    : undefined;
  return (
    reason === "ai-provider-key-missing" ||
    reason === "ai-provider-key-unreadable"
  );
}

/**
 * One role's line: held to the budgets as any run is (a refusal sends
 * nothing and records nothing), then its model asked once, then recorded.
 */
async function checkRole(
  context: TestContext,
  provider: ResolvedProvider,
  line: RoleLine
): Promise<AIKeyTestCheck> {
  const { runtime, ledger, request } = context;
  const { role } = line;
  const model = line.resolved.model;
  if (role === "image") return imageRoleCheck(provider, model, line.fallback);
  const base = {
    kind: "role" as const,
    provider: provider.id,
    role,
    fallback: line.fallback,
    model,
  };
  const keySource: KeySourceKind =
    context.views.get(provider.id)?.source ?? "none";
  const at: FailedCheck = {
    provider,
    role,
    model,
    keySource,
    storedKeys: runtime.options.storedKeys,
    structured: asksForShape(role),
    limitSeconds: CHECK_LIMIT_MS / 1000,
  };
  const none = { ms: null, costMicroUsd: null };
  if (ledger !== undefined) {
    try {
      await checkSpend(
        ledger.db,
        runtime.options.providers,
        {
          task: KEY_TEST_TASK,
          role: { provider: provider.id, model },
          personId: request.personId,
          tokens: estimateOf(role),
        },
        new Date()
      );
    } catch (error) {
      return { ...failed(base, failureOf(error, at, false)), ...none };
    }
  }
  const controller = new AbortController();
  let timedOut = false;
  const timer = setTimeout(() => {
    timedOut = true;
    controller.abort();
  }, CHECK_LIMIT_MS);
  const started = Date.now();
  try {
    const { result: asked } = await runtime.call(
      role,
      target => ask(role, target, controller.signal),
      line.resolved
    );
    const ms = Date.now() - started;
    const used = { tokensIn: asked.tokensIn, tokensOut: asked.tokensOut };
    if (!asked.answered) {
      const costMicroUsd = await record(context, line, used, "failed");
      return {
        ...failed(
          base,
          failureOf(role === "vision" ? NOT_SEEN : NOT_IN_SHAPE, at, false)
        ),
        ms,
        costMicroUsd,
      };
    }
    const costMicroUsd = await record(context, line, used, "kept");
    return {
      ...base,
      result: "passed",
      message: "The model answered as the role needs.",
      code: null,
      docs: null,
      ms,
      costMicroUsd,
    };
  } catch (error) {
    const ms = Date.now() - started;
    const failure = failureOf(error, at, timedOut);
    if (beforeSending(error)) return { ...failed(base, failure), ...none };
    const costMicroUsd = await record(
      context,
      line,
      { tokensIn: 0, tokensOut: 0 },
      "failed"
    );
    return { ...failed(base, failure), ms, costMicroUsd };
  } finally {
    clearTimeout(timer);
  }
}

/**
 * A provider's line, from its roles' lines: its key failed where one of them
 * failed at the key; accepted where one got past the key; otherwise not
 * tested. A provider no role asks is judged only by what the AI settings
 * know of its key: a saved key that no longer opens, or no key at all.
 */
function providerLine(
  provider: ResolvedProvider,
  lines: readonly AIKeyTestCheck[],
  view: ProviderKeyView | undefined,
  storedKeys: boolean
): AIKeyTestCheck {
  const base = {
    kind: "provider" as const,
    provider: provider.id,
    role: null,
    fallback: false,
    model: null,
    ms: null,
    costMicroUsd: null,
  };
  const asked = lines.filter(line => line.role !== "image");
  const keyFailure = asked.find(
    line => line.code !== null && KEY_CODES.has(line.code as AITestCode)
  );
  if (keyFailure !== undefined) {
    return {
      ...base,
      result: "failed",
      message: keyFailure.message,
      code: keyFailure.code,
      docs: keyFailure.docs,
    };
  }
  const accepted = asked.some(
    line =>
      line.result === "passed" ||
      (line.code !== null && PAST_KEY_CODES.has(line.code as AITestCode))
  );
  const notTested = (message: string): AIKeyTestCheck => ({
    ...base,
    result: "not-tested",
    message,
    code: null,
    docs: null,
  });
  if (accepted) {
    return {
      ...base,
      result: "passed",
      message: "The key was accepted.",
      code: null,
      docs: null,
    };
  }
  if (asked.length > 0) {
    return notTested(
      "Not tested: none of its models could be asked. See its roles' lines."
    );
  }
  if (view?.source === "stored-unreadable") {
    return failed(base, keyUnreadable(provider));
  }
  if (
    view?.source === "none" &&
    provider.kind !== "bedrock" &&
    keyVariable(provider) !== null
  ) {
    return failed(base, keyMissing(provider, storedKeys));
  }
  return notTested(
    `Not tested: no role asks "${provider.id}" for anything, so its key wasn't tried.`
  );
}

/**
 * Tests every configured provider's key and every mapped role's model, each
 * fallback on a line of its own: each provider's lines one after another, so
 * a low rate limit isn't met by the test itself, and the providers at once.
 * Every check is held to the budgets and recorded in the usage ledger as the
 * package's `test`, as any run is. A model that passes loses its untested
 * mark in the AI settings.
 *
 * The report names providers, roles, models, the variable a key is read
 * from and a provider's address at most: never a key, nor anything a
 * provider answered.
 */
export async function runKeyTest(
  runtime: AIRuntime,
  keys: KeyStore,
  request: AIKeyTestRequest
): Promise<AIKeyTestReport> {
  const providers = runtime.options.providers;
  const views = new Map(
    (await keys.views()).map(view => [view.provider, view])
  );
  const context: TestContext = {
    runtime,
    ledger: ledgerOf(runtime),
    views,
    request,
  };
  const lines = roleLinesOf(await runtime.roles());
  const byProvider = new Map<string, AIKeyTestCheck[]>();
  await Promise.all(
    providers.map(async provider => {
      const checks: AIKeyTestCheck[] = [];
      for (const line of lines) {
        if (line.resolved.provider !== provider.id) continue;
        checks.push(await checkRole(context, provider, line));
      }
      byProvider.set(provider.id, checks);
    })
  );
  // The roles' lines in the roles' order, whichever provider finished first.
  const roleChecks = lines.flatMap(line => {
    const checks = byProvider.get(line.resolved.provider) ?? [];
    const found = checks.find(
      check => check.role === line.role && check.fallback === line.fallback
    );
    return found === undefined ? [] : [found];
  });
  const providerChecks = providers.map(provider =>
    providerLine(
      provider,
      byProvider.get(provider.id) ?? [],
      views.get(provider.id),
      runtime.options.storedKeys
    )
  );
  // Each model that answered a role's check, with that role: it is tested
  // for that role alone. The image role's check asks no model.
  const passed = roleChecks.flatMap(check =>
    check.result === "passed" &&
    check.role !== null &&
    check.role !== "image" &&
    check.model !== null
      ? [{ provider: check.provider, model: check.model, role: check.role }]
      : []
  );
  if (context.ledger !== undefined && passed.length > 0) {
    // Best-effort: a mark that can't be saved leaves the report as it is.
    await noteTestedModels(context.ledger.db, passed, request.personId).catch(
      () => undefined
    );
  }
  return { checks: [...providerChecks, ...roleChecks] };
}
