/**
 * Core's part of a key test: who may ask for one, and what comes back.
 *
 * The test itself is the AI package's (`AIProvider.test`): which providers and
 * roles it checks, and how. Core holds only the precondition every door shares
 * and the boundary: AI is configured, the caller may manage AI's settings
 * (asked of core's one AI access decision, with the permission the provider
 * says stands for "manage"), and the provider's report is read as outside
 * input. A caller who may not is refused before the provider is asked, so a
 * refused test sends nothing and spends nothing.
 *
 * Trusted server code (no person) is let through, as every trusted AI call
 * is: core's AI service answers that trusted code holds every AI permission
 * (`holds` in `ai-service.ts`).
 *
 * @experimental The contract settles as the first AI feature exercises it.
 * @module domains/ai/ai-key-test
 */
import { z } from "zod";

import { NextlyError } from "../../errors/nextly-error";
import { capabilityProvider } from "../../plugins/capabilities";
import { buildPluginServicesNamespace } from "../../plugins/services/plugin-services-registry";

import {
  AI_CAPABILITY,
  AI_KEY_TEST_RESULTS,
  AI_MODEL_ROLES,
  AI_SERVICE,
  type AIKeyTestReport,
  type AIProvider,
  type AIRunStartedBy,
  type AIStatus,
} from "./ai-contract";
import type { AICaller } from "./ai-service";
import { aiService } from "./ai-wiring";
import { runAttribution } from "./run-attribution";

/** What a key test reads besides its caller. */
export interface AIKeyTestDeps {
  /** Core's AI status for the caller: whether AI is configured, and what they may do. */
  status(caller: AICaller): Promise<AIStatus>;
  /** The started provider's service, once the status has found it configured. */
  provider(): AIProvider | undefined;
}

/** What a key test is asked: how it says it started, as attribution only. */
export interface AIKeyTestArgs {
  readonly startedBy?: AIRunStartedBy;
}

/** The longest text one line of a report may carry. */
const TEXT_MAX = 2_000;

/** One line of a report, read as outside input. */
const CHECK = z.strictObject({
  kind: z.enum(["provider", "role"]),
  provider: z.string().min(1).max(100),
  role: z.enum(AI_MODEL_ROLES).nullable(),
  fallback: z.boolean(),
  model: z.string().min(1).max(200).nullable(),
  result: z.enum(AI_KEY_TEST_RESULTS),
  message: z.string().min(1).max(TEXT_MAX),
  code: z
    .string()
    .regex(/^[A-Z][A-Z0-9_]{1,99}$/)
    .nullable(),
  docs: z.string().url().max(TEXT_MAX).nullable(),
  ms: z.number().int().min(0).nullable(),
  costMicroUsd: z.number().int().min(0).nullable(),
});

/** A provider's report, read as outside input: at most a line per provider and role, and a few more. */
const REPORT = z.strictObject({ checks: z.array(CHECK).max(200) });

/** The refusal for a site where AI is not configured, keyed by the status's reason. */
function notConfigured(reason: AIStatus["reason"]): NextlyError {
  return NextlyError.serviceUnavailable({
    publicMessage:
      reason === "turned-off"
        ? "AI is turned off for this site, so its keys can't be tested."
        : "AI isn't set up on this site, so there are no keys to test.",
    // The same reasons core's AI service refuses a run with, so every door
    // reads the two causes alike.
    logContext: {
      reason: reason === "turned-off" ? "ai-turned-off" : "ai-no-ai-package",
    },
  });
}

/**
 * The refusal for a caller who may not manage AI's settings, naming the
 * permission as stored, as a workflow step's refusal names its own.
 */
function mayNotManage(provider: AIProvider | undefined): NextlyError {
  const manage = provider?.permissions.manage;
  return NextlyError.forbidden({
    ...(manage === undefined
      ? {}
      : {
          publicData: {
            reason: "no-permission" as const,
            permission: `${manage.action}-${manage.resource}`,
          },
        }),
    logContext: { reason: "ai-key-test-forbidden" },
  });
}

/** The refusal for a provider that has no key test: one older than this contract. */
function testUnavailable(): NextlyError {
  return NextlyError.serviceUnavailable({
    publicMessage:
      "This version of the AI package can't test keys. Upgrade it and Nextly together.",
    logContext: { reason: "ai-key-test-unavailable" },
  });
}

/**
 * The started provider's service: the status has already found it and
 * checked its shape. Shared with the settings summary, which asks the same
 * provider.
 */
export function startedAIProvider(): AIProvider | undefined {
  const plugin = capabilityProvider(AI_CAPABILITY);
  if (plugin === undefined) return undefined;
  return buildPluginServicesNamespace()[plugin]?.[AI_SERVICE] as
    | AIProvider
    | undefined;
}

const PROCESS_DEPS: AIKeyTestDeps = {
  status: caller => aiService().status(caller),
  provider: startedAIProvider,
};

/**
 * Tests the site's AI keys for `caller`: refused while AI is not configured,
 * and for a caller who may not manage AI's settings, before the provider is
 * asked anything; then the provider's report, checked.
 *
 * @throws NextlyError (`SERVICE_UNAVAILABLE`) while AI is not configured or
 *   the provider has no key test; (`FORBIDDEN`) for a caller who may not
 *   manage AI's settings; (`VALIDATION_ERROR`) for a `startedBy` claim that
 *   is none of the five; (`INTERNAL_ERROR`) for a report that isn't one.
 */
export async function testAIKeys(
  caller: AICaller,
  args: AIKeyTestArgs = {},
  deps: AIKeyTestDeps = PROCESS_DEPS
): Promise<AIKeyTestReport> {
  // How it started, checked as a run's claim is, before anything is asked.
  const attribution = runAttribution(caller, {
    agent: null,
    startedBy: args.startedBy,
    jobId: null,
  });
  // Preconditions, in order, before the provider is asked anything.
  const status = await deps.status(caller);
  if (!status.configured) throw notConfigured(status.reason);
  const provider = deps.provider();
  if (!status.permissions.manage) throw mayNotManage(provider);
  if (provider?.test === undefined) throw testUnavailable();
  const report = REPORT.safeParse(
    await provider.test({
      personId: caller?.userId ?? null,
      startedBy: attribution.startedBy,
    })
  );
  if (!report.success) {
    throw NextlyError.internal({
      logContext: {
        reason: "ai-key-test-report-unreadable",
        paths: report.error.issues.map(issue => issue.path.join(".")),
      },
    });
  }
  return report.data;
}
