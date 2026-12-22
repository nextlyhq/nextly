/**
 * `nextly api-keys request`: an agent asks for a new API key on a site, and the person it acts for
 * makes it by approving the request on the site's approval page (`--site <name>`).
 *
 * The run is always held for the approval page, on every site, staging and preview included
 * (`pageOnly`): a key hands control over, so it waits for the one yes an agent can't give itself.
 * Approved there, the key is made through the site's key service, owned by the request's person and
 * always marked as an agent's, and its secret is handed over once, to the approving person on the
 * page (`handsOver`). It is never in the run's result: the stored request, the door's answer, the
 * agent's `approvals get` and `--json` hold only the key's id, prefix, name and who holds it. The
 * person then adds the key where the agent runs.
 *
 * What the key may do is the same choice the keys screen offers: the person's reads, everything the
 * person may do, or a role's rights, never above the person's own. The plan names those rights in
 * full, says when a key has full access, and says the key ends 30 days after it is made unless a
 * shorter or longer term is asked for; no key from a request is unlimited.
 *
 * @module operations/core/api-keys
 * @experimental
 */
import { z } from "zod";

import { NextlyError } from "../../../errors/nextly-error";
import {
  defineOperation,
  type OperationApiKeyExpiry,
  type OperationApiKeysContext,
  type OperationContext,
  type OperationDefinition,
  type RunPerson,
} from "../../definition";

/** How long a key lasts when the request names no term. */
const DEFAULT_EXPIRY: OperationApiKeyExpiry = "30d";

/** Each term in words, as the plan names it: a span, never a date worked out from now. */
const EXPIRY_WORDS: Readonly<Record<OperationApiKeyExpiry, string>> = {
  "7d": "7 days",
  "30d": "30 days",
  "90d": "90 days",
};

/** What a request asks for, as the keys screen offers it, and nothing that marks the key. */
const REQUEST_INPUT = z
  .object({
    /** The key's name, as the keys screen lists it: "Deploy bot". */
    name: z.string().trim().min(1).max(255),
    description: z.string().max(1000).optional(),
    tokenType: z.enum(["read-only", "full-access", "role-based"]),
    /** The role whose rights a role-based key has; only for a role-based key. */
    roleId: z.string().min(1).max(200).optional(),
    /** How long the key lasts: 7, 30 or 90 days, 30 unless asked. Never unlimited. */
    expiresIn: z.enum(["7d", "30d", "90d"]).optional(),
  })
  // The mark, the owner and the secret are never input: a key from a request is always the
  // person's own and always an agent's.
  .strict()
  .superRefine((input, ctx) => {
    if (input.tokenType === "role-based" && input.roleId === undefined) {
      ctx.addIssue({
        code: "custom",
        path: ["roleId"],
        message: "is required for a role-based key",
      });
    }
    if (input.tokenType !== "role-based" && input.roleId !== undefined) {
      ctx.addIssue({
        code: "custom",
        path: ["roleId"],
        message: "is only for a role-based key",
      });
    }
  });

/**
 * What a run answers, and all anyone but the approving person reads: the key's id, its prefix,
 * its name, and who holds it. Never the key itself.
 */
const REQUEST_OUTPUT = z.object({
  id: z.string(),
  prefix: z.string(),
  name: z.string(),
  /** The person who holds the key and adds it where the agent runs. */
  holder: z.string(),
});

/** The person's keys, as the run path hands them to this operation alone. */
function apiKeysOf(context: OperationContext): OperationApiKeysContext {
  if (context.apiKeys === undefined) {
    throw NextlyError.internal({
      logContext: {
        reason: "api-keys-operation-without-keys",
        door: context.door,
      },
    });
  }
  return context.apiKeys;
}

/** The person the key is made for: the one the run acts as, never anyone the input names. */
function holderOf(context: OperationContext): RunPerson {
  if (context.access.kind !== "person") {
    throw NextlyError.internal({
      logContext: {
        reason: "api-keys-operation-without-person",
        access: context.access.kind,
      },
    });
  }
  return context.access.person;
}

/** The key's rights in full, as the plan's line names them, full access said first. */
function rightsLine(
  input: z.output<typeof REQUEST_INPUT>,
  holder: RunPerson,
  grants: readonly string[]
): string {
  const listed =
    grants.length === 0
      ? "no permissions"
      : `${grants.join(", ")} (${grants.length} ${grants.length === 1 ? "permission" : "permissions"})`;
  if (input.tokenType === "full-access") {
    return `FULL ACCESS: it may do everything ${holder.name} may do, now and as their rights change: ${listed}.`;
  }
  if (input.tokenType === "read-only") {
    return `Read only: it may read what ${holder.name} may read: ${listed}.`;
  }
  return `The rights of role ${input.roleId ?? ""}: ${listed}.`;
}

const apiKeysRequestOperation = defineOperation({
  id: "api-keys.request",
  version: 1,
  command: ["api-keys", "request"],
  aliases: [],
  summary: "Ask for a new API key, made by the person once they approve it",
  description:
    "Asks the site for a new API key for the person you act for, to use where an agent runs. The request always waits for that person's approval on the site's approval page, on every site, staging included: nothing is made until they approve it there. Approved, the key is made as theirs, marked as an agent's key, ending 30 days after it is made unless expiresIn names 7 or 90 days. The person sees the key once on the page and adds it where the agent runs; the agent never receives it, and its result names only the key's id, prefix, name and who holds it. The key may do no more than the person may: their reads (read-only), everything they may do (full-access), or a role's rights (role-based, with roleId). Runs only through a saved site's command door, with a command-line sign-in or an agent pass.",
  input: REQUEST_INPUT,
  output: REQUEST_OUTPUT,
  // Making a key hands control over, which undo can't take back from wherever it was used.
  level: "critical",
  effects: {
    destroys: false,
    // Each approved run makes another key.
    idempotent: false,
    outside: false,
    spendsAi: false,
  },
  // A key is made on the site, under the sign-in its command door resolved.
  doors: ["site"],
  permission: { kind: "permission", name: "create-api-keys" },
  dryRun: true,
  long: false,
  pageOnly: true,
  handsOver: true,
  examples: [
    {
      summary: "A read-only key for a deploy bot",
      input: { name: "Deploy bot", tokenType: "read-only" },
    },
    {
      summary: "A key with an editor role's rights, for 7 days",
      input: {
        name: "Content agent",
        tokenType: "role-based",
        roleId: "editor-role-id",
        expiresIn: "7d",
      },
    },
  ],
  exitCodes: [],
  source: { kind: "core" },
  stability: "experimental",
  plan: async (context, input) => {
    const apiKeys = apiKeysOf(context);
    const holder = holderOf(context);
    // Asked first, so a database without the mark is told to migrate before anything is read.
    if (!(await apiKeys.agentMarkStored())) {
      throw NextlyError.apiKeyAgentMarkNotMigrated();
    }
    const roleId = input.roleId ?? null;
    const grants = await apiKeys.grants({ tokenType: input.tokenType, roleId });
    const expiresIn = input.expiresIn ?? DEFAULT_EXPIRY;
    return {
      // No date worked out from now: steps are in the plan's fingerprint, which a run made on
      // another day must still match.
      steps: [
        `Make an API key "${input.name}" for ${holder.name}, marked as an agent's key, ending ${EXPIRY_WORDS[expiresIn]} after it is made.`,
        rightsLine(input, holder, grants),
        `${holder.name} sees the key once, on the approval page, and adds it where the agent runs.`,
      ],
      triggers: [],
      // What the key would be able to do, read now, so a run approved after the person's rights
      // changed is out of date rather than making a key with other rights than were shown.
      target: {
        holder: holder.id,
        name: input.name,
        tokenType: input.tokenType,
        roleId,
        expiresIn,
        grants: [...grants],
      },
      summary: {
        action: "Make",
        count: 1,
        unit: { one: "API key", other: "API keys" },
        detail:
          input.tokenType === "full-access"
            ? `"${input.name}", with full access`
            : `"${input.name}"`,
      },
    };
  },
  run: async (context, input) => {
    const holder = holderOf(context);
    // Checked before the key is made: a run with nowhere to hand the secret over would make a key
    // no one could ever see.
    const handOver = context.handOver;
    if (handOver === undefined) {
      throw NextlyError.internal({
        logContext: {
          reason: "api-keys-operation-without-hand-over",
          // For the operator: the approved request whose run had nowhere to hand the key.
          requestId: context.approvedRequestId ?? null,
        },
      });
    }
    const made = await apiKeysOf(context).make({
      name: input.name,
      description: input.description ?? null,
      tokenType: input.tokenType,
      roleId: input.roleId ?? null,
      expiresIn: input.expiresIn ?? DEFAULT_EXPIRY,
    });
    // The secret goes only through the hand-over, to the approving person's page.
    handOver({ key: made.key });
    return {
      id: made.id,
      prefix: made.prefix,
      name: made.name,
      holder: holder.name,
    };
  },
  text: result => [
    `API key '${result.name}' (prefix ${result.prefix}) was made. ${result.holder} holds it and will add it where the agent runs.`,
  ],
});

/** The operations on API keys an agent asks for. */
export const API_KEYS_OPERATIONS: readonly OperationDefinition[] = [
  apiKeysRequestOperation,
];
