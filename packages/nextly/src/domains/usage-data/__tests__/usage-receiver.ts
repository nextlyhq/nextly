/**
 * A local stand-in for Nextly's usage-data ingest address, for the tests that
 * prove what a site sends: it takes PostHog's batch format, keeps each event
 * it was sent, and answers, or never answers, as a test asks. A site is
 * pointed at it by the session's `endpoint` in process, or, for a server of
 * its own, by the ingest preload's `NEXTLY_TEST_USAGE_RECEIVER`.
 */
import { createServer, type IncomingMessage, type Server } from "node:http";
import type { AddressInfo } from "node:net";

/** One event as the receiver took it. */
export interface Received {
  event: string;
  distinct_id: string;
  properties: Record<string, unknown>;
}

/** A local stand-in for the ingest address: answers, or never does. */
export interface Receiver {
  endpoint: string;
  events: Received[];
  /** When each request arrived, by `performance.now()`. */
  arrivals: number[];
  close(): Promise<void>;
}

async function bodyOf(request: IncomingMessage): Promise<string> {
  let raw = "";
  for await (const chunk of request) raw += String(chunk);
  return raw;
}

/** Start a receiver on a free local port. */
export async function startReceiver(
  answer: "ok" | "never" = "ok"
): Promise<Receiver> {
  const events: Received[] = [];
  const arrivals: number[] = [];
  const open = new Set<import("node:http").ServerResponse>();
  const server: Server = createServer((request, response) => {
    arrivals.push(performance.now());
    void bodyOf(request).then(raw => {
      events.push(...(JSON.parse(raw) as { batch: Received[] }).batch);
      if (answer === "ok") response.end("{}");
      else open.add(response);
    });
  });
  await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address() as AddressInfo;
  return {
    endpoint: `http://127.0.0.1:${port}/`,
    events,
    arrivals,
    close: async () => {
      for (const response of open) response.destroy();
      server.closeAllConnections();
      await new Promise<void>(resolve => server.close(() => resolve()));
    },
  };
}
