/**
 * What the AI settings pages and the package's server agree on: where the
 * pages are hosted, the routes they read and write, and the shapes those
 * routes answer with.
 *
 * It holds no code the server runs to answer, and imports only types, so the
 * admin's client bundle reads it without bringing the AI SDK, zod or any
 * server module along (`client-boundary.test.ts` holds it to that).
 *
 * @module admin/contract
 */
import type { AIKeyTestReport, AIModelRole } from "nextly/ai-contract";

import type { BudgetsView } from "../budgets/store";
import type {
  InstructionVersion,
  InstructionVersionEntry,
} from "../instructions/store";
import type { ProviderKeyView } from "../keys/store";
import type { AIProviderKind } from "../options";
import type { AIProviderWarning } from "../providers/warnings";
import type { ResolvedRole } from "../roles/resolve";

/** The package's name, which its routes answer under. */
export const AI_PACKAGE = "@nextlyhq/plugin-ai";

/** The permission every page and route here asks for, as core stores it. */
export const MANAGE_AI_SETTINGS_SLUG = "manage-ai-settings";

/** The Settings group the pages are hosted in, after core's People. */
export const AI_SETTINGS_GROUP = {
  id: "ai",
  label: "AI",
  after: "people",
} as const;

/** The Models page: providers, keys, model roles and Test my key. */
export const MODELS_PAGE = {
  path: "models",
  label: "Models",
  // Not "Bot", which core's Access, first in the same group, wears.
  icon: "Cpu",
  order: 10,
  component: "@nextlyhq/plugin-ai/admin#AIModelsPage",
} as const;

/** The Usage page: what AI costs, budgets and prices. */
export const USAGE_PAGE = {
  path: "usage",
  label: "Usage",
  icon: "Wallet",
  order: 20,
  component: "@nextlyhq/plugin-ai/admin#AIUsagePage",
} as const;

/**
 * The Instructions page: the brand voice, the protected terms, the
 * instructions for collections, Singles and their fields, and the
 * never-send list.
 */
export const INSTRUCTIONS_PAGE = {
  path: "instructions",
  label: "Instructions",
  icon: "FileText",
  order: 30,
  component: "@nextlyhq/plugin-ai/admin#AIInstructionsPage",
} as const;

/** At most this many people are named in one answer of the people route. */
export const PEOPLE_PER_READ = 200;

/** At most this many lines of a usage grouping are read at once. */
export const USAGE_LINES_PER_READ = 500;

/** The routes the pages read and write, within the package's namespace. */
export const AI_ROUTES = {
  settings: "/settings",
  modelsView: "/admin-view/models",
  people: "/admin-view/people",
  test: "/test",
  key: (provider: string): string => `/keys/${encodeURIComponent(provider)}`,
  role: (role: AIModelRole): string => `/roles/${role}`,
  budgets: "/budgets",
  prices: "/prices",
  // One grouping at a time: each pages on its own, so a long one never
  // pushes another past the first page.
  usage: (month: string, by: UsageLine["by"]): string =>
    `/usage?month=${encodeURIComponent(month)}&by=${by}&limit=${USAGE_LINES_PER_READ}`,
  usageCsv: (month: string): string =>
    `/usage/csv?month=${encodeURIComponent(month)}`,
  contentView: "/admin-view/content",
  instructions: "/instructions",
  brandVoice: "/instructions/brand-voice",
  protectedTerms: "/instructions/protected-terms",
  instructionItem: "/instructions/item",
  /** One instruction, by its target, as the removal and history reads name it. */
  instructionTarget: (target: InstructionTargetView): string =>
    `collection=${encodeURIComponent(target.collection)}${
      target.field === null ? "" : `&field=${encodeURIComponent(target.field)}`
    }`,
  history: (part: HistoryPart): string =>
    `/instructions/history?${historyQuery(part)}`,
  version: (part: HistoryPart, version: number): string =>
    `/instructions/version?${historyQuery(part)}&version=${String(version)}`,
  neverSend: "/never-send",
} as const;

/** What an instruction is for: a collection or Single, and one of its fields or the whole. */
export interface InstructionTargetView {
  readonly collection: string;
  readonly field: string | null;
}

/** A part whose history the page reads: the brand voice, or one instruction. */
export type HistoryPart =
  | { readonly part: "brand-voice" }
  | ({ readonly part: "instruction" } & InstructionTargetView);

/** A part's history and version reads' query. */
function historyQuery(part: HistoryPart): string {
  if (part.part === "brand-voice") return "part=brand-voice";
  return `part=instruction&${AI_ROUTES.instructionTarget(part)}`;
}

/** The five model roles, in the order the pages list them. */
export const ROLE_ORDER: readonly AIModelRole[] = [
  "fast",
  "writer",
  "vision",
  "embedding",
  "image",
];

/** One provider as `GET /settings` answers it. */
export interface SettingsProvider {
  readonly id: string;
  readonly kind: AIProviderKind;
  readonly key: ProviderKeyView;
  readonly proposed: Partial<Record<AIModelRole, string>>;
  readonly listChecked: string;
  readonly note: string | null;
}

/** One role as `GET /settings` answers it; null for a role with no model. */
export type SettingsRole =
  | (ResolvedRole & { readonly secondProvider: boolean })
  | null;

/** `GET /settings`: keys, providers and roles. */
export interface SettingsStatus {
  readonly storedKeys: boolean;
  readonly providers: readonly SettingsProvider[];
  readonly roles: Readonly<Record<AIModelRole, SettingsRole>>;
  readonly unusedKeys: readonly {
    readonly provider: string;
    readonly lastFour: string;
    readonly setAt: string;
  }[];
}

/** What the Models page needs beside the status: each provider's warnings, address and models. */
export interface ModelsViewProvider {
  readonly id: string;
  /**
   * Where an OpenAI-compatible service is called, its scheme, host, port and
   * path; null for every other kind, whose address is the kind's own.
   */
  readonly address: string | null;
  readonly warnings: readonly AIProviderWarning[];
  /** The dated list's models that can serve each role, for the role dialog. */
  readonly candidates: Partial<Record<AIModelRole, readonly string[]>>;
}

/** One kind of provider as the Add provider guide shows it. */
/**
 * Variables a provider's credentials are read from, all needed together; a
 * kind may take any one of several such sets.
 */
export interface KeyVariableSet {
  readonly variables: readonly string[];
  /** Also needed with temporary credentials. */
  readonly temporary?: string;
}

export interface ProviderKindGuide {
  readonly kind: AIProviderKind;
  /**
   * The sets of variables its credentials are read from by default, any one
   * set being enough; none for a kind that names none.
   */
  readonly keySets: readonly KeyVariableSet[];
  /** The warnings that apply to the kind wherever it is called. */
  readonly warnings: readonly AIProviderWarning[];
}

/** `GET /admin-view/models`. */
export interface ModelsView {
  readonly providers: readonly ModelsViewProvider[];
  /** Whether the site has a secret, so keys can be saved here. */
  readonly secretPresent: boolean;
  readonly kinds: readonly ProviderKindGuide[];
}

/** `GET /admin-view/people?ids=`: people's names by id, null where unnamed. */
export interface PeopleView {
  readonly people: Readonly<Record<string, string | null>>;
}

/** `POST /test`. */
export interface KeyTestAnswer {
  readonly message: string;
  readonly report: AIKeyTestReport;
}

/** `GET /budgets`. */
export type BudgetsAnswer = BudgetsView;

/** One owner's price as `GET /prices` answers it. */
export interface PriceOverrideView {
  readonly provider: string;
  readonly model: string;
  readonly inMicroUsdPerMillion: number;
  readonly outMicroUsdPerMillion: number;
  readonly inUsdPerMillion: string;
  readonly outUsdPerMillion: string;
}

/** One period of a listed price. */
export interface ListedPricePeriod {
  readonly since?: string;
  readonly inMicroUsdPerMillion: number;
  readonly outMicroUsdPerMillion: number;
}

/** `GET /prices`: the shipped list by kind, and the owner's prices. */
export interface PricesAnswer {
  readonly list: Readonly<
    Record<
      AIProviderKind,
      {
        readonly checked: string;
        readonly models: Readonly<Record<string, readonly ListedPricePeriod[]>>;
        readonly note?: string;
      }
    >
  >;
  readonly overrides: readonly PriceOverrideView[];
}

/** What one usage line counted. */
export interface UsageCounts {
  readonly runs: number;
  readonly tokensIn: number;
  readonly tokensOut: number;
  readonly estimatedCostMicroUsd: number;
}

/** One line of `GET /usage`. */
export type UsageLine = UsageCounts &
  (
    | {
        readonly by: "task";
        readonly taskOwner: string;
        readonly taskName: string;
      }
    | { readonly by: "person"; readonly personId: string | null }
    | {
        readonly by: "model";
        readonly provider: string | null;
        readonly model: string | null;
      }
    | { readonly by: "provider"; readonly provider: string | null }
  );

/** One budget's use this month, in `GET /usage`'s meta. */
export interface BudgetUse {
  readonly budget: "site" | "person" | "task";
  readonly personId?: string;
  readonly taskOwner?: string;
  readonly taskName?: string;
  readonly limitMicroUsd: number;
  readonly estimatedUsedMicroUsd: number;
  readonly percent: number;
  readonly marksReached: readonly number[];
}

/** `GET /usage`. */
export interface UsageAnswer {
  readonly items: readonly UsageLine[];
  readonly meta: {
    readonly month: string;
    /** How many lines the grouping asked for has in all, across its pages. */
    readonly total: number;
    /** Whether a next page holds more of them than this one sent. */
    readonly hasNext: boolean;
    readonly monthTotal: UsageCounts;
    /** This month's budgets' use; null for a month that has ended. */
    readonly budgets: readonly BudgetUse[] | null;
    readonly note: string;
  };
}

/** One collection or Single as `GET /admin-view/content` lists it. */
export interface ContentTypeView {
  readonly slug: string;
  /** Its name: a collection's plural label, a Single's label, else its slug. */
  readonly label: string;
  readonly kind: "collection" | "single";
  /** Its top-level fields' names, as declared. */
  readonly fields: readonly string[];
}

/**
 * `GET /admin-view/content`: the site's collections and Singles and their
 * top-level fields, which an instruction or a never-send entry may name.
 */
export interface ContentView {
  readonly types: readonly ContentTypeView[];
}

/** `GET /instructions`, as a holder of "Manage AI settings" reads it. */
export interface InstructionsAnswer {
  readonly access: "all";
  readonly brandVoice: string;
  readonly protectedTerms: readonly string[];
  readonly instructions: readonly (InstructionTargetView & {
    readonly text: string;
  })[];
}

/** `GET /instructions/history`: a part's versions, newest first. */
export interface InstructionHistoryAnswer {
  readonly items: readonly InstructionVersionEntry[];
}

/** `GET /instructions/version`: one version, with what it held. */
export type InstructionVersionAnswer = InstructionVersion;

/** One field on the never-send list. */
export interface NeverSendEntry {
  readonly collection: string;
  readonly field: string;
}

/** `GET /never-send`. */
export interface NeverSendAnswer {
  readonly fields: readonly NeverSendEntry[];
}

/** The routes of a job over many entries, as its screens ask them. */
export const BULK_ROUTES = {
  estimate: "/bulk/estimate",
  jobs: "/bulk/jobs",
  job: (id: string): string => `/bulk/jobs/${encodeURIComponent(id)}`,
  cancel: (id: string): string =>
    `/bulk/jobs/${encodeURIComponent(id)}/cancel`,
  resume: (id: string): string =>
    `/bulk/jobs/${encodeURIComponent(id)}/resume`,
  advance: (id: string): string =>
    `/bulk/jobs/${encodeURIComponent(id)}/advance`,
} as const;

/** What those routes answer. */
export type { BudgetLeft } from "../bulk/budgets";
export type { JobEstimate } from "../bulk/estimate";
export type { JobTarget, JobTask } from "../bulk/job";
export type { JobDetail, JobView } from "../bulk/view";
