import { NextlyError } from "@nextlyhq/plugin-sdk";
import { AI_MODEL_ROLES, type AIModelRole } from "nextly/ai-contract";
import { z } from "zod";

/**
 * @experimental The kinds of provider the package can call. Each is one of the
 * AI SDK's providers, wrapped, so a site names a kind and never imports the
 * SDK itself; `openai-compatible` is any service speaking OpenAI's API at an
 * address the owner gives (Ollama, LM Studio, OpenRouter and others).
 */
export const AI_PROVIDER_KINDS = [
  "openai",
  "anthropic",
  "google",
  "mistral",
  "azure",
  "bedrock",
  "gateway",
  "openai-compatible",
] as const;

/** @experimental One of {@link AI_PROVIDER_KINDS}. */
export type AIProviderKind = (typeof AI_PROVIDER_KINDS)[number];

/**
 * A provider's id is how a role names it, so it reads as a word: lowercase
 * letters, digits and dashes, starting with a letter.
 */
const PROVIDER_ID = z
  .string()
  .regex(/^[a-z][a-z0-9-]{0,39}$/, "lowercase letters, digits and dashes");

/**
 * The name of the environment variable a key is read from. Only the name is
 * ever configured: the key itself stays in the environment, so it is never
 * written into the config or the repository.
 */
const ENV_NAME = z
  .string()
  .regex(/^[A-Z_][A-Z0-9_]*$/, "an environment variable's name");

/**
 * An address the provider is called at, given by the owner. The guard admits
 * exactly this origin, so it must be a whole http or https URL.
 */
const ADDRESS = z
  .string()
  .url()
  .refine(value => /^https?:$/.test(new URL(value).protocol), "http or https");

/**
 * A cloud provider's address, given by the owner: https only, since the key
 * goes with every request and plain http would carry it in clear. Plain http
 * is left to an OpenAI-compatible service, which is how a self-hosted model
 * (Ollama, LM Studio) on the same host or network is reached.
 */
const SECURE_ADDRESS = z
  .string()
  .url()
  .refine(
    value => new URL(value).protocol === "https:",
    "https, since the provider's key goes with every request"
  );

const common = {
  /** What a role calls this provider by; defaults to its kind. */
  id: PROVIDER_ID.optional(),
  /** The environment variable holding the key, when not the kind's usual one. */
  apiKeyEnv: ENV_NAME.optional(),
};

/** What every provider but Bedrock and an OpenAI-compatible service may say. */
interface ProviderCommon {
  /** What a role calls this provider by; defaults to its kind. */
  id?: string;
  /** The environment variable holding the key, when not the kind's usual one. */
  apiKeyEnv?: string;
}

/** @experimental One provider the site may call, as `ai({ providers })` takes it. */
export type AIProviderOptions =
  | (ProviderCommon & {
      kind: "openai" | "anthropic" | "google" | "mistral" | "gateway";
      /** Where to call it, when not the kind's usual address. */
      baseURL?: string;
    })
  | (ProviderCommon & {
      kind: "azure";
      /** The Azure resource, giving `https://<name>.openai.azure.com`. */
      resourceName?: string;
      /** The address to call instead of the resource's. */
      baseURL?: string;
      apiVersion?: string;
    })
  | {
      kind: "bedrock";
      id?: string;
      /** The AWS region, giving `https://bedrock-runtime.<region>.amazonaws.com`. */
      region?: string;
      baseURL?: string;
    }
  | {
      kind: "openai-compatible";
      /** What a role calls it by; required, since the kind names no one service. */
      id: string;
      /** The service's address, such as `http://localhost:11434/v1` for Ollama. */
      baseURL: string;
      apiKeyEnv?: string;
    };

// Typed as the options it parses, so the schema's answer must fit the
// published type above: a field the two type differently, or one the type
// requires and the schema doesn't, fails the type check here. A field only
// one of them has is the strict objects' to refuse at run time.
const PROVIDER: z.ZodType<AIProviderOptions> = z.discriminatedUnion("kind", [
  z.strictObject({
    kind: z.literal("openai"),
    ...common,
    baseURL: SECURE_ADDRESS.optional(),
  }),
  z.strictObject({
    kind: z.literal("anthropic"),
    ...common,
    baseURL: SECURE_ADDRESS.optional(),
  }),
  z.strictObject({
    kind: z.literal("google"),
    ...common,
    baseURL: SECURE_ADDRESS.optional(),
  }),
  z.strictObject({
    kind: z.literal("mistral"),
    ...common,
    baseURL: SECURE_ADDRESS.optional(),
  }),
  // Azure's address is the owner's own resource, so one of the two is needed
  // to know where requests go before any is made.
  z
    .strictObject({
      kind: z.literal("azure"),
      ...common,
      resourceName: z
        .string()
        .regex(/^[a-z0-9][a-z0-9-]{0,62}$/, "an Azure resource name")
        .optional(),
      baseURL: SECURE_ADDRESS.optional(),
      apiVersion: z.string().min(1).optional(),
    })
    .refine(
      value => value.resourceName !== undefined || value.baseURL !== undefined,
      "an Azure provider needs its resourceName or its baseURL"
    ),
  // Bedrock's address follows its region, which is needed for the same reason.
  z
    .strictObject({
      kind: z.literal("bedrock"),
      id: PROVIDER_ID.optional(),
      region: z
        .string()
        .regex(/^[a-z]{2}(-[a-z]+)+-\d$/, "an AWS region such as us-east-1")
        .optional(),
      baseURL: SECURE_ADDRESS.optional(),
    })
    .refine(
      value => value.region !== undefined || value.baseURL !== undefined,
      "a Bedrock provider needs its region or its baseURL"
    ),
  z.strictObject({
    kind: z.literal("gateway"),
    ...common,
    baseURL: SECURE_ADDRESS.optional(),
  }),
  // An OpenAI-compatible service has no usual address or name, so both are given.
  z.strictObject({
    kind: z.literal("openai-compatible"),
    id: PROVIDER_ID,
    apiKeyEnv: ENV_NAME.optional(),
    baseURL: ADDRESS,
  }),
]);

const ROLE_MODEL = z.strictObject({
  /** The id of a configured provider. */
  provider: PROVIDER_ID,
  /** The model's name as that provider spells it. */
  model: z.string().min(1).max(200),
});

const OPTIONS = z.strictObject({
  providers: z.array(PROVIDER).min(1, "name at least one provider"),
  roles: z.partialRecord(z.enum(AI_MODEL_ROLES), ROLE_MODEL).optional(),
});

/** @experimental Which provider's model serves a role. */
export interface AIRoleModel {
  /** The id of a configured provider. */
  provider: string;
  /** The model's name as that provider spells it. */
  model: string;
}

/** @experimental What `ai(...)` takes in the config's `plugins` list. */
export interface AIOptions {
  /** The providers the site may call; requests go to these and nowhere else. */
  providers: AIProviderOptions[];
  /** Which provider's model serves each role; a role left out isn't configured. */
  roles?: Partial<Record<AIModelRole, AIRoleModel>>;
}

/** A provider once its options are checked, with its id settled. */
export type ResolvedProvider = AIProviderOptions & { id: string };

/** The options once checked: every provider with an id, every role resolved. */
export interface ResolvedOptions {
  providers: readonly ResolvedProvider[];
  roles: Partial<Record<AIModelRole, AIRoleModel>>;
}

/**
 * Checks `ai(...)`'s options when the config is read, so a mistake stops the
 * start with the reason rather than surfacing at a first run. Every provider
 * gets an id (its kind unless named), ids are unique, and every role names a
 * provider that is configured.
 */
export function resolveOptions(options: unknown): ResolvedOptions {
  const parsed = OPTIONS.safeParse(options);
  if (!parsed.success) {
    // The options are the developer's own configuration, so the message names
    // the mistake rather than hiding it behind a generic one.
    throw NextlyError.invalidInput({
      message: `@nextlyhq/plugin-ai: the options given to ai(...) are not valid:\n${z.prettifyError(parsed.error)}`,
      logContext: {
        reason: "ai-options-invalid",
        issues: parsed.error.issues.map(issue => ({
          path: issue.path.join("."),
          message: issue.message,
        })),
      },
    });
  }
  const providers = parsed.data.providers.map(provider => ({
    ...provider,
    id: provider.id ?? provider.kind,
  }));
  const ids = new Set<string>();
  for (const provider of providers) {
    if (ids.has(provider.id)) {
      throw invalid(
        "ai-provider-id-taken",
        `two providers are called "${provider.id}"; give one of them its own id`,
        { provider: provider.id }
      );
    }
    ids.add(provider.id);
  }
  const roles = parsed.data.roles ?? {};
  for (const [role, model] of Object.entries(roles)) {
    if (model !== undefined && !ids.has(model.provider)) {
      throw invalid(
        "ai-role-provider-unknown",
        `the "${role}" role names the provider "${model.provider}", which isn't configured`,
        { role, provider: model.provider }
      );
    }
  }
  return { providers, roles };
}

function invalid(
  reason: string,
  detail: string,
  context: Record<string, unknown>
): NextlyError {
  return NextlyError.invalidInput({
    message: `@nextlyhq/plugin-ai: ${detail}.`,
    logContext: { reason, ...context },
  });
}
