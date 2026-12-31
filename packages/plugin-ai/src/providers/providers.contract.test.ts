/**
 * Each provider kind against a recorded response, through the package's own
 * path: the options, the runtime, the transport the plugin is given at its
 * start (core's `ctx.fetch`) and the runner core calls. The transport answers
 * from the recording and keeps what it was sent, so each case shows where the
 * request went, how it carried the key, that it named the model and carried
 * the input, and how the answer and its usage came back.
 *
 * The recordings follow each provider's documented response; nothing here
 * reaches the network.
 */
import type { AIProviderRunRequest } from "nextly/ai-contract";
import { afterEach, describe, expect, it, vi } from "vitest";

import { resolveOptions, type AIProviderOptions } from "../options";
import { createAIProvider, directRunner } from "../provider";
import { createAIRuntime, type AIRuntime } from "../runtime";

import type { FetchFunction } from "./catalog";

interface Sent {
  url: string;
  method: string;
  headers: Headers;
  body: string;
}

/** A transport answering every request with `body`, keeping what it was sent. */
function recorded(
  body: string,
  contentType = "application/json"
): { transport: FetchFunction; sent: Sent[] } {
  const sent: Sent[] = [];
  const transport: FetchFunction = async (input, init) => {
    const request = new Request(input, init);
    sent.push({
      url: request.url,
      method: request.method,
      headers: request.headers,
      body: await request.text(),
    });
    return new Response(body, {
      status: 200,
      headers: { "content-type": contentType },
    });
  };
  return { transport, sent };
}

/** The runtime for `options`, sending through `transport` as it does once started. */
function runtimeOver(
  options: Parameters<typeof createAIRuntime>[0],
  transport: FetchFunction
): AIRuntime {
  const runtime = createAIRuntime(options, directRunner);
  runtime.useTransport(transport);
  return runtime;
}

/** The answer every recording carries, and the input every run sends. */
const ANSWER = '{"alt":"A red bicycle against a white wall."}';
const INPUT = { image: "https://cdn.example/red-bicycle.jpg" };

function runRequest(): AIProviderRunRequest {
  return {
    task: {
      owner: "@test/media",
      name: "alt-text",
      role: "writer",
      writesToTarget: false,
    },
    input: INPUT,
    target: null,
    personId: "person-1",
    agent: null,
    startedBy: "api",
    jobId: null,
  };
}

const chatCompletion = JSON.stringify({
  id: "chatcmpl-1",
  object: "chat.completion",
  created: 1_764_720_000,
  model: "m1",
  choices: [
    {
      index: 0,
      message: { role: "assistant", content: ANSWER },
      finish_reason: "stop",
    },
  ],
  usage: { prompt_tokens: 11, completion_tokens: 7, total_tokens: 18 },
});

const openAIResponse = JSON.stringify({
  id: "resp_1",
  object: "response",
  created_at: 1_764_720_000,
  status: "completed",
  model: "m1",
  output: [
    {
      type: "message",
      id: "msg_1",
      role: "assistant",
      status: "completed",
      content: [{ type: "output_text", text: ANSWER, annotations: [] }],
    },
  ],
  incomplete_details: null,
  usage: {
    input_tokens: 11,
    output_tokens: 7,
    total_tokens: 18,
    input_tokens_details: { cached_tokens: 0 },
    output_tokens_details: { reasoning_tokens: 0 },
  },
});

interface Case {
  provider: AIProviderOptions;
  keyEnv: Record<string, string>;
  url: string;
  /** How the request carried the key, read from its headers. */
  auth: (headers: Headers) => void;
  /** Where the model's name travelled. */
  model: (sent: Sent) => void;
  response: string;
}

const bearer = (headers: Headers) =>
  expect(headers.get("authorization")).toBe("Bearer test-key");
const inBody = (sent: Sent) =>
  expect(JSON.parse(sent.body)).toMatchObject({ model: "m1" });

const CASES: Record<string, Case> = {
  OpenAI: {
    provider: { kind: "openai" },
    keyEnv: { OPENAI_API_KEY: "test-key" },
    url: "https://api.openai.com/v1/responses",
    auth: bearer,
    model: inBody,
    response: openAIResponse,
  },
  Anthropic: {
    provider: { kind: "anthropic" },
    keyEnv: { ANTHROPIC_API_KEY: "test-key" },
    url: "https://api.anthropic.com/v1/messages",
    auth: headers => expect(headers.get("x-api-key")).toBe("test-key"),
    model: inBody,
    response: JSON.stringify({
      id: "msg_1",
      type: "message",
      role: "assistant",
      model: "m1",
      content: [{ type: "text", text: ANSWER }],
      stop_reason: "end_turn",
      stop_sequence: null,
      usage: { input_tokens: 11, output_tokens: 7 },
    }),
  },
  Google: {
    provider: { kind: "google" },
    keyEnv: { GOOGLE_GENERATIVE_AI_API_KEY: "test-key" },
    url: "https://generativelanguage.googleapis.com/v1beta/models/m1:generateContent",
    auth: headers => expect(headers.get("x-goog-api-key")).toBe("test-key"),
    model: sent => expect(sent.url).toContain("/models/m1:"),
    response: JSON.stringify({
      candidates: [
        {
          content: { role: "model", parts: [{ text: ANSWER }] },
          finishReason: "STOP",
          index: 0,
        },
      ],
      usageMetadata: {
        promptTokenCount: 11,
        candidatesTokenCount: 7,
        totalTokenCount: 18,
      },
      modelVersion: "m1",
    }),
  },
  Mistral: {
    provider: { kind: "mistral" },
    keyEnv: { MISTRAL_API_KEY: "test-key" },
    url: "https://api.mistral.ai/v1/chat/completions",
    auth: bearer,
    model: inBody,
    response: chatCompletion,
  },
  "Azure OpenAI": {
    provider: { kind: "azure", resourceName: "acme" },
    keyEnv: { AZURE_API_KEY: "test-key" },
    url: "https://acme.openai.azure.com/openai/v1/responses?api-version=v1",
    auth: headers => expect(headers.get("api-key")).toBe("test-key"),
    model: inBody,
    response: openAIResponse,
  },
  "Amazon Bedrock": {
    provider: { kind: "bedrock", region: "us-east-1" },
    keyEnv: {
      AWS_ACCESS_KEY_ID: "AKIDEXAMPLE",
      AWS_SECRET_ACCESS_KEY: "test-secret",
    },
    url: "https://bedrock-runtime.us-east-1.amazonaws.com/model/m1/converse",
    auth: headers =>
      expect(headers.get("authorization")).toMatch(
        /^AWS4-HMAC-SHA256 Credential=AKIDEXAMPLE\/\d{8}\/us-east-1\/bedrock\/aws4_request/
      ),
    model: sent => expect(sent.url).toContain("/model/m1/"),
    response: JSON.stringify({
      output: { message: { role: "assistant", content: [{ text: ANSWER }] } },
      stopReason: "end_turn",
      usage: { inputTokens: 11, outputTokens: 7, totalTokens: 18 },
      metrics: { latencyMs: 120 },
    }),
  },
  "Vercel AI Gateway": {
    provider: { kind: "gateway" },
    keyEnv: { AI_GATEWAY_API_KEY: "test-key" },
    url: "https://ai-gateway.vercel.sh/v4/ai/language-model",
    auth: bearer,
    model: sent => expect(sent.headers.get("ai-language-model-id")).toBe("m1"),
    response: JSON.stringify({
      content: [{ type: "text", text: ANSWER }],
      finishReason: { unified: "stop", raw: "stop" },
      usage: {
        inputTokens: { total: 11, noCache: 11, cacheRead: 0, cacheWrite: 0 },
        outputTokens: { total: 7, text: 7, reasoning: 0 },
      },
      warnings: [],
    }),
  },
  "an OpenAI-compatible service (Ollama)": {
    provider: {
      kind: "openai-compatible",
      id: "ollama",
      baseURL: "http://localhost:11434/v1",
      apiKeyEnv: "OLLAMA_API_KEY",
    },
    keyEnv: { OLLAMA_API_KEY: "test-key" },
    url: "http://localhost:11434/v1/chat/completions",
    auth: bearer,
    model: inBody,
    response: chatCompletion,
  },
};

afterEach(() => {
  vi.unstubAllEnvs();
});

describe.each(Object.entries(CASES))(
  "%s, from a recorded response",
  (_name, c) => {
    it("is called at its address with its key, the model and the input, and answers", async () => {
      for (const [name, value] of Object.entries(c.keyEnv))
        vi.stubEnv(name, value);
      const options = resolveOptions({ providers: [c.provider] });
      const providerId = options.providers[0]?.id ?? "";
      const withRole = {
        ...options,
        roles: { writer: { provider: providerId, model: "m1" } },
      };
      const { transport, sent } = recorded(c.response);
      const provider = createAIProvider(runtimeOver(withRole, transport));

      const outcome = await provider.run(runRequest());

      expect(sent).toHaveLength(1);
      const [request] = sent as [Sent];
      expect(request.method).toBe("POST");
      expect(request.url).toBe(c.url);
      c.auth(request.headers);
      c.model(request);
      // The input travels as the run's data, whatever the provider's format.
      expect(request.body).toContain("red-bicycle.jpg");
      expect(outcome).toEqual({
        output: { alt: "A red bicycle against a white wall." },
        usage: {
          model: "m1",
          tokensIn: 11,
          tokensOut: 7,
          estimatedCostMicroUsd: null,
        },
      });
    });
  }
);

describe("a key the owner names", () => {
  const withRole = (options: ReturnType<typeof resolveOptions>) => ({
    ...options,
    roles: { writer: { provider: "openai", model: "m1" } },
  });

  it("is the key sent, not the kind's usual one", async () => {
    vi.stubEnv("SITE_OPENAI_KEY", "site-key");
    vi.stubEnv("OPENAI_API_KEY", "usual-key");
    const options = resolveOptions({
      providers: [{ kind: "openai", apiKeyEnv: "SITE_OPENAI_KEY" }],
    });
    const { transport, sent } = recorded(openAIResponse);
    await createAIProvider(runtimeOver(withRole(options), transport)).run(
      runRequest()
    );
    expect(sent[0]?.headers.get("authorization")).toBe("Bearer site-key");
  });

  it("refuses the run when unset, rather than falling back to the usual one", async () => {
    vi.stubEnv("SITE_OPENAI_KEY", "");
    vi.stubEnv("OPENAI_API_KEY", "usual-key");
    const options = resolveOptions({
      providers: [{ kind: "openai", apiKeyEnv: "SITE_OPENAI_KEY" }],
    });
    const { transport, sent } = recorded(openAIResponse);
    const provider = createAIProvider(
      runtimeOver(withRole(options), transport)
    );
    await expect(provider.run(runRequest())).rejects.toMatchObject({
      logContext: {
        reason: "ai-provider-key-missing",
        variable: "SITE_OPENAI_KEY",
      },
    });
    expect(sent).toHaveLength(0);
  });
});

describe("an OpenAI-compatible service, streamed and embedding", () => {
  const options = resolveOptions({
    providers: [
      {
        kind: "openai-compatible",
        id: "local",
        baseURL: "http://localhost:11434/v1",
      },
    ],
  });
  const roles = {
    writer: { provider: "local", model: "m1" },
    embedding: { provider: "local", model: "e1" },
  };

  it("streams the answer's text as it arrives, then its usage", async () => {
    const chunk = (delta: object, finish: string | null, usage?: object) =>
      `data: ${JSON.stringify({
        id: "chatcmpl-1",
        object: "chat.completion.chunk",
        created: 1_764_720_000,
        model: "m1",
        choices: [{ index: 0, delta, finish_reason: finish }],
        ...(usage === undefined ? {} : { usage }),
      })}\n\n`;
    const body =
      chunk({ role: "assistant", content: "A red " }, null) +
      chunk({ content: "bicycle." }, null) +
      chunk({}, "stop", {
        prompt_tokens: 11,
        completion_tokens: 7,
        total_tokens: 18,
      }) +
      "data: [DONE]\n\n";
    const { transport, sent } = recorded(body, "text/event-stream");
    const provider = createAIProvider(
      runtimeOver({ ...options, roles }, transport)
    );

    const stream = await provider.stream(runRequest());
    const parts: string[] = [];
    for await (const part of stream.text) parts.push(part);

    expect(JSON.parse(sent[0]?.body ?? "{}")).toMatchObject({
      model: "m1",
      stream: true,
    });
    expect(parts.join("")).toBe("A red bicycle.");
    expect(await stream.usage).toEqual({
      model: "m1",
      tokensIn: 11,
      tokensOut: 7,
      estimatedCostMicroUsd: null,
    });
  });

  it("embeds texts with the embedding role's model", async () => {
    const { transport, sent } = recorded(
      JSON.stringify({
        object: "list",
        data: [{ object: "embedding", index: 0, embedding: [0.25, -0.5] }],
        model: "e1",
        usage: { prompt_tokens: 3, total_tokens: 3 },
      })
    );
    const provider = createAIProvider(
      runtimeOver({ ...options, roles }, transport)
    );

    const outcome = await provider.embed({
      texts: ["a red bicycle"],
      personId: null,
      agent: null,
    });

    expect(sent[0]?.url).toBe("http://localhost:11434/v1/embeddings");
    expect(JSON.parse(sent[0]?.body ?? "{}")).toMatchObject({
      model: "e1",
      input: ["a red bicycle"],
    });
    expect(outcome).toEqual({
      vectors: [[0.25, -0.5]],
      usage: {
        model: "e1",
        tokensIn: 3,
        tokensOut: 0,
        estimatedCostMicroUsd: null,
      },
    });
  });
});
