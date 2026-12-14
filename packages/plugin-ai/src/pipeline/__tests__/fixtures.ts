/**
 * What the pipeline's unit tests share: a runtime over one OpenAI-compatible
 * provider whose transport is a stand-in the case controls, a task, a
 * request core has admitted, and a site holding one entry.
 */
import { secret } from "@nextlyhq/plugin-sdk";
import { INVALID_SPAN_CONTEXT, trace, type Tracer } from "@opentelemetry/api";
import type { AIProviderRunRequest, AITaskRef } from "nextly/ai-contract";
import { z } from "zod";

import { resolveOptions } from "../../options";
import { pipelinePendingRunner } from "../../provider";
import type { FetchFunction } from "../../providers/catalog";
import { createAIRuntime, type AIRuntime } from "../../runtime";
import type { NeverSendField } from "../never-send";
import type { PipelineSite } from "../site";
import type { PipelineTask } from "../types";

/** The key the provider is configured with, which no message may carry. */
export const KEY = "sk-box-key-never-shown";

/** A phrase that only the site's content holds. */
export const CONTENT_PHRASE = "the-red-bicycle-in-the-private-draft";

/** A chat completion answering `content`, as OpenAI's API answers one. */
export function completion(content: string): Response {
  return new Response(
    JSON.stringify({
      id: "chatcmpl-1",
      object: "chat.completion",
      created: 1_764_720_000,
      model: "m1",
      choices: [
        {
          index: 0,
          message: { role: "assistant", content },
          finish_reason: "stop",
        },
      ],
      usage: { prompt_tokens: 11, completion_tokens: 7, total_tokens: 18 },
    }),
    { status: 200, headers: { "content-type": "application/json" } }
  );
}

/** A provider's failure with `status`, its body echoing the key, as providers do. */
export function failure(status: number): Response {
  return new Response(
    JSON.stringify({ error: { message: `Incorrect API key: ${KEY}` } }),
    { status, headers: { "content-type": "application/json" } }
  );
}

/** A transport that answers each request in turn and keeps what it was sent. */
export function transport(
  answer: (attempt: number, init: RequestInit | undefined) => Promise<Response>
): FetchFunction & { bodies: Record<string, unknown>[]; urls: string[] } {
  const bodies: Record<string, unknown>[] = [];
  const urls: string[] = [];
  const fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    urls.push(new Request(input).url);
    bodies.push(
      JSON.parse(typeof init?.body === "string" ? init.body : "{}") as Record<
        string,
        unknown
      >
    );
    return answer(bodies.length, init);
  }) as FetchFunction;
  return Object.assign(fetch, { bodies, urls });
}

/**
 * A runtime over the provider `box` (and `spare`, for a fallback), each role
 * on `box`'s `m1`, with `fetch` as the transport.
 */
export function runtimeOver(
  fetch: FetchFunction,
  options: { fallback?: boolean } = {}
): AIRuntime {
  const resolved = resolveOptions({
    providers: [
      {
        kind: "openai-compatible",
        id: "box",
        baseURL: "https://models.example.com/v1",
      },
      {
        kind: "openai-compatible",
        id: "spare",
        baseURL: "https://spare.example.com/v1",
      },
    ],
  });
  const runtime = createAIRuntime(
    {
      ...resolved,
      roles: {
        fast: {
          provider: "box",
          model: "m1",
          ...(options.fallback === true
            ? { fallback: { provider: "spare", model: "s1" } }
            : {}),
        },
      },
    },
    pipelinePendingRunner
  );
  runtime.useTransport(fetch);
  // The key comes from the stores, as a key saved in the settings would.
  runtime.useStores({ apiKey: () => Promise.resolve(secret(KEY)) });
  return runtime;
}

/** The task every case runs: it reads the entry's title and body, and answers alt text. */
export function altTextTask(
  overrides: Partial<PipelineTask> = {}
): PipelineTask {
  return {
    owner: "@test/media",
    name: "alt-text",
    version: 2,
    title: "Alt text",
    description: "Describes an image.",
    input: z.object({ image: z.string() }),
    output: z.object({ alt: z.string() }),
    role: "fast",
    instructions: "Describe the image in one sentence.",
    reads: ["title", "body"],
    resultGoesTo: "caller",
    ...overrides,
  };
}

/** What core hands over for one admitted run of `task` on `posts/p1`. */
export function requestFor(
  task: PipelineTask,
  input: unknown = { image: "red-bicycle.jpg" }
): AIProviderRunRequest {
  const ref: AITaskRef = {
    owner: task.owner,
    name: task.name,
    role: task.role,
    writesToTarget: task.resultGoesTo !== "caller",
  };
  return {
    task: ref,
    input,
    target: { collection: "posts", id: "p1" },
    personId: "person-1",
    agent: null,
  };
}

/** A site holding `entries` by `collection/id`, and the never-send list given. */
export function siteWith(
  entries: Record<string, Record<string, unknown>>,
  neverSend: readonly NeverSendField[] = [],
  passwordFields: Record<string, readonly string[]> = {}
): PipelineSite & { reads: string[]; logged: string[] } {
  const reads: string[] = [];
  const logged: string[] = [];
  return {
    reads,
    logged,
    readEntry: (collection, id) => {
      reads.push(`${collection}/${id}`);
      return Promise.resolve(entries[`${collection}/${id}`] ?? null);
    },
    neverSend: () => Promise.resolve(neverSend),
    passwordFields: collection => new Set(passwordFields[collection] ?? []),
    logger: {
      info: message => {
        logged.push(message);
      },
      warn: message => {
        logged.push(message);
      },
    },
  };
}

/** The post every case's run is about, its body holding the content phrase. */
export const POST = {
  title: "Spring ride",
  body: `A photo of ${CONTENT_PHRASE}.`,
  internalNotes: "not declared, never sent",
};

/** A tracer that records nothing, for the cases that aren't about spans. */
export const noTracer: Tracer = {
  startSpan: () => trace.wrapSpanContext(INVALID_SPAN_CONTEXT),
  startActiveSpan: () => {
    throw new Error("the pipeline starts its spans explicitly");
  },
};

/** What a rejected promise rejected with. */
export function rejection(promise: Promise<unknown>): Promise<unknown> {
  return promise.then(
    () => {
      throw new Error("expected the run to fail");
    },
    (error: unknown) => error
  );
}
