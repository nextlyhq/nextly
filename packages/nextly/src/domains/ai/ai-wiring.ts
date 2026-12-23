/**
 * Core's AI service over the real process: the provider boot recorded, the
 * environment switch, the recorded tasks, and the access decision the REST
 * routes ask, so one caller gets one answer through either door.
 *
 * @module domains/ai/ai-wiring
 */
import { z } from "zod";

import {
  registeredReadLanguagesFor,
  registeredWriteLanguagesFor,
  withRuleLanguage,
} from "../../auth/access/rule-language";
import {
  type AuthContext,
  authorizeCaller,
  authorizeCallerForAny,
  isErrorResponse,
} from "../../auth/middleware";
import { toNextlyAuthError } from "../../auth/middleware/to-nextly-error";
import { getService } from "../../di/service-access";
import { NextlyError } from "../../errors/nextly-error";
import { registeredAITask } from "../../plugins/ai-tasks/registry";
import {
  aiProviderPermissions,
  capabilityProvider,
  permissionKey,
} from "../../plugins/capabilities";
import { wrapCollectionsForPlugin } from "../../plugins/service-opts";
import { buildPluginServicesNamespace } from "../../plugins/services/plugin-services-registry";
import { appLocalization, configuredLocales } from "../i18n/configured-locales";

import {
  AI_CAPABILITY,
  AI_SERVICE,
  type AIProvider,
  type AIRunTarget,
} from "./ai-contract";
import { refuseRuledFieldParts } from "./ai-run-field-parts";
import { refuseSharedInLanguage } from "./ai-run-language";
import { createAIService, type AIService } from "./ai-service";
import { aiQuietPluginsOfBoot, aiTurnedOff } from "./ai-switch";
import { recordedAITasks } from "./ai-task-list";
import { emitAIUsage } from "./ai-usage-events";

/** A permission the provider declares, as stored: a kebab-case action and resource. */
const permissionRef = z.object({
  action: z.string().regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/),
  resource: z.string().regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/),
});

/** The provider's declared permissions: one for each of the three. */
const declaredPermissions = z.object({
  use: permissionRef,
  bulk: permissionRef,
  manage: permissionRef,
});

/**
 * True for a value shaped like a provider: the four calls core makes, and a
 * permission for each of the three things a person may do with AI.
 */
function isAIProvider(value: unknown): value is AIProvider {
  if (typeof value !== "object" || value === null) return false;
  const candidate = value as Record<string, unknown>;
  return (
    ["status", "run", "stream", "embed"].every(
      name => typeof candidate[name] === "function"
    ) && declaredPermissions.safeParse(candidate.permissions).success
  );
}

/**
 * The started "ai" provider, or undefined when no plugin provides it.
 *
 * Read from the provider record boot keeps, never from the configuration, so
 * a plugin that did not start is never asked.
 *
 * @throws NextlyError when the provider's service is not a provider.
 */
function startedProvider(): AIProvider | undefined {
  const plugin = capabilityProvider(AI_CAPABILITY);
  if (plugin === undefined) return undefined;
  const service = buildPluginServicesNamespace()[plugin]?.[AI_SERVICE];
  if (!isAIProvider(service)) {
    throw NextlyError.internal({
      logContext: {
        plugin,
        reason: `"${AI_SERVICE}" service lacks status, run, stream, embed or its permissions`,
      },
    });
  }
  // Each permission the service names must be one the provider contributes:
  // one owned by core or another plugin would let everyone holding it use AI,
  // and one never contributed could never be granted.
  const contributed = aiProviderPermissions();
  const foreign = Object.values(service.permissions).filter(
    permission => !contributed.has(permissionKey(permission))
  );
  if (foreign.length > 0) {
    throw NextlyError.internal({
      logContext: {
        plugin,
        reason: `"${AI_SERVICE}" service names permissions the plugin does not contribute`,
        permissions: foreign.map(p => `${p.action}-${p.resource}`),
      },
    });
  }
  return service;
}

/**
 * The content routes' decision on one target, for a run or a status, asked
 * in the language the target names as a read or a save in it is asked: a
 * rule that allows a translator one language answers for that language.
 * A target naming none is asked as before.
 */
function targetDecision(
  caller: AuthContext,
  action: "read" | "update",
  target: AIRunTarget
) {
  const decide = () =>
    authorizeCaller(
      caller,
      action,
      target.collection,
      target.id === undefined ? "all" : "one"
    );
  if (target.locale === undefined) return decide();
  return withRuleLanguage(
    action === "read"
      ? registeredReadLanguagesFor(target.locale)
      : registeredWriteLanguagesFor(target.locale),
    decide
  );
}

let service: AIService | undefined;

/** Core's AI service, built once per module evaluation over the real process. */
export function aiService(): AIService {
  service ??= createAIService({
    provider: startedProvider,
    turnedOff: () => aiTurnedOff(),
    // The boot's record, beside the lock it was judged by.
    quietPlugins: () => aiQuietPluginsOfBoot(),
    tasks: recordedAITasks,
    // The grant alone, as the any-of gates ask: the three AI permissions sit
    // on system resources, which no entity's access rule speaks for.
    holds: async (caller, permission) =>
      !isErrorResponse(await authorizeCallerForAny(caller, [permission])),
    // The same question, answered with the refusal REST gives: named for the
    // permission's one resource, so it reads "You can't use AI.".
    requirePermission: async (caller, permission) => {
      const decision = await authorizeCallerForAny(caller, [permission]);
      if (isErrorResponse(decision)) throw toNextlyAuthError(decision);
    },
    // The content routes' own decision, so a caller naming one entry it may
    // not read is answered as if it were missing, exactly as REST answers.
    authorizeTarget: async (caller, action, target) => {
      const decision = await targetDecision(caller, action, target);
      if (isErrorResponse(decision)) throw toNextlyAuthError(decision);
      // A result written beside one field in one language may set only that
      // language's part: one for a field every language shares is refused
      // before the provider is asked.
      if (action === "update" && target.field !== undefined) {
        await refuseSharedInLanguage(
          wrapCollectionsForPlugin(getService("collectionService")),
          target,
          [target.field]
        );
        // A result for a field whose parts have edit rules of their own
        // couldn't be stored whole: refused before the provider is asked,
        // for a suggestion as for a draft.
        await refuseRuledFieldParts(target.collection, [target.field]);
      }
    },
    // The same decision, read as yes or no: a status asks it for every task
    // and refuses nobody, so nothing is recorded as a refusal.
    mayTarget: async (caller, action, target) =>
      !isErrorResponse(await targetDecision(caller, action, target)),
    emit: emitAIUsage,
    now: () => new Date(),
    // The shapes the task registry recorded for the task, checked at the run.
    declaration: task => registeredAITask(task.owner, task.name),
    // The collection service as every plugin is handed it, so a run's reads
    // pass the gate a plugin's reads as a person pass, and the Singles
    // service, resolved on a run's first Single read. Asked per run, so a
    // process that has restarted its services reads through the new ones.
    // The site's languages as they are now, which a run's target may name.
    locales: configuredLocales,
    defaultLocale: () => appLocalization()?.defaultLocale ?? null,
    contentSources: () => ({
      content: wrapCollectionsForPlugin(getService("collectionService")),
      singles: () => getService("singleEntryService"),
    }),
  });
  return service;
}
