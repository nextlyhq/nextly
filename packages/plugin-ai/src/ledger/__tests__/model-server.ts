/**
 * A model server on this machine for the ledger's suites, answering as an
 * OpenAI-compatible service: every chat completion with `{ alt: answer }`,
 * having used 5 tokens in and 3 out, and every embedding with one vector
 * per text, having used {@link EMBED_TOKENS} tokens. It keeps what it was
 * sent, by path. Served on both loopback addresses at one port, as
 * `localhost` may resolve to either.
 */
import {
  createServer,
  type IncomingMessage,
  type Server,
  type ServerResponse,
} from "node:http";
import type { AddressInfo } from "node:net";

/** The tokens every embedding reports it used. */
export const EMBED_TOKENS = 6;

/** One request the server received. */
export interface ModelRequest {
  readonly path: string;
  readonly body: {
    model?: string;
    input?: unknown;
    messages?: unknown;
    /** The most tokens the answer may use, where the request caps it. */
    max_tokens?: unknown;
  };
}

/** The server, its address and what it was sent. */
export interface LedgerModels {
  /** The address to configure, as `http://localhost:<port>/v1`. */
  readonly baseURL: string;
  /** Every request, in order. */
  readonly requests: ModelRequest[];
  /** Whether embeddings fail, with a 503 a fallback answers. */
  failEmbeddings: boolean;
  close(): Promise<void>;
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

/** Starts the server; `answer` is what every chat completion answers. */
export async function startLedgerModels(
  answer: unknown
): Promise<LedgerModels> {
  const requests: ModelRequest[] = [];
  const state = { failEmbeddings: false };
  const handle = (request: IncomingMessage, response: ServerResponse) => {
    const chunks: Buffer[] = [];
    request.on("data", (chunk: Buffer) => chunks.push(chunk));
    request.on("end", () => {
      const body = JSON.parse(
        Buffer.concat(chunks).toString("utf8") || "{}"
      ) as ModelRequest["body"];
      const path = request.url ?? "";
      requests.push({ path, body });
      response.setHeader("content-type", "application/json");
      if (path.endsWith("/embeddings") && state.failEmbeddings) {
        response.statusCode = 503;
        response.end(JSON.stringify({ error: { message: "busy" } }));
        return;
      }
      if (path.endsWith("/embeddings")) {
        const texts = Array.isArray(body.input) ? body.input : [body.input];
        response.end(
          JSON.stringify({
            object: "list",
            model: body.model ?? "",
            data: texts.map((_, index) => ({
              object: "embedding",
              index,
              embedding: [0.25, 0.5, 0.75],
            })),
            usage: { prompt_tokens: EMBED_TOKENS, total_tokens: EMBED_TOKENS },
          })
        );
        return;
      }
      response.end(
        JSON.stringify({
          id: "chatcmpl-ledger",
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
  const servers = [createServer(handle)];
  await listening(servers[0] as Server, "127.0.0.1", 0);
  const { port } = (servers[0] as Server).address() as AddressInfo;
  const v6 = createServer(handle);
  await listening(v6, "::1", port).then(
    () => servers.push(v6),
    () => undefined
  );
  return {
    baseURL: `http://localhost:${port}/v1`,
    requests,
    get failEmbeddings() {
      return state.failEmbeddings;
    },
    set failEmbeddings(fail: boolean) {
      state.failEmbeddings = fail;
    },
    close: async () => {
      await Promise.all(servers.map(closed));
    },
  };
}
