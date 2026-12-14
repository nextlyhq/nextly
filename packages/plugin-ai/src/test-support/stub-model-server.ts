import {
  createServer,
  type IncomingMessage,
  type Server,
  type ServerResponse,
} from "node:http";
import type { AddressInfo } from "node:net";

/** One request a stub model server received. */
export interface StubRequest {
  path: string;
  /** The `Authorization` header, which carries the provider's key. */
  authorization: string | undefined;
  body: { model?: string; messages?: unknown };
}

/** A model server on this machine, answering as an OpenAI-compatible service. */
export interface StubModelServer {
  /** The address to configure, as `http://localhost:<port>/v1`. */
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

/** Starts `server` listening on `host`, at `port` (0 for any free one). */
function listening(server: Server, host: string, port: number): Promise<void> {
  return new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(port, host, () => {
      server.off("error", reject);
      resolve();
    });
  });
}

/** Stops `server`, settling once its connections are closed. */
function closed(server: Server): Promise<void> {
  return new Promise<void>((resolve, reject) =>
    server.close(error => (error ? reject(error) : resolve()))
  );
}

/**
 * Starts a server on this machine's loopback addresses that answers every chat completion
 * with `answer` as the assistant's message, as an OpenAI-compatible service
 * (Ollama, LM Studio) does, and keeps what it was sent. Configured by its
 * address alone, it is a provider added by configuration.
 */
export async function startStubModelServer(
  answer: unknown
): Promise<StubModelServer> {
  const requests: StubRequest[] = [];
  const answerRequest = (
    request: IncomingMessage,
    response: ServerResponse
  ) => {
    void bodyOf(request).then(text => {
      const body = JSON.parse(text || "{}") as StubRequest["body"];
      requests.push({
        path: request.url ?? "",
        authorization: request.headers.authorization,
        body,
      });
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
  };
  // Configured as `localhost`, the one name core's plugin transport sends plain
  // http to, and only in development or a test. The name can resolve to either
  // loopback address, and the transport tries no second address for a POST, so
  // the stub answers on both: IPv4 at a free port, then IPv6 at the same one
  // where this machine has it.
  const servers = [createServer(answerRequest)];
  await listening(servers[0], "127.0.0.1", 0);
  const { port } = servers[0].address() as AddressInfo;
  const v6 = createServer(answerRequest);
  await listening(v6, "::1", port).then(
    () => servers.push(v6),
    () => undefined
  );
  return {
    baseURL: `http://localhost:${port}/v1`,
    requests,
    close: async () => {
      await Promise.all(servers.map(closed));
    },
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
 * `allowed` fails, and every request is kept. The package's own requests go
 * through core's transport instead, so with nothing allowed this is a tripwire:
 * a request that reached it was sent some other way.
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
