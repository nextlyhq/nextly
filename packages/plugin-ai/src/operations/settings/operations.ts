import {
  AI_SETTINGS_SUMMARY_SCHEMA,
  defineOperation,
  type PluginContext,
  NextlyError,
  type OperationDefinition,
  type OperationEffects,
} from "@nextlyhq/plugin-sdk";
import { eq } from "@nextlyhq/plugin-sdk/db";
import {
  AI_KEY_INPUT_VARIABLE,
  AI_MODEL_ROLES,
  AI_SETTINGS_OPERATIONS,
  type AIClearRoleInput,
  type AIRemoveKeyInput,
  type AISaveKeyInput,
  type AISetBudgetsInput,
  type AISetRoleInput,
} from "nextly/ai-contract";
import { z } from "zod";

import { microToUsd, usdToMicro } from "../../budgets/money";
import { alertBudgetsSaved } from "../../budgets/notices";
import { NO_BUDGETS } from "../../budgets/rules";
import {
  BUDGETS_KEY,
  budgetsToReplace,
  saveBudgets,
} from "../../budgets/store";
import { MANAGE_AI_SETTINGS } from "../../keys/routes";
import { monthOf } from "../../ledger/month";
import { ledgerOf } from "../../ledger/started";
import type { AIRuntime } from "../../runtime";
import { settings } from "../../schema/tables";

import { settingsSiteOf } from "./started";
import { settingsSummary } from "./summary";

/** Every settings operation asks for "Manage AI settings", as the settings' routes do. */
const MANAGE = { kind: "permission", name: MANAGE_AI_SETTINGS } as const;

/**
 * Where the settings operations run: this machine's door, as its local
 * owner (where `nextly ai setup` runs them), and a live site's command
 * door. Never the chat door: a chat app reaches AI's settings through
 * neither (`chatExposed` is left off).
 */
const DOORS = ["local", "site"] as const;

const READS: OperationEffects = {
  destroys: false,
  idempotent: true,
  outside: false,
  spendsAi: false,
};

/** A setting saved over another: the Activity log keeps the change, and the setting can be set again. */
const SETS: OperationEffects = {
  destroys: false,
  idempotent: true,
  outside: false,
  spendsAi: false,
};

/** A setting removed: it can be set again, so nothing is lost for good. */
const CLEARS: OperationEffects = {
  destroys: true,
  idempotent: true,
  outside: false,
  spendsAi: false,
};

/** Who changed a setting, for the Activity log: the person the run acts as. */
function actorOf(access: { kind: string; person?: { id: string } }): string {
  if (access.kind === "person" && access.person !== undefined) {
    return access.person.id;
  }
  // The run path runs these only as a person: they need a permission.
  throw NextlyError.forbidden({
    logContext: { reason: "ai-settings-no-person" },
  });
}

/** A provider's or a model's name, as the role store takes it. */
const PROVIDER_ID = z.string().min(1).max(40);
const MODEL = z.string().min(1).max(200);
const ROLE = z.enum(AI_MODEL_ROLES);

const TARGET = z.object({ provider: z.string(), model: z.string() });

/** A dollar amount as `--site-usd 20` takes it, or `none` for no budget. */
const USD_OR_NONE = z
  .string()
  .max(32)
  .refine(text => text === "none" || usdToMicro(text) !== null, {
    message:
      'a dollar amount, 0 or more, with at most 6 decimal places, or "none"',
  });

/** One role's model after a change, or null where none serves it now. */
const ROLE_RESULT = z.object({
  role: ROLE,
  model: z
    .object({
      provider: z.string(),
      model: z.string(),
      setIn: z.enum(["config", "settings"]),
      fallback: TARGET.nullable(),
    })
    .nullable(),
});

/** The two budgets a person sets from the command line, in dollars, or null for none. */
const BUDGETS_RESULT = z.object({
  siteUsd: z.string().nullable(),
  perPersonUsd: z.string().nullable(),
});

/** A provider's key after a change: where it comes from now, never any part of it. */
const KEY_RESULT = z.object({
  provider: z.string(),
  key: z.enum(["environment", "stored", "stored-unreadable", "none"]),
});

/** A role's model now, as the summary resolves it. */
async function roleNow(
  runtime: AIRuntime,
  role: (typeof AI_MODEL_ROLES)[number]
) {
  const summary = await settingsSummary(runtime, settingsSiteOf(runtime));
  const now = summary.roles[role];
  // The fallback with the rest: a plan's target holds every value the
  // change depends on, so a request waiting for approval goes out of date
  // when only the fallback changed.
  return now === null
    ? null
    : {
        provider: now.provider,
        model: now.model,
        setIn: now.setIn,
        fallback: now.fallback,
      };
}

/** A provider's key source now, never the key. */
async function keyNow(runtime: AIRuntime, provider: string) {
  const views = await settingsSiteOf(runtime).keys.views();
  const view = views.find(each => each.provider === provider);
  // Where it comes from, and which save the saved key is: a revision a
  // plan's target holds, so a key saved or replaced while a change waits for
  // approval puts that change out of date. Never the key, nor any part of it.
  return {
    source: view?.source ?? "none",
    revision: view?.saved?.revision ?? null,
  };
}

/**
 * Makes sure the budgets row exists, holding no budgets where there was
 * none (which reads as none set, as before), so a change can lock it.
 */
async function ensureBudgetsRow(db: PluginContext["db"]): Promise<void> {
  const table = db.table(settings);
  const row = await db
    .select(settings)
    .where(eq(table.key, BUDGETS_KEY))
    .first();
  if (row !== null) return;
  try {
    await db.insert(settings, {
      key: BUDGETS_KEY,
      value: NO_BUDGETS,
      updatedBy: null,
    });
  } catch {
    // Another change made it first: there is a row to lock either way.
  }
}

/** A budget in micro-dollars as a person reads it: dollars, or null for none. */
function usdOf(micro: number | null): string | null {
  return micro === null ? null : microToUsd(micro);
}

/**
 * The AI settings' operations, which `nextly ai setup` and `nextly ai
 * status` run on this machine's door and a live site's command door (not
 * commands of their own yet), under core's `ai` noun: the summary, each
 * role's model, the site's and each person's monthly budget, and a
 * provider's saved key. Each
 * asks for "Manage AI settings" and none is seen by chat apps.
 *
 * Their levels: each change is a site-settings change, `change`, which an
 * approval asks of in a chat and never on the approval page. A role's model
 * (and its fallback) can send content to a different provider, which is
 * changing where data is sent; that is `change` too, and the operations that
 * can do it are named in {@link SENDS_TO_ANOTHER_PROVIDER}, so the approval
 * rules can tell them apart should they ever weigh the two differently.
 * There is no provider or address operation: providers and their addresses
 * live in the site's config alone.
 */
export function settingsOperations(runtime: AIRuntime): OperationDefinition[] {
  const show = defineOperation({
    id: AI_SETTINGS_OPERATIONS.show,
    version: 1,
    command: ["ai", "settings"],
    aliases: [],
    summary:
      "Show the AI settings: providers, keys' sources, roles and budgets",
    description:
      "Shows each AI provider and where its key comes from (the server's environment, saved here, or nowhere; never the key, nor any part of it), the model proposed and set for each role, whether keys may be saved here, the monthly budgets and this month's estimated spend. Reads the config and the site's records: it calls no AI provider and spends nothing.",
    input: z.object({}),
    // The summary schema core reads it with: one shape, published as is.
    output: AI_SETTINGS_SUMMARY_SCHEMA,
    level: "read",
    effects: READS,
    doors: [...DOORS],
    permission: MANAGE,
    dryRun: false,
    long: false,
    examples: [{ summary: "The AI settings", input: {} }],
    exitCodes: [],
    stability: "experimental",
    run: () => settingsSummary(runtime, settingsSiteOf(runtime)),
  });

  const setRole = defineOperation({
    id: AI_SETTINGS_OPERATIONS.setRole,
    version: 1,
    command: ["ai", "roles", "set"],
    aliases: [],
    summary: "Set the model a role uses",
    description:
      'Saves the model an AI role uses, on a configured provider, with an optional fallback on another provider (in --data: {"fallback":{"provider":"...","model":"..."}}). Refused for a role the config sets, a provider the config doesn\'t name, or a model the dated list knows can\'t serve the role. A fallback sends content to a second provider when the first fails. Sends nothing to a provider.',
    // The contract's shape, which core sends.
    input: z.object({
      role: ROLE,
      provider: PROVIDER_ID,
      model: MODEL,
      fallback: z.object({ provider: PROVIDER_ID, model: MODEL }).optional(),
    }) satisfies z.ZodType<AISetRoleInput>,
    output: ROLE_RESULT,
    level: "change",
    effects: SETS,
    doors: [...DOORS],
    permission: MANAGE,
    dryRun: true,
    long: false,
    examples: [
      {
        summary: "Use an OpenAI model for the fast role",
        input: { role: "fast", provider: "openai", model: "gpt-4.1-mini" },
      },
    ],
    exitCodes: [],
    stability: "experimental",
    plan: async (_context, input) => {
      // The save's own checks, writing nothing: a model that can't serve the
      // role is refused at the plan, before anything else is written.
      settingsSiteOf(runtime).roles.check({
        role: input.role,
        mapping: {
          provider: input.provider,
          model: input.model,
          ...(input.fallback === undefined ? {} : { fallback: input.fallback }),
        },
      });
      return {
        steps: [
          `Set the ${input.role} role's model to ${input.provider} · ${input.model}` +
            (input.fallback === undefined
              ? ""
              : `, falling back to ${input.fallback.provider} · ${input.fallback.model}`),
        ],
        triggers: [],
        target: { role: input.role, now: await roleNow(runtime, input.role) },
        removesForGood: false,
      };
    },
    run: async (context, input) => {
      await settingsSiteOf(runtime).roles.set({
        role: input.role,
        mapping: {
          provider: input.provider,
          model: input.model,
          ...(input.fallback === undefined ? {} : { fallback: input.fallback }),
        },
        actorUserId: actorOf(context.access),
        via: "cli",
      });
      return { role: input.role, model: await roleNow(runtime, input.role) };
    },
  });

  const clearRole = defineOperation({
    id: AI_SETTINGS_OPERATIONS.clearRole,
    version: 1,
    command: ["ai", "roles", "clear"],
    aliases: [],
    summary: "Clear the model saved for a role",
    description:
      "Removes the model saved for an AI role in the AI settings, so no model serves it until one is set again. Refused for a role the config sets. Sends nothing to a provider.",
    input: z.object({ role: ROLE }) satisfies z.ZodType<AIClearRoleInput>,
    output: ROLE_RESULT,
    level: "change",
    effects: CLEARS,
    doors: [...DOORS],
    permission: MANAGE,
    dryRun: true,
    long: false,
    examples: [{ summary: "Clear the vision role", input: { role: "vision" } }],
    exitCodes: [],
    stability: "experimental",
    plan: async (_context, input) => ({
      steps: [`Clear the model saved for the ${input.role} role`],
      triggers: [],
      target: { role: input.role, now: await roleNow(runtime, input.role) },
      removesForGood: false,
    }),
    run: async (context, input) => {
      await settingsSiteOf(runtime).roles.clear({
        role: input.role,
        actorUserId: actorOf(context.access),
        via: "cli",
      });
      return { role: input.role, model: await roleNow(runtime, input.role) };
    },
  });

  const setBudgets = defineOperation({
    id: AI_SETTINGS_OPERATIONS.setBudgets,
    version: 1,
    command: ["ai", "budgets", "set"],
    aliases: [],
    summary: "Set the site's and each person's monthly AI budget",
    description:
      "Sets the site's monthly AI budget and the one each person has, in US dollars of estimated cost, or \"none\" to remove one. A budget left out is kept, and so is every task's. None is set on a new site. Sends nothing to a provider.",
    input: z
      .object({
        siteUsd: USD_OR_NONE.optional(),
        perPersonUsd: USD_OR_NONE.optional(),
      })
      .refine(
        input =>
          input.siteUsd !== undefined || input.perPersonUsd !== undefined,
        { message: "give siteUsd, perPersonUsd or both" }
      ) satisfies z.ZodType<AISetBudgetsInput>,
    output: BUDGETS_RESULT,
    level: "change",
    effects: SETS,
    doors: [...DOORS],
    permission: MANAGE,
    dryRun: true,
    long: false,
    examples: [
      { summary: "A $20 monthly site budget", input: { siteUsd: "20" } },
    ],
    exitCodes: [],
    stability: "experimental",
    plan: async (_context, input) => {
      const before = await budgetsToReplace(settingsSiteOf(runtime).db);
      const said = (what: string, given: string | undefined) =>
        given === undefined
          ? []
          : [
              given === "none"
                ? `Remove the ${what} monthly budget`
                : `Set the ${what} monthly budget to $${given}`,
            ];
      return {
        steps: [
          ...said("site's", input.siteUsd),
          ...said("per-person", input.perPersonUsd),
        ],
        triggers: [],
        target: {
          siteUsd: usdOf(before.site),
          perPersonUsd: usdOf(before.perPerson),
        },
        removesForGood: false,
      };
    },
    run: async (context, input) => {
      const site = settingsSiteOf(runtime);
      const next = (given: string | undefined, kept: number | null) =>
        given === undefined ? usdOf(kept) : given === "none" ? null : given;
      // The row exists before it is locked: a lock on a row that isn't there
      // locks nothing, and two first saves would each write over the other.
      await ensureBudgetsRow(site.db);
      // Read and written in one transaction, the row locked at the read, so
      // two changes at once each keep what the other set.
      const { before, after } = await site.db.transaction(async tx => {
        await tx
          .select(settings)
          .where(eq(tx.table(settings).key, BUDGETS_KEY))
          .lock("update")
          .first();
        const read = await budgetsToReplace(tx);
        const saved = await saveBudgets(
          tx,
          {
            site: next(input.siteUsd, read.site),
            perPerson: next(input.perPersonUsd, read.perPerson),
            // Every task's budget kept as it is.
            tasks: read.tasks.map(task => ({
              owner: task.owner,
              name: task.name,
              limitUsd: microToUsd(task.limitMicroUsd),
            })),
          },
          actorOf(context.access),
          read
        );
        return { before: read, after: saved };
      });
      // This month's budget alerts brought in line, as the settings' save does.
      const ledger = ledgerOf(runtime);
      if (ledger !== undefined) {
        await alertBudgetsSaved(
          ledger,
          runtime,
          monthOf(new Date()),
          before,
          after
        );
      }
      return {
        siteUsd: usdOf(after.site),
        perPersonUsd: usdOf(after.perPerson),
      };
    },
  });

  const saveKey = defineOperation({
    id: AI_SETTINGS_OPERATIONS.saveKey,
    version: 1,
    command: ["ai", "keys", "save"],
    aliases: [],
    summary: "Save a provider's key here, sealed",
    description: `Saves an AI provider's key in the AI settings, sealed under the site's secret. The key is never a flag or a --data key: give it on standard input with --key-stdin, or in ${AI_KEY_INPUT_VARIABLE}. A key on the server (the provider's environment variable) is recommended and wins over a saved one. Refused when the config sets storedKeys: false, or the site has no NEXTLY_SECRET. Answers where the key comes from now, never any part of it. Sends nothing to a provider.`,
    input: z.object({
      provider: PROVIDER_ID,
      key: z.string().min(1).max(1_000),
    }) satisfies z.ZodType<AISaveKeyInput>,
    output: KEY_RESULT,
    level: "change",
    effects: SETS,
    doors: [...DOORS],
    permission: MANAGE,
    dryRun: true,
    long: false,
    secretInputs: [{ field: "key", env: AI_KEY_INPUT_VARIABLE }],
    examples: [
      {
        summary: "Save OpenAI's key, read from standard input",
        input: { provider: "openai", key: "YOUR-KEY-FROM-STDIN" },
      },
    ],
    exitCodes: [],
    stability: "experimental",
    // The plan names the provider alone: never the key.
    plan: async (_context, input) => ({
      steps: [`Save a key for ${input.provider}, sealed`],
      triggers: [],
      target: {
        provider: input.provider,
        key: await keyNow(runtime, input.provider),
      },
      removesForGood: false,
    }),
    run: async (context, input) => {
      const view = await settingsSiteOf(runtime).keys.save({
        provider: input.provider,
        key: input.key,
        actorUserId: actorOf(context.access),
        via: "cli",
      });
      return { provider: view.provider, key: view.source };
    },
  });

  const removeKey = defineOperation({
    id: AI_SETTINGS_OPERATIONS.removeKey,
    version: 1,
    command: ["ai", "keys", "remove"],
    aliases: [],
    summary: "Remove a provider's saved key",
    description:
      "Removes the key saved here for an AI provider; a key on the server stays. Answers where the key comes from now. Sends nothing to a provider.",
    input: z.object({
      provider: PROVIDER_ID,
    }) satisfies z.ZodType<AIRemoveKeyInput>,
    output: KEY_RESULT,
    level: "change",
    effects: CLEARS,
    doors: [...DOORS],
    permission: MANAGE,
    dryRun: true,
    long: false,
    examples: [
      { summary: "Remove OpenAI's saved key", input: { provider: "openai" } },
    ],
    exitCodes: [],
    stability: "experimental",
    plan: async (_context, input) => ({
      steps: [`Remove the key saved for ${input.provider}`],
      triggers: [],
      target: {
        provider: input.provider,
        key: await keyNow(runtime, input.provider),
      },
      removesForGood: false,
    }),
    run: async (context, input) => {
      const view = await settingsSiteOf(runtime).keys.remove({
        provider: input.provider,
        actorUserId: actorOf(context.access),
        via: "cli",
      });
      return { provider: view.provider, key: view.source };
    },
  });

  return [show, setRole, clearRole, setBudgets, saveKey, removeKey];
}

/**
 * The settings operations that can send content to a provider other than
 * the one it goes to now: a role's model, and its fallback. Changing where
 * data is sent is a chat yes, as every settings change is; named here so the
 * levels test holds them to it.
 */
export const SENDS_TO_ANOTHER_PROVIDER: readonly string[] = Object.freeze([
  AI_SETTINGS_OPERATIONS.setRole,
]);
