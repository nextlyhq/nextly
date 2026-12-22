/**
 * Core's part of the AI settings summary: who may see it in a status, and
 * what comes back.
 *
 * The summary itself is the AI package's (`AIProvider.settings`): it reads
 * its config and its own records. Core holds only the rule every door
 * shares and the boundary: the status was asked for it, AI is configured,
 * the caller may manage AI's settings (the status's own `permissions.manage`,
 * decided by core's one AI access decision), and the provider's answer is
 * read as outside input, holding no key. Anyone else's status carries no
 * summary, and the provider isn't asked.
 *
 * @experimental The contract settles as the first AI feature exercises it.
 * @module domains/ai/ai-settings-summary
 */
import { z } from "zod";

import { NextlyError } from "../../errors/nextly-error";

import {
  AI_KEY_SOURCES,
  AI_KEY_VARIABLE_PATTERN,
  AI_TASK_OWNER_MAX_LENGTH,
  AI_MODEL_ROLES,
  type AIProvider,
  type AISettingsSummary,
  type AIStatus,
} from "./ai-contract";
import { startedAIProvider } from "./ai-key-test";

/** A name or a model as the summary carries it. */
const NAME = z.string().min(1).max(200);

/** A whole number of millionths of a dollar, zero or more. */
const MICRO_USD = z.number().int().min(0).max(Number.MAX_SAFE_INTEGER);

const TARGET = z.strictObject({ provider: NAME, model: NAME });

const ROLE = z.strictObject({
  provider: NAME,
  model: NAME,
  setIn: z.enum(["config", "settings"]),
  fallback: TARGET.nullable(),
});

/**
 * A provider's summary, read as outside input. Strict, so a provider that
 * adds a field (a key's last characters, a key itself) is refused rather
 * than passed on to a person or an agent. The command line reads a live
 * site's summary with it too, so both read one shape.
 *
 * @experimental
 */
export const AI_SETTINGS_SUMMARY_SCHEMA = z.strictObject({
  // As many providers as the config names: it sets no limit of its own.
  providers: z.array(
    z.strictObject({
      id: NAME,
      kind: NAME,
      key: z.enum(AI_KEY_SOURCES),
      // The AI package's own rule for the name, so every name its config
      // takes is read here too.
      variable: z.string().regex(AI_KEY_VARIABLE_PATTERN).nullable(),
      proposed: z.partialRecord(z.enum(AI_MODEL_ROLES), NAME),
    })
  ),
  kinds: z
    .array(
      z.strictObject({
        kind: NAME,
        keyOnly: z.boolean(),
        configLines: z.array(z.string().min(1).max(500)).max(20),
      })
    )
    .max(50),
  roles: z.strictObject(
    Object.fromEntries(
      AI_MODEL_ROLES.map(role => [role, ROLE.nullable()])
    ) as Record<(typeof AI_MODEL_ROLES)[number], z.ZodNullable<typeof ROLE>>
  ),
  storedKeys: z.boolean(),
  budgets: z
    .array(
      z.strictObject({
        scope: z.enum(["site", "per-person", "task"]),
        // A task's owner as the budgets name it: a package's name.
        task: z
          .strictObject({
            owner: z.string().min(1).max(AI_TASK_OWNER_MAX_LENGTH),
            name: NAME,
          })
          .nullable(),
        limitMicroUsd: MICRO_USD,
        usedMicroUsd: MICRO_USD.nullable(),
      })
    )
    .max(1_000),
  month: z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/),
  spentMicroUsd: MICRO_USD,
});

/** What the summary reads besides the status: the started provider. */
export interface AISettingsSummaryDeps {
  provider(): AIProvider | undefined;
}

const PROCESS_DEPS: AISettingsSummaryDeps = { provider: startedAIProvider };

/**
 * `status` with the AI settings summary, where its caller may see one: AI is
 * configured, the status says they may manage AI's settings, and the
 * provider gives a summary. Otherwise `status` as it is, and the provider is
 * not asked.
 *
 * @throws NextlyError (`INTERNAL_ERROR`) for a summary that isn't one.
 */
export async function withAISettings(
  status: AIStatus,
  deps: AISettingsSummaryDeps = PROCESS_DEPS
): Promise<AIStatus> {
  // Preconditions, before the provider is asked anything.
  if (!status.configured) return status;
  const provider = deps.provider();
  if (!status.permissions.manage) {
    // Which permission they lack, as the provider names it: its declared
    // permissions are read, nothing is asked of it.
    const manage = provider?.permissions.manage;
    return manage === undefined
      ? status
      : {
          ...status,
          settingsPermission: `${manage.action}-${manage.resource}`,
        };
  }
  if (provider?.settings === undefined) return status;
  const parsed = AI_SETTINGS_SUMMARY_SCHEMA.safeParse(
    await provider.settings()
  );
  if (!parsed.success) {
    throw NextlyError.internal({
      logContext: {
        reason: "ai-settings-summary-unreadable",
        // Where it went wrong, never what it held.
        paths: parsed.error.issues.map(issue => issue.path.join(".")),
      },
    });
  }
  const settings: AISettingsSummary = parsed.data;
  return { ...status, settings };
}
