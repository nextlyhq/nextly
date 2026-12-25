/**
 * The words the AI settings pages say, worked out from what the routes
 * answer: money, months, role and provider names, each provider's key line
 * and warnings, and the line a provider is added to `nextly.config.ts` with.
 * Pure, so each sentence is tested apart from the screens that show it.
 *
 * @module admin/client/words
 */
import type { AIModelRole } from "nextly/ai-contract";

import type { ProviderKeyView } from "../../keys/store";
import type { AIProviderKind } from "../../options";
import type { AIProviderWarning } from "../../providers/warnings";

/** What each provider kind is called on screen. */
export const KIND_NAMES: Readonly<Record<AIProviderKind, string>> = {
  openai: "OpenAI",
  anthropic: "Anthropic",
  google: "Google",
  mistral: "Mistral",
  azure: "Azure OpenAI",
  bedrock: "Amazon Bedrock",
  gateway: "Vercel AI Gateway",
  "openai-compatible": "OpenAI-compatible",
};

/** The kinds in the order the Add provider guide offers them. */
export const KIND_ORDER: readonly AIProviderKind[] = [
  "openai",
  "anthropic",
  "google",
  "mistral",
  "azure",
  "bedrock",
  "gateway",
  "openai-compatible",
];

/** Each role's name and what it is for, as the Models page lists them. */
export const ROLE_WORDS: Readonly<
  Record<AIModelRole, { readonly name: string; readonly does: string }>
> = {
  fast: { name: "Fast", does: "Short jobs: titles, tags and checks." },
  writer: {
    name: "Writer",
    does: "Longer text: descriptions and translations.",
  },
  vision: { name: "Vision", does: "Reads images, for alt text and captions." },
  embedding: {
    name: "Embedding",
    does: "Turns text into vectors, for search and related content.",
  },
  image: { name: "Image", does: "Makes images." },
};

/**
 * A provider as a person reads it: the kind's name for a provider the site
 * calls by its kind (`openai`), else the name the site gave it.
 */
export function providerName(id: string, kind: AIProviderKind): string {
  return id === kind ? KIND_NAMES[kind] : id;
}

/** One micro-dollar is a millionth of a US dollar. */
const MICRO = 1_000_000;

/**
 * An estimated amount in US dollars, from micro-dollars: cents for amounts of
 * a cent or more, four places below that, so a test's cost reads `$0.0004`
 * rather than `$0.00`.
 */
export function usd(micro: number): string {
  const dollars = micro / MICRO;
  const digits = dollars !== 0 && Math.abs(dollars) < 0.01 ? 4 : 2;
  return `$${dollars.toLocaleString("en-US", {
    minimumFractionDigits: digits,
    maximumFractionDigits: digits,
  })}`;
}

/** A whole number with thousands marked: `1,242`. */
export function count(value: number): string {
  return value.toLocaleString("en-US");
}

/** `2026-11` as `November 2026`, in UTC, as the ledger keeps months. */
export function monthName(month: string): string {
  const [year, number] = month.split("-").map(Number);
  return new Date(Date.UTC(year ?? 1970, (number ?? 1) - 1, 1)).toLocaleString(
    "en-GB",
    { month: "long", year: "numeric", timeZone: "UTC" }
  );
}

/** `2026-11` as `November`, for the budget notices' sentences. */
export function monthOnly(month: string): string {
  return monthName(month).split(" ")[0] ?? month;
}

/** The first day of the month after `month`, as `1 December`. */
export function nextMonthStart(month: string): string {
  const [year, number] = month.split("-").map(Number);
  const next = new Date(Date.UTC(year ?? 1970, number ?? 1, 1));
  return next.toLocaleString("en-GB", {
    day: "numeric",
    month: "long",
    timeZone: "UTC",
  });
}

/** The month `back` months before `month`, as `YYYY-MM`. */
export function monthBefore(month: string, back: number): string {
  const [year, number] = month.split("-").map(Number);
  const date = new Date(Date.UTC(year ?? 1970, (number ?? 1) - 1 - back, 1));
  return date.toISOString().slice(0, 7);
}

/** The current month in UTC, as `YYYY-MM`. */
export function currentMonth(now: Date = new Date()): string {
  return now.toISOString().slice(0, 7);
}

/** A day as the pages write it: `12 Nov`. */
function shortDay(iso: string): string {
  return new Date(iso).toLocaleString("en-GB", {
    day: "numeric",
    month: "short",
    timeZone: "UTC",
  });
}

/**
 * What Mistral's terms say about training, as read on 23 December 2026: its
 * free plan may train on what is sent, an opt-out switch covers API use, and
 * nothing says whether paid plans start with it on. Kept to what the terms
 * say, so the warning claims no more than they do.
 */
const MISTRAL_TRAINING =
  "On Mistral’s free plan, Mistral may use what you send to train its models, and it doesn’t say whether paid plans differ. To opt out, turn off “Anonymous improvement data” under Privacy in Mistral’s Admin panel. (Mistral’s terms, read 23 December 2026.)";

/**
 * What a warning says beside a provider of `kind`, named by `name`. The
 * training warning follows each provider's own terms, which differ.
 */
export function warningWords(
  warning: AIProviderWarning,
  kind: AIProviderKind,
  name: string
): string {
  switch (warning) {
    case "free-tier-may-train":
      return kind === "mistral"
        ? MISTRAL_TRAINING
        : `A free-tier ${name} key lets ${name} use what you send to improve its models. Use a paid key for site content.`;
    case "gateway-falls-back-to-vercel-keys":
      // Vercel's own name for the setting, which is turned on to stop it.
      return "With your own key, the Gateway falls back to Vercel’s keys when yours fails, unless “No Fallback to Vercel Keys” is turned on in Vercel.";
    case "local-model-best-effort":
      return "Best effort: local models often can’t keep to the answer shape AI tasks need. Test my key shows which roles work.";
    case "unencrypted-address":
      return "This address isn’t HTTPS and isn’t on this machine, so content travels to it unencrypted.";
  }
}

/** One part of a key line: words, or a name drawn as code. */
export type KeyLinePart =
  | { readonly text: string }
  | { readonly code: string }
  | { readonly lastFour: string };

/** A provider's key line, as parts, and whether it calls for attention. */
export interface KeyLine {
  readonly parts: readonly KeyLinePart[];
  readonly tone: "plain" | "problem";
}

/**
 * Where a provider's key comes from, as the row says it: the server's
 * variable, the key saved here by its last four characters and who saved it,
 * a saved key that no longer opens, a variable not set yet, or no key needed.
 * Read from the view's named fields alone, so nothing else a route might hold
 * is ever drawn.
 */
export function keyLine(
  view: ProviderKeyView,
  savedBy: string | null
): KeyLine {
  const variable = view.variable;
  if (view.source === "environment") {
    return {
      tone: "plain",
      parts: [
        { text: "Key on the server: " },
        { code: variable ?? "its own variables" },
      ],
    };
  }
  if (view.source === "stored-unreadable" && view.saved !== null) {
    return {
      tone: "problem",
      parts: [
        { text: "Saved here " },
        { lastFour: view.saved.lastFour },
        {
          text: " can’t be read: the site secret has changed. Enter the key again.",
        },
      ],
    };
  }
  if (view.source === "stored" && view.saved !== null) {
    const by = savedBy === null ? "" : ` · added by ${savedBy}`;
    return {
      tone: "plain",
      parts: [
        { text: "Saved here " },
        { lastFour: view.saved.lastFour },
        { text: `${by}, ${shortDay(view.saved.setAt)}` },
      ],
    };
  }
  if (variable === null) {
    return { tone: "plain", parts: [{ text: "No key needed" }] };
  }
  return {
    tone: "problem",
    parts: [
      { text: "Key on the server: " },
      { code: variable },
      {
        text: " isn’t set yet. Set it where the site is deployed, then restart.",
      },
    ],
  };
}

/** A JSON value as it is written in a TypeScript file. */
function literal(value: string): string {
  return JSON.stringify(value);
}

/**
 * The entry a provider of `kind` is added with, inside `ai({ providers })`,
 * with the name and address an OpenAI-compatible service needs and an Azure
 * resource name to replace.
 */
function configEntry(
  kind: AIProviderKind,
  compatible: { readonly id: string; readonly address: string }
): string {
  switch (kind) {
    case "azure":
      return `{ kind: "azure", resourceName: "your-resource" }`;
    case "bedrock":
      return `{ kind: "bedrock", region: "us-east-1" }`;
    case "openai-compatible":
      return `{ kind: "openai-compatible", id: ${literal(compatible.id)}, baseURL: ${literal(compatible.address)} }`;
    default:
      return `{ kind: ${literal(kind)} }`;
  }
}

/** The whole line that adds a provider of `kind` in `nextly.config.ts`. */
export function configLine(
  kind: AIProviderKind,
  compatible: { readonly id: string; readonly address: string }
): string {
  return `ai({ providers: [${configEntry(kind, compatible)}] })`;
}
