/**
 * A model server on this machine for the key test's suite, answering as an
 * OpenAI-compatible service, by the model a request names:
 *
 * - any model, sent without the expected key: 401;
 * - `unknown`: 404 `model_not_found`; `locked`: 403; `busy`: 429
 *   `rate_limit_exceeded`; `broke`: 429 `insufficient_quota`;
 * - `plain`: a chat answer that is no JSON at all;
 * - `eyes`: "Red.", the tiny image's colour, as a model that sees it answers;
 * - any other model (`blind` among them, which ignores an image): `{"ok": true}`
 *   to a chat, one vector to an embedding,
 *   having used 5 tokens in and 3 out (6 for an embedding).
 *
 * Every error it answers echoes the key it was sent, in its body and in a
 * header, as a careless provider's can: the key test must keep it out of
 * everything it says. It keeps every request, by path and model. Served on
 * both loopback addresses at one port, as `localhost` may resolve to either.
 */
import {
  createServer,
  type IncomingMessage,
  type Server,
  type ServerResponse,
} from "node:http";
import type { AddressInfo } from "node:net";

/** One request the server received. */
export interface StubProviderRequest {
  readonly path: string;
  readonly model: string | undefined;
  /** The request's body as sent, to see what a check sends. */
  readonly body: string;
}

/** The server, its address and what it was sent. */
export interface StubProvider {
  /** The address to configure, as `http://localhost:<port>/v1`. */
  readonly baseURL: string;
  readonly requests: StubProviderRequest[];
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

/** The error each failing model answers with. */
const FAILURES: Readonly<
  Record<string, { status: number; code: string; type?: string }>
> = {
  unknown: { status: 404, code: "model_not_found" },
  locked: { status: 403, code: "permission_denied", type: "permission_error" },
  busy: { status: 429, code: "rate_limit_exceeded" },
  broke: { status: 429, code: "insufficient_quota" },
};

/**
 * What a chat model answers: `plain` no JSON at all; `eyes`, which sees the
 * image, its colour; `blind`, which takes the image in and ignores it, what
 * every other model answers, `{"ok": true}`.
 */
function answerOf(model: string | undefined): string {
  if (model === "plain") return "hello there";
  if (model === "eyes") return "Red.";
  return '{"ok": true}';
}

/** Starts the server; requests must carry `Bearer ${key()}`. */
export async function startStubProvider(
  key: () => string | undefined
): Promise<StubProvider> {
  const requests: StubProviderRequest[] = [];
  const handle = (request: IncomingMessage, response: ServerResponse) => {
    const chunks: Buffer[] = [];
    request.on("data", (chunk: Buffer) => chunks.push(chunk));
    request.on("end", () => {
      const text = Buffer.concat(chunks).toString("utf8");
      const body = JSON.parse(text || "{}") as { model?: string };
      const path = request.url ?? "";
      requests.push({ path, model: body.model, body: text });
      const sent = request.headers.authorization ?? "";
      const echo = (status: number, error: Record<string, string>) => {
        response.statusCode = status;
        response.setHeader("content-type", "application/json");
        // The key sent, echoed back, as a careless provider does.
        response.setHeader("x-echoed-authorization", sent);
        response.end(
          JSON.stringify({
            error: { ...error, message: `Rejected for ${sent}` },
          })
        );
      };
      const expected = key();
      if (expected !== undefined && sent !== `Bearer ${expected}`) {
        echo(401, { code: "invalid_api_key", type: "invalid_request_error" });
        return;
      }
      const failure = FAILURES[body.model ?? ""];
      if (failure !== undefined) {
        echo(failure.status, {
          code: failure.code,
          ...(failure.type === undefined ? {} : { type: failure.type }),
        });
        return;
      }
      response.setHeader("content-type", "application/json");
      if (path.endsWith("/embeddings")) {
        response.end(
          JSON.stringify({
            object: "list",
            model: body.model ?? "",
            data: [{ object: "embedding", index: 0, embedding: [0.25, 0.5] }],
            usage: { prompt_tokens: 6, total_tokens: 6 },
          })
        );
        return;
      }
      response.end(
        JSON.stringify({
          id: "chatcmpl-key-test",
          object: "chat.completion",
          created: 1_766_016_000,
          model: body.model ?? "",
          choices: [
            {
              index: 0,
              message: {
                role: "assistant",
                content: answerOf(body.model),
              },
              finish_reason: "stop",
            },
          ],
          usage: { prompt_tokens: 5, completion_tokens: 3, total_tokens: 8 },
        })
      );
    });
  };
  const first = createServer(handle);
  await listening(first, "127.0.0.1", 0);
  const { port } = first.address() as AddressInfo;
  const second = createServer(handle);
  const servers = [first];
  // Not every machine has IPv6 loopback: the IPv4 server alone then serves.
  await listening(second, "::1", port).then(
    () => servers.push(second),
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
