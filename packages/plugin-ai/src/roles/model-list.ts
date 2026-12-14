import type { AIModelRole } from "nextly/ai-contract";

import type { AIProviderKind } from "../options";

/**
 * What a model can do, as far as a role cares:
 *
 * - `text`: answers text from text, which the "fast" and "writer" roles need;
 * - `images-in`: takes images in as well, which "vision" needs;
 * - `vectors`: turns text into vectors, which "embedding" needs;
 * - `image-out`: makes images, which "image" needs.
 */
export type ModelAbility = "text" | "images-in" | "vectors" | "image-out";

/** One provider kind's models as its own documentation lists them, on a date. */
export interface ProviderModelList {
  /** The day the sources were read, as `YYYY-MM-DD`. */
  readonly checked: string;
  /** Where the models and what they do were read: the provider's own pages. */
  readonly sources: readonly string[];
  /** Each model's name, as the provider spells it, and what it can do. */
  readonly models: Readonly<Record<string, readonly ModelAbility[]>>;
  /**
   * The model proposed for each role the provider offers. A role left out is
   * one the provider has no model for (Anthropic makes no embeddings), or one
   * whose models are named by the owner (an Azure deployment).
   */
  readonly proposed: Readonly<Partial<Record<AIModelRole, string>>>;
  /** Why a kind proposes nothing, when it doesn't, in plain words. */
  readonly note?: string;
}

const CHAT_WITH_IMAGES: readonly ModelAbility[] = ["text", "images-in"];
const VECTORS: readonly ModelAbility[] = ["vectors"];
const MAKES_IMAGES: readonly ModelAbility[] = ["image-out"];
const MAKES_IMAGES_FROM_IMAGES: readonly ModelAbility[] = [
  "image-out",
  "images-in",
];

/**
 * The dated list the package ships: for each provider kind, the models its
 * documentation listed on the day it was read, what each can do, and the
 * model proposed for each role when the provider is set up. The owner may
 * change any proposal before saving; a model this list doesn't name is
 * allowed and shown as untested.
 *
 * It is data, read on the date given, so it ages: a model named here that a
 * provider has since retired fails at its first run like any other, and the
 * list is refreshed with each release that touches it. Model names in the
 * owner's config or settings never depend on it.
 */
export const MODEL_LIST: Readonly<Record<AIProviderKind, ProviderModelList>> = {
  openai: {
    checked: "2026-12-14",
    sources: [
      "https://developers.openai.com/api/docs/models",
      "https://developers.openai.com/api/docs/models/all",
      "https://developers.openai.com/api/docs/models/gpt-6-luna",
      "https://developers.openai.com/api/docs/models/gpt-image-2.6-flare",
      "https://developers.openai.com/api/docs/models/text-embedding-3-small",
    ],
    models: {
      "gpt-6.3-astra": CHAT_WITH_IMAGES,
      "gpt-6.2-astra": CHAT_WITH_IMAGES,
      "gpt-6-astra": CHAT_WITH_IMAGES,
      "gpt-6.2-sol": CHAT_WITH_IMAGES,
      "gpt-6.1-sol": CHAT_WITH_IMAGES,
      "gpt-6-sol": CHAT_WITH_IMAGES,
      "gpt-6.1-terra": CHAT_WITH_IMAGES,
      "gpt-6-luna": CHAT_WITH_IMAGES,
      "text-embedding-3-small": VECTORS,
      "text-embedding-3-large": VECTORS,
      "gpt-image-2.6-sunburst": MAKES_IMAGES_FROM_IMAGES,
      "gpt-image-2.6-flare": MAKES_IMAGES_FROM_IMAGES,
    },
    proposed: {
      fast: "gpt-6-luna",
      writer: "gpt-6.2-sol",
      vision: "gpt-6.1-terra",
      embedding: "text-embedding-3-small",
      image: "gpt-image-2.6-flare",
    },
  },
  anthropic: {
    checked: "2026-12-14",
    sources: [
      "https://platform.claude.com/docs/en/about-claude/models/overview",
    ],
    // Every current Claude model takes images in; Anthropic offers no
    // embedding or image model, so those roles go to another provider.
    models: {
      "claude-fable-5-2": CHAT_WITH_IMAGES,
      "claude-opus-5-5": CHAT_WITH_IMAGES,
      "claude-sonnet-5-5": CHAT_WITH_IMAGES,
      "claude-haiku-5-5": CHAT_WITH_IMAGES,
    },
    proposed: {
      fast: "claude-haiku-5-5",
      writer: "claude-sonnet-5-5",
      vision: "claude-haiku-5-5",
    },
  },
  google: {
    checked: "2026-12-14",
    sources: [
      "https://aistudio.google.com/docs/models",
      "https://aistudio.google.com/docs/models/gemini-3.8-flash",
      "https://aistudio.google.com/docs/models/gemini-3.5-flash-lite",
      "https://aistudio.google.com/docs/models/gemini-3.1-flash-image",
    ],
    // Only the models the page marks stable are proposed; Gemini 4 had no
    // stability label when it was read.
    models: {
      "gemini-3.8-flash": CHAT_WITH_IMAGES,
      "gemini-3.5-flash-lite": CHAT_WITH_IMAGES,
      "gemini-embedding-2": VECTORS,
      "gemini-3.1-flash-image": [...MAKES_IMAGES_FROM_IMAGES, "text"],
    },
    proposed: {
      fast: "gemini-3.5-flash-lite",
      writer: "gemini-3.8-flash",
      vision: "gemini-3.5-flash-lite",
      embedding: "gemini-embedding-2",
      image: "gemini-3.1-flash-image",
    },
  },
  mistral: {
    checked: "2026-12-14",
    sources: [
      "https://docs.mistral.ai/inference/model-selection",
      "https://docs.mistral.ai/models/mistral-small-4-0-26-03",
      "https://docs.mistral.ai/api/endpoint/embeddings",
    ],
    // Mistral offers no image model.
    models: {
      "mistral-large-latest": CHAT_WITH_IMAGES,
      "mistral-small-latest": CHAT_WITH_IMAGES,
      "mistral-embed": VECTORS,
    },
    proposed: {
      fast: "mistral-small-latest",
      writer: "mistral-large-latest",
      vision: "mistral-small-latest",
      embedding: "mistral-embed",
    },
  },
  azure: {
    checked: "2026-12-14",
    sources: [],
    models: {},
    proposed: {},
    note: "An Azure OpenAI model is called by the name of the owner's own deployment, so there is nothing to propose: each name is untested until Test my key passes.",
  },
  bedrock: {
    checked: "2026-12-14",
    sources: [
      "https://docs.aws.amazon.com/bedrock/latest/userguide/model-cards.html",
      "https://docs.aws.amazon.com/bedrock/latest/userguide/model-card-anthropic-claude-haiku-5-5.html",
      "https://docs.aws.amazon.com/bedrock/latest/userguide/model-card-amazon-titan-text-embeddings-v2.html",
      "https://docs.aws.amazon.com/bedrock/latest/userguide/model-card-amazon-nova-canvas.html",
    ],
    // Claude on Bedrock is reached through an inference profile, not in a
    // single region; the global one works from any region, and the owner
    // may pick a geography's (`us.`, `eu.`) to keep requests within it.
    // Nova Canvas, Bedrock's image model, reached its end of life on
    // 30 September 2026, so no image model is proposed.
    models: {
      "global.anthropic.claude-haiku-5-5": CHAT_WITH_IMAGES,
      "global.anthropic.claude-sonnet-5-5": CHAT_WITH_IMAGES,
      "global.anthropic.claude-opus-5-5": CHAT_WITH_IMAGES,
      "amazon.titan-embed-text-v2:0": VECTORS,
    },
    proposed: {
      fast: "global.anthropic.claude-haiku-5-5",
      writer: "global.anthropic.claude-sonnet-5-5",
      vision: "global.anthropic.claude-haiku-5-5",
      embedding: "amazon.titan-embed-text-v2:0",
    },
  },
  gateway: {
    checked: "2026-12-14",
    sources: [
      "https://vercel.com/docs/ai-gateway/models-and-providers",
      "https://ai-gateway.vercel.sh/v1/models",
    ],
    models: {
      "openai/gpt-6-luna": CHAT_WITH_IMAGES,
      "openai/gpt-6.2-sol": CHAT_WITH_IMAGES,
      "anthropic/claude-haiku-5.5": CHAT_WITH_IMAGES,
      "anthropic/claude-sonnet-5.5": CHAT_WITH_IMAGES,
      "google/gemini-3.5-flash-lite": CHAT_WITH_IMAGES,
      "google/gemini-3.8-flash": CHAT_WITH_IMAGES,
      "openai/text-embedding-3-small": VECTORS,
      "google/gemini-embedding-2": VECTORS,
      "openai/gpt-image-2.6-flare": MAKES_IMAGES,
    },
    proposed: {
      fast: "openai/gpt-6-luna",
      writer: "anthropic/claude-sonnet-5.5",
      vision: "google/gemini-3.5-flash-lite",
      embedding: "openai/text-embedding-3-small",
      image: "openai/gpt-image-2.6-flare",
    },
  },
  "openai-compatible": {
    checked: "2026-12-14",
    sources: [],
    models: {},
    proposed: {},
    note: "An OpenAI-compatible service serves whatever models it runs, so there is nothing to propose: each name is untested until Test my key passes.",
  },
};
