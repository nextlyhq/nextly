import { createServer, type IncomingMessage } from "node:http";
import type { AddressInfo } from "node:net";

/** One request a stub model server received. */
export interface StubRequest {
  path: string;
  body: { model?: string; messages?: unknown };
}

/** A model server on this machine, answering as an OpenAI-compatible service. */
export interface StubModelServer {
  /** The address to configure, as `http://127.0.0.1:<port>/v1`. */
  baseURL: string;
  /** Every request it received, in order. */
  requests: StubRequest[];
  close(): Promise<void>;
}

async function bodyOf(request: IncomingMessage): Promise<string> {
  const chunks: Buffer[] = [];
  for await (const chunk of request) chunks.push(chunk as Buffer);
  return Buffer.concat(chunks).toString("utf8");
}

/**
 * Starts a server on the loopback address that answers every chat completion
 * with `answer` as the assistant's message, as an OpenAI-compatible service
 * (Ollama, LM Studio) does, and keeps what it was sent. Configured by its
 * address alone, it is a provider added by configuration.
 */
export async function startStubModelServer(
  answer: unknown
): Promise<StubModelServer> {
  const requests: StubRequest[] = [];
  const server = createServer((request, response) => {
    void bodyOf(request).then(text => {
      const body = JSON.parse(text || "{}") as StubRequest["body"];
      requests.push({ path: request.url ?? "", body });
      response.setHeader("content-type", "application/json");
      response.end(
        JSON.stringify({
          id: "chatcmpl-stub",
          object: "chat.completion",
          created: 1_764_720_000,
          model: body.model ?? "",
          choices: [
            {
              index: 0,
              message: { role: "assistant", content: JSON.stringify(answer) },
              finish_reason: "stop",
            },
          ],
          usage: { prompt_tokens: 5, completion_tokens: 3, total_tokens: 8 },
        })
      );
    });
  });
  await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address() as AddressInfo;
  return {
    baseURL: `http://127.0.0.1:${port}/v1`,
    requests,
    close: () =>
      new Promise<void>((resolve, reject) =>
        server.close(error => (error ? reject(error) : resolve()))
      ),
  };
}

/** What a network guard saw, and the way to take it down. */
export interface NetworkGuard {
  /** Every address a request was made for, in order. */
  requested: string[];
  restore(): void;
}

/**
 * Replaces the process's `fetch` for a test: a request to any origin not in
 * `allowed` fails, and every request is kept. The package reads the global
 * `fetch` when it calls out, so whatever it sends passes through here.
 */
export function installNetworkGuard(allowed: readonly string[]): NetworkGuard {
  const original = globalThis.fetch;
  const origins = new Set(allowed.map(address => new URL(address).origin));
  const requested: string[] = [];
  globalThis.fetch = (input, init) => {
    const url = new Request(input).url;
    requested.push(url);
    if (!origins.has(new URL(url).origin)) {
      return Promise.reject(
        new Error(`the network guard refused a request to ${url}`)
      );
    }
    return original(input, init);
  };
  return {
    requested,
    restore: () => {
      globalThis.fetch = original;
    },
  };
}
