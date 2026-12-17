import type {
  AIProviderEmbedOutcome,
  AIProviderEmbedRequest,
  AIRunUsage,
} from "nextly/ai-contract";

import { checkSpend } from "../budgets/check";
import { AI_PLUGIN_NAME } from "../name";
import { recordSpend } from "../pipeline/steps/usage";
import type { ResolvedRole } from "../roles/resolve";
import type { AIRuntime } from "../runtime";

import { monthOf } from "./month";
import type { LedgerRow } from "./record";
import { ledgerOf, type LedgerSite } from "./started";

/**
 * The task an embedding is budgeted and recorded under: the package's own,
 * named `embedding`, so a task budget can be set for embeddings, and they
 * count towards the site's and the person's budgets like any run.
 */
const EMBEDDING_TASK: Readonly<{ owner: string; name: string }> = {
  owner: AI_PLUGIN_NAME,
  name: "embedding",
};

/** Characters a token is estimated at before an embedding runs. */
const CHARACTERS_PER_TOKEN = 4;

/**
 * The tokens an embedding of `texts` is estimated at before it runs: one
 * for every four characters, the usual rule for English text, rounded up;
 * nothing out, as an embedding answers vectors, not tokens. The ledger
 * records the tokens the provider reports.
 */
function embeddingEstimate(texts: readonly string[]): {
  tokensIn: number;
  tokensOut: number;
} {
  const characters = texts.reduce((sum, text) => sum + text.length, 0);
  return {
    tokensIn: Math.ceil(characters / CHARACTERS_PER_TOKEN),
    tokensOut: 0,
  };
}

/** The provider and model that answered an embedding, as the call reported them. */
export interface EmbeddingAnswered {
  readonly outcome: AIProviderEmbedOutcome;
  readonly answeredBy: { readonly provider: string; readonly model: string };
}

/**
 * Records an embedding as `result`, answered by `answeredBy` (the role's own
 * model where none answered) and having used `usage`: priced at that
 * provider's price for the tokens it was sent alone, as an embedding answers
 * no tokens. A row that can't be written is logged by the recorder and
 * leaves the embedding as it is.
 */
async function recordEmbedding(
  ledger: LedgerSite,
  runtime: AIRuntime,
  request: AIProviderEmbedRequest,
  answeredBy: { readonly provider: string; readonly model: string },
  result: "kept" | "failed",
  usage: AIRunUsage
): Promise<number | null> {
  const { provider, model } = answeredBy;
  try {
    const recorded = await recordSpend(
      ledger,
      runtime,
      {
        provider,
        model,
        tokensIn: usage.tokensIn,
        tokensOut: 0,
        personId: request.personId,
        owner: EMBEDDING_TASK.owner,
        name: EMBEDDING_TASK.name,
      },
      (at, cost): LedgerRow => ({
        at,
        month: monthOf(at),
        taskOwner: EMBEDDING_TASK.owner,
        taskName: EMBEDDING_TASK.name,
        taskVersion: null,
        provider,
        model,
        role: "embedding",
        tokensIn: usage.tokensIn,
        tokensOut: 0,
        costMicroUsd: cost,
        personId: request.personId,
        agentId: request.agent?.id ?? null,
        // Core's embedding request says only whether an agent acted.
        startedBy: request.agent ? "agent" : "api",
        jobId: null,
        result,
      })
    );
    return recorded.estimatedCostMicroUsd;
  } catch {
    // Logged with its id by the recorder; the embedding stands.
    return null;
  }
}

/**
 * An embedding, held to the monthly budgets and recorded in the ledger as
 * a task's run is: checked before anything is sent, with its texts'
 * estimated tokens at the price of the embedding role's model (refused with
 * `AI_BUDGET_USED_UP`, or `AI_MODEL_NOT_PRICED` while a budget applies and
 * the model has no price), then `embed` asked, then a row recorded, failed
 * where the provider failed. The cost recorded goes on the usage core is
 * handed. A runtime whose plugin never started has no budgets or ledger:
 * the embedding goes straight through.
 */
export async function meteredEmbed(
  runtime: AIRuntime,
  request: AIProviderEmbedRequest,
  // Handed the role the embedding was checked against, to ask that model.
  embed: (
    request: AIProviderEmbedRequest,
    role?: ResolvedRole
  ) => Promise<EmbeddingAnswered>
): Promise<AIProviderEmbedOutcome> {
  const ledger = ledgerOf(runtime);
  if (ledger === undefined) return (await embed(request)).outcome;
  const role = await runtime.role("embedding");
  await checkSpend(
    ledger.db,
    runtime.options.providers,
    {
      task: EMBEDDING_TASK,
      role,
      personId: request.personId,
      tokens: embeddingEstimate(request.texts),
    },
    new Date()
  );
  let answered: EmbeddingAnswered;
  try {
    answered = await embed(request, role);
  } catch (error) {
    await recordEmbedding(ledger, runtime, request, role, "failed", {
      model: role.model,
      tokensIn: 0,
      tokensOut: 0,
      estimatedCostMicroUsd: null,
    });
    throw error;
  }
  const { outcome } = answered;
  const cost = await recordEmbedding(
    ledger,
    runtime,
    request,
    answered.answeredBy,
    "kept",
    outcome.usage
  );
  return {
    ...outcome,
    usage: { ...outcome.usage, estimatedCostMicroUsd: cost },
  };
}
