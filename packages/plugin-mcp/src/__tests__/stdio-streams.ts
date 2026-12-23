/**
 * A coding tool's end of a stdio connection, for the stdio server's tests: two
 * pipes standing in for the server's standard input and output, and an SDK
 * client whose transport writes to the one and reads the other, keeping every
 * byte the server wrote so a test can hold each line to being a protocol
 * message.
 */
import { PassThrough } from "node:stream";

import {
  Client,
  ReadBuffer,
  serializeMessage,
  type JSONRPCMessage,
  type Transport,
} from "@modelcontextprotocol/client";

/** The server's two streams, and what it wrote to its output. */
export interface StdioPipes {
  /** What the server reads as its standard input. */
  readonly input: PassThrough;
  /** What the server writes to as its standard output. */
  readonly output: PassThrough;
  /** Everything the server wrote, as text, in order. */
  written(): string;
}

/** Two fresh pipes, with what the server writes kept. */
export function stdioPipes(): StdioPipes {
  const input = new PassThrough();
  const output = new PassThrough();
  const chunks: Buffer[] = [];
  output.on("data", (chunk: Buffer) => chunks.push(chunk));
  return {
    input,
    output,
    written: () => Buffer.concat(chunks).toString("utf8"),
  };
}

/** The client side of `pipes`: writes to the server's input, reads its output. */
class PipeTransport implements Transport {
  onclose?: () => void;
  onerror?: (error: Error) => void;
  onmessage?: (message: JSONRPCMessage) => void;
  private readonly buffer = new ReadBuffer();

  constructor(private readonly pipes: StdioPipes) {}

  async start(): Promise<void> {
    this.pipes.output.on("data", (chunk: Buffer) => {
      this.buffer.append(chunk);
      for (
        let message = this.buffer.readMessage();
        message !== null;
        message = this.buffer.readMessage()
      ) {
        this.onmessage?.(message);
      }
    });
  }

  async send(message: JSONRPCMessage): Promise<void> {
    this.pipes.input.write(serializeMessage(message));
  }

  async close(): Promise<void> {
    // The coding tool closing its end: the server's standard input ends.
    this.pipes.input.end();
    this.onclose?.();
  }
}

/** An SDK client connected to the server on `pipes`, as a coding tool named `name`. */
export async function pipeClient(
  pipes: StdioPipes,
  name = "fixture-coding-tool"
): Promise<Client> {
  const client = new Client({ name, version: "1.0.0" }, { capabilities: {} });
  await client.connect(new PipeTransport(pipes));
  return client;
}

/**
 * Each line `text` holds that is not a JSON-RPC 2.0 message, as the stdio
 * binding frames them: one JSON object per line, naming `jsonrpc: "2.0"`.
 */
export function linesNotProtocol(text: string): string[] {
  return text
    .split("\n")
    .filter(line => line !== "")
    .filter(line => {
      try {
        const parsed = JSON.parse(line) as { jsonrpc?: unknown };
        return parsed === null || parsed.jsonrpc !== "2.0";
      } catch {
        return true;
      }
    });
}
