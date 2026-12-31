/**
 * What the pipeline's unit tests share: a runtime over one OpenAI-compatible
 * provider whose transport is a stand-in the case controls, a task, a
 * request core has admitted, and a site holding one entry.
 */
import { secret } from "@nextlyhq/plugin-sdk";
import { INVALID_SPAN_CONTEXT, trace, type Tracer } from "@opentelemetry/api";
import type {
  AIProviderRunRequest,
  AIRunContentReader,
  AITaskRef,
} from "nextly/ai-contract";

import { resolveOptions } from "../../options";
import { pipelinePendingRunner } from "../../provider";
import type { FetchFunction } from "../../providers/catalog";
import { createAIRuntime, type AIRuntime } from "../../runtime";
import type { NeverSendField } from "../never-send";
import type { CollectionFacts, PipelineSite } from "../site";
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
  options: { fallback?: boolean; openai?: boolean } = {}
): AIRuntime {
  const resolved = resolveOptions({
    providers: [
      // `box` speaks OpenAI's API at an address of its own, or, with
      // `openai`, is OpenAI itself, which takes a JSON Schema for an answer.
      options.openai === true
        ? { kind: "openai", id: "box" }
        : {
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
        embedding: { provider: "box", model: "e1" },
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
    // The shapes as core describes them to the provider, in JSON Schema.
    input: {
      type: "object",
      properties: { image: { type: "string" } },
      required: ["image"],
    },
    output: {
      type: "object",
      properties: { alt: { type: "string" } },
      required: ["alt"],
      additionalProperties: false,
    },
    role: "fast",
    instructions: "Describe the image in one sentence.",
    reads: ["title", "body"],
    resultGoesTo: "caller",
    cacheable: false,
    bulk: false,
    costHint: null,
    abilities: { structuredOutput: false, imageInput: false },
    ...overrides,
  };
}

/** A content reader for runs whose site is a fixture: every read refused. */
const unreadable: AIRunContentReader = {
  listEntries: () => Promise.reject(new Error("read through the site")),
  findEntryById: () => Promise.reject(new Error("read through the site")),
  count: () => Promise.reject(new Error("read through the site")),
  findSingle: () => Promise.reject(new Error("read through the site")),
};

/**
 * What core hands over for one admitted run of `task` on `posts/p1`: the
 * task's ref and its declaration, as core describes the task to a provider.
 */
export function requestFor(
  task: PipelineTask,
  input: unknown = { image: "red-bicycle.jpg" }
): AIProviderRunRequest {
  const { owner, name, role, ...declaration } = task;
  const ref: AITaskRef = {
    owner,
    name,
    role,
    writesToTarget: task.resultGoesTo !== "caller",
  };
  return {
    task: ref,
    declaration,
    // Core's reader, check and re-check of the caller, as a run core admitted
    // carries them: the fixture site never reads through the reader, the
    // check passes every answer, and the caller always still stands.
    content: unreadable,
    checkAnswer: output => Promise.resolve({ value: output }),
    recheckCaller: () => Promise.resolve(),
    input,
    target: { collection: "posts", id: "p1" },
    personId: "person-1",
    agent: null,
    startedBy: "api",
    jobId: null,
  };
}

/**
 * A site holding `entries` by `collection/id` (a Single by its slug), the
 * never-send list given (or a list that can't be read), and what its
 * registry says of each collection or Single: by default, a collection it
 * has, with nothing held back by type, holding no submissions. A registry
 * answer given as an error is thrown, as a registry that can't be read is.
 */
export function siteWith(
  entries: Record<string, Record<string, unknown>>,
  neverSend: readonly NeverSendField[] | Error = [],
  facts: Record<string, Partial<CollectionFacts> | Error> = {}
): PipelineSite & { reads: string[]; drafted: string[] } {
  const reads: string[] = [];
  const drafted: string[] = [];
  return {
    reads,
    drafted,
    draftSaved: run => {
      drafted.push(`${run.task.owner}/${run.task.name}`);
      return Promise.resolve();
    },
    // A Single is held under its slug alone.
    readTarget: (_request, collection, id) => {
      const at = id === undefined ? collection : `${collection}/${id}`;
      reads.push(at);
      return Promise.resolve(entries[at] ?? null);
    },
    neverSend: () =>
      neverSend instanceof Error
        ? Promise.reject(neverSend)
        : Promise.resolve(neverSend),
    collectionFacts: collection => {
      const given = facts[collection];
      if (given instanceof Error) return Promise.reject(given);
      return Promise.resolve({
        kind: "collection",
        fieldNames: null,
        heldBackPaths: new Set<string>(),
        holdsSubmissions: false,
        ...given,
      });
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
