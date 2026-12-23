import {
  NextlyError,
  respondDoc,
  type PluginRoute,
  type PluginRouteContext,
} from "@nextlyhq/plugin-sdk";
import { AI_MODEL_ROLES, type AIModelRole } from "nextly/ai-contract";

import { MANAGE_AI_SETTINGS } from "../keys/routes";
import { sealedValuesOf } from "../keys/sealing";
import {
  AI_PROVIDER_KINDS,
  type AIProviderKind,
  type ResolvedOptions,
  type ResolvedProvider,
} from "../options";
import {
  BEDROCK_KEY_SETS,
  keyVariable,
  providerAddress,
} from "../providers/catalog";
import { providerWarnings } from "../providers/warnings";
import { MODEL_LIST } from "../roles/model-list";
import { checkRoleModel } from "../roles/models";

import {
  AI_ROUTES,
  PEOPLE_PER_READ,
  type ModelsView,
  type ModelsViewProvider,
  type PeopleView,
  type ProviderKindGuide,
} from "./contract";

/** The answers here are the settings', for those who manage them. */
const PRIVATE = { headers: { "Cache-Control": "private, no-store" } };

/** At most this many people are named in one answer, as the pages ask. */
const MAX_PEOPLE = PEOPLE_PER_READ;

/** A person's id as the page sends it: what an account id is made of. */
const PERSON_ID = /^[A-Za-z0-9_-]{1,64}$/;

/**
 * Where an OpenAI-compatible service is called, as the page shows it: its
 * scheme, host, port and path, never a user name, password, query or
 * fragment, which can carry a credential. Null for every other kind, whose
 * address is the kind's own.
 */
function shownAddress(provider: ResolvedProvider): string | null {
  if (provider.kind !== "openai-compatible") return null;
  const url = new URL(providerAddress(provider));
  return `${url.origin}${url.pathname}`;
}

/** The dated list's models that can serve each role on a provider of `kind`. */
function candidatesOf(
  kind: AIProviderKind
): Partial<Record<AIModelRole, readonly string[]>> {
  const models = Object.keys(MODEL_LIST[kind].models);
  const out: Partial<Record<AIModelRole, readonly string[]>> = {};
  for (const role of AI_MODEL_ROLES) {
    const can = models.filter(
      model => checkRoleModel(kind, role, model).verdict === "known"
    );
    if (can.length > 0) out[role] = can;
  }
  return out;
}

/**
 * A provider of `kind` at its usual address, as the Add provider guide
 * describes adding one: Azure needs a resource and an OpenAI-compatible
 * service an address, so neither has one, and the guide shows their
 * address-dependent warnings as such.
 */
function usualProvider(kind: AIProviderKind): ResolvedProvider | null {
  switch (kind) {
    case "openai":
    case "anthropic":
    case "google":
    case "mistral":
    case "gateway":
      return { kind, id: kind };
    case "bedrock":
      return { kind, id: kind, region: "us-east-1" };
    case "azure":
    case "openai-compatible":
      return null;
  }
}

/** One kind as the Add provider guide shows it. */
function kindGuide(kind: AIProviderKind): ProviderKindGuide {
  const usual = usualProvider(kind);
  const variable =
    kind === "azure"
      ? keyVariable({ kind, id: kind, resourceName: "resource" })
      : usual === null
        ? null
        : keyVariable(usual);
  return {
    kind,
    keySets:
      kind === "bedrock"
        ? BEDROCK_KEY_SETS
        : variable === null
          ? []
          : [{ variables: [variable] }],
    warnings: usual === null ? [] : providerWarnings(usual),
  };
}

/** One configured provider as the Models page shows it. */
function providerView(provider: ResolvedProvider): ModelsViewProvider {
  return {
    id: provider.id,
    address: shownAddress(provider),
    warnings: providerWarnings(provider),
    candidates: candidatesOf(provider.kind),
  };
}

/**
 * Whether the site has a secret to save keys under: a seal tried and thrown
 * away, which stores nothing. Without one a save is refused naming
 * `NEXTLY_SECRET`, so the page says so before a key is typed.
 */
function secretPresent(ctx: PluginRouteContext): boolean {
  try {
    sealedValuesOf(ctx).seal("probe", ["ai__secret-probe"]);
    return true;
  } catch {
    return false;
  }
}

/** The ids a people read asks for, or a refusal naming what it takes. */
function peopleIds(req: Request): string[] {
  const raw = new URL(req.url).searchParams.get("ids") ?? "";
  const ids = [...new Set(raw.split(",").filter(id => id !== ""))];
  if (ids.length > MAX_PEOPLE || !ids.every(id => PERSON_ID.test(id))) {
    throw NextlyError.invalidInput({
      message: `Ask for at most ${MAX_PEOPLE} people as ?ids=id,id,…`,
      logContext: { reason: "ai-people-query-invalid" },
    });
  }
  return ids;
}

/**
 * The read-only routes the AI settings pages compose their screens from,
 * beside the routes that own each part, each asking for "Manage AI settings"
 * in the route itself and answering no key:
 *
 * - `GET /admin-view/models`: each configured provider's warnings, the
 *   address an OpenAI-compatible service is called at (no credential), the
 *   dated list's models for each role, whether keys can be saved here, and
 *   what the Add provider guide says about each kind.
 * - `GET /admin-view/people?ids=`: the names of the people the usage page
 *   and the saved keys name, by id.
 */
export function adminViewRoutes(options: ResolvedOptions): PluginRoute[] {
  return [
    {
      method: "GET",
      path: AI_ROUTES.modelsView,
      requiredPermission: MANAGE_AI_SETTINGS,
      handler: (_req, ctx) => {
        const view: ModelsView = {
          providers: options.providers.map(providerView),
          secretPresent: secretPresent(ctx),
          kinds: AI_PROVIDER_KINDS.map(kindGuide),
        };
        return respondDoc(view, PRIVATE);
      },
    },
    {
      method: "GET",
      path: AI_ROUTES.people,
      requiredPermission: MANAGE_AI_SETTINGS,
      handler: async (req, ctx) => {
        const ids = peopleIds(req);
        // Read with the plugin's own trust: this route's permission is the
        // policy, and it hands back names alone (no email, no role), for the
        // people its pages already name by id. Asked as the reader, the host
        // would also want `read-users`, which a manager of AI settings may
        // not hold, and every name would be refused.
        const found =
          ids.length === 0
            ? []
            : await ctx.services.users.listUsersByIds(ids, { as: "system" });
        // Built from entries, so every id asked for is a key of its own: an
        // id like `__proto__` set by assignment would hit the inherited
        // setter and be dropped from the answer.
        const named = new Map<string, string | null>(ids.map(id => [id, null]));
        for (const person of found) named.set(String(person.id), person.name);
        const view: PeopleView = { people: Object.fromEntries(named) };
        return respondDoc(view, PRIVATE);
      },
    },
  ];
}
