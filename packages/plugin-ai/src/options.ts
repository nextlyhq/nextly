import { NextlyError } from "@nextlyhq/plugin-sdk";
import {
  AI_KEY_VARIABLE_PATTERN,
  AI_MODEL_ROLES,
  type AIModelRole,
} from "nextly/ai-contract";
import { z } from "zod";

import { checkRoleModel } from "./roles/models";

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
 * @experimental The kinds named by their kind alone, a key being all they need: the ones
 * `ai({ provider })` takes. Azure, Bedrock and an OpenAI-compatible service
 * also need an address or a name, so they are listed in `providers`.
 */
export type AIShorthandProviderKind = Extract<
  AIProviderKind,
  "openai" | "anthropic" | "google" | "mistral" | "gateway"
>;

// The same kinds as a list, for the options' schema; typed by the union
// above, so a kind the union doesn't have fails the type check here.
const SHORTHAND_PROVIDER_KINDS: readonly [
  AIShorthandProviderKind,
  ...AIShorthandProviderKind[],
] = ["openai", "anthropic", "google", "mistral", "gateway"];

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
  // Core's one rule for the name, which core's status reads it with too.
  .regex(AI_KEY_VARIABLE_PATTERN, "an environment variable's name");

/**
 * Variables holding the site's own secrets. A provider handed one as its key
 * would send it to the provider with every request. The database's address is
 * read from four names (`DATABASE_URL` and the direct URL beside it, and
 * `POSTGRES_URL` and its own), and each carries the database password.
 */
const SITE_SECRETS = new Set([
  "NEXTLY_SECRET",
  "NEXTLY_SECRET_PREVIOUS",
  "DATABASE_URL",
  "DATABASE_URL_UNPOOLED",
  "POSTGRES_URL",
  "POSTGRES_URL_NON_POOLING",
]);

/** The variable a provider's key is read from: any but the site's own secrets. */
const KEY_ENV = ENV_NAME.refine(
  name => !SITE_SECRETS.has(name),
  "a variable of its own, not one holding the site's secret or database address"
);

/**
 * Whether an address names its host rather than giving an IP address. The
 * plugin declares each provider's host for core's transport, which takes host
 * names only: an IP address is not who a provider is, and the transport looks
 * the name up itself so the answer can't be swapped underneath its check.
 */
function namesItsHost(value: string): boolean {
  const hostname = parsedURL(value)?.hostname ?? "";
  return !hostname.startsWith("[") && !/^\d{1,3}(\.\d{1,3}){3}$/.test(hostname);
}

/**
 * The address as a URL, or undefined when it isn't one. Zod runs every
 * refinement even after `.url()` has refused the value, so each reads the
 * address through this rather than a `new URL` that would throw.
 */
function parsedURL(value: string): URL | undefined {
  return URL.canParse(value) ? new URL(value) : undefined;
}

const HOST_NAME_MESSAGE =
  "a host name, not an IP address (localhost for this machine)";

/**
 * Whether an address is only an address: no user name or password, which
 * would be sent along with every request as credentials of its own, and no
 * query or fragment. A key goes by its environment variable, never in here.
 */
function onlyAnAddress(value: string): boolean {
  const url = parsedURL(value);
  return (
    url !== undefined &&
    url.username === "" &&
    url.password === "" &&
    url.search === "" &&
    url.hash === "" &&
    !value.includes("?") &&
    !value.includes("#")
  );
}

const ONLY_AN_ADDRESS_MESSAGE =
  "an address alone, with no user name, password, query or fragment";

/**
 * An OpenAI-compatible service's address, given by the owner: https or plain
 * http, which is how a model the owner runs (Ollama, LM Studio) is often
 * reached. Whether a request may go to it is core's plugin transport's to
 * decide at each request, with the site owner's own rules for private hosts,
 * so the options don't refuse an address it could allow.
 */
const ADDRESS = z
  .string()
  .url()
  .refine(namesItsHost, HOST_NAME_MESSAGE)
  .refine(onlyAnAddress, ONLY_AN_ADDRESS_MESSAGE)
  .refine(value => {
    const protocol = parsedURL(value)?.protocol;
    return protocol === "https:" || protocol === "http:";
  }, "an http or https address");

/**
 * A cloud provider's address, given by the owner: https only, since the key
 * goes with every request and plain http would carry it in clear.
 */
const SECURE_ADDRESS = z
  .string()
  .url()
  .refine(namesItsHost, HOST_NAME_MESSAGE)
  .refine(onlyAnAddress, ONLY_AN_ADDRESS_MESSAGE)
  .refine(
    value => parsedURL(value)?.protocol === "https:",
    "https, since the provider's key goes with every request"
  );

/**
 * The prefixes of AWS regions outside its standard partition (China, the
 * isolated and sovereign regions), whose Bedrock hosts end in another domain
 * than `amazonaws.com`. The plugin declares the standard one, so such a region
 * is refused here rather than called at a host never declared.
 */
const OTHER_AWS_PARTITIONS = [
  "cn-",
  "us-iso-",
  "us-isob-",
  "eu-isoe-",
  "us-isof-",
  "eusc-",
];

const common = {
  /** What a role calls this provider by; defaults to its kind. */
  id: PROVIDER_ID.optional(),
  /** The environment variable holding the key, when not the kind's usual one. */
  apiKeyEnv: KEY_ENV.optional(),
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
      kind: AIShorthandProviderKind;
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
        .refine(
          region =>
            !OTHER_AWS_PARTITIONS.some(prefix => region.startsWith(prefix)),
          "a region in AWS's standard partition; for another, give its Bedrock endpoint as baseURL"
        )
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
    apiKeyEnv: KEY_ENV.optional(),
    baseURL: ADDRESS,
  }),
]);

/** One provider's model: the provider's id and the model's name there. */
const MODEL_TARGET = {
  /** The id of a configured provider. */
  provider: PROVIDER_ID,
  /** The model's name as that provider spells it. */
  model: z.string().min(1).max(200),
};

const ROLE_MODEL = z.strictObject({
  ...MODEL_TARGET,
  /**
   * A second provider's model, asked only when the first provider fails or
   * can't be reached. None unless the owner sets one, since content then
   * goes to a second provider.
   */
  fallback: z.strictObject(MODEL_TARGET).optional(),
});

// `providers` left out, and `ai()` with no options at all, is the plugin added
// with no provider yet (as `nextly plugins add` writes it): the site starts
// and AI stays off until one is named. A list given empty is refused, since
// writing one out and leaving it bare reads as a mistake, not a choice.
const OPTIONS = z
  .strictObject({
    // One plain value is all an install option can write, so this is how
    // `nextly plugins add @nextlyhq/plugin-ai --option provider=openai` names
    // a provider; a kind that needs more than its name is pointed at
    // `providers`, where it can say the rest.
    provider: z
      .enum(SHORTHAND_PROVIDER_KINDS, {
        error: issue =>
          typeof issue.input === "string" &&
          (AI_PROVIDER_KINDS as readonly string[]).includes(issue.input)
            ? `${issue.input} needs more than its kind; name it as providers: [{ kind: "${issue.input}", ... }] instead`
            : `provider takes one of ${SHORTHAND_PROVIDER_KINDS.join(", ")}`,
      })
      .optional(),
    providers: z
      .array(PROVIDER)
      .min(
        1,
        "name at least one provider, or leave providers out until you have one"
      )
      .optional(),
    roles: z.partialRecord(z.enum(AI_MODEL_ROLES), ROLE_MODEL).optional(),
    storedKeys: z.boolean().optional(),
  })
  .optional();

/** @experimental One provider's model: which provider, and the model's name there. */
export interface AIModelTarget {
  /** The id of a configured provider. */
  provider: string;
  /** The model's name as that provider spells it. */
  model: string;
}

/** @experimental Which provider's model serves a role, and its fallback, if any. */
export interface AIRoleModel extends AIModelTarget {
  /**
   * A second provider's model, asked only when the first provider fails or
   * can't be reached; none by default, since content then goes to a second
   * provider. It must be on another provider than the first.
   */
  fallback?: AIModelTarget;
}

/** @experimental What `ai(...)` takes in the config's `plugins` list. */
export interface AIOptions {
  /**
   * One provider named by its kind alone, with its key read from the kind's
   * usual variable: `provider: "openai"` reads as
   * `providers: [{ kind: "openai" }]`. It is what
   * `nextly plugins add @nextlyhq/plugin-ai --option provider=openai` writes.
   * Give `provider` or `providers`, not both.
   */
  provider?: AIShorthandProviderKind;
  /**
   * The providers the site may call; requests go to these and nowhere else.
   * Left out, the plugin is added but not set up: the site starts, AI is off
   * and every run is refused until a provider is named here.
   */
  providers?: AIProviderOptions[];
  /**
   * Which provider's model serves each role. A role set here is shown as
   * "set in config" and can't be changed in the AI settings; a role left out
   * may be set there.
   */
  roles?: Partial<Record<AIModelRole, AIRoleModel>>;
  /**
   * `false` turns saving keys in the AI settings off: every key then comes
   * from the server's environment, and a key sent to be saved (from the AI
   * settings or the API, and any door that saves through the keys service)
   * is refused. Saving is allowed otherwise, and needs the site's secret,
   * `NEXTLY_SECRET`.
   */
  storedKeys?: boolean;
}

/** A provider once its options are checked, with its id settled. */
export type ResolvedProvider = AIProviderOptions & { id: string };

/** The options once checked: every provider with an id, every role resolved. */
export interface ResolvedOptions {
  providers: readonly ResolvedProvider[];
  roles: Partial<Record<AIModelRole, AIRoleModel>>;
  /** Whether a key may be saved in the AI settings; true unless the config says `false`. */
  storedKeys: boolean;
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
  const shorthand = parsed.data?.provider;
  if (shorthand !== undefined && parsed.data?.providers !== undefined) {
    throw invalid(
      "ai-provider-and-providers",
      `give provider or providers, not both: provider: "${shorthand}" is a short way to write providers: [{ kind: "${shorthand}" }]`,
      { provider: shorthand }
    );
  }
  // The shorthand becomes the list it stands for here, the one place, so
  // everything past this reads providers alone.
  const listed: AIProviderOptions[] =
    shorthand === undefined
      ? (parsed.data?.providers ?? [])
      : [{ kind: shorthand }];
  const providers = listed.map(provider => ({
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
  const roles = parsed.data?.roles ?? {};
  const kindOf = new Map(
    providers.map(provider => [provider.id, provider.kind])
  );
  for (const role of AI_MODEL_ROLES) {
    const model = roles[role];
    if (model !== undefined) checkConfigRole(role, model, kindOf);
  }
  return { providers, roles, storedKeys: parsed.data?.storedKeys ?? true };
}

/**
 * Whether the plugin is set up: the config names at least one provider. Until
 * it does, no role can have a model (a role names a configured provider), so
 * every run is refused before anything is sent, and the plugin declares no
 * outbound host and needs no transport.
 */
export function isSetUp(options: ResolvedOptions): boolean {
  return options.providers.length > 0;
}

/**
 * What the plugin says while it is not set up: in the log at each start, and
 * in the AI settings. Names what to add and where, since waiting won't change it.
 */
export const NOT_SET_UP_NOTE: string =
  "@nextlyhq/plugin-ai is added but not set up: no provider is named, so AI is off and every AI run is refused. " +
  'Name one in ai({ providers: [{ kind: "openai" }] }) in nextly.config.ts and set its key; see https://nextlyhq.com/docs/ai.';

/**
 * Refuses a role the config maps wrongly: to a provider it doesn't
 * configure, to a model the dated list knows lacks what the role needs (one
 * it doesn't know is allowed, untested), or with a fallback on its own
 * provider, which fails with it.
 */
function checkConfigRole(
  role: AIModelRole,
  model: AIRoleModel,
  kindOf: ReadonlyMap<string, AIProviderKind>
): void {
  const targets =
    model.fallback === undefined ? [model] : [model, model.fallback];
  for (const target of targets) {
    const kind = kindOf.get(target.provider);
    if (kind === undefined) {
      throw invalid(
        "ai-role-provider-unknown",
        `the "${role}" role names the provider "${target.provider}", which isn't configured`,
        { role, provider: target.provider }
      );
    }
    const check = checkRoleModel(kind, role, target.model);
    if (check.verdict === "refused") {
      throw invalid("ai-role-model-unsuitable", check.reason, {
        role,
        provider: target.provider,
        model: target.model,
      });
    }
  }
  if (model.fallback?.provider === model.provider) {
    throw invalid(
      "ai-role-fallback-same-provider",
      `the "${role}" role's fallback is on "${model.provider}", its own provider, which fails with it; name another provider's model, or none`,
      { role, provider: model.provider }
    );
  }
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
