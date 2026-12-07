/**
 * What the usage-data tests run the installer against: a fetch that records
 * each request instead of sending it, a receiver on this machine for the
 * tests that need a real socket, and a folder of settings of the test's own,
 * so nothing a test does reaches the network or the person's own setting.
 * The environment handed to the run is empty unless a test sets it, so the
 * test runner's own `CI` never decides whether usage data is on.
 */
import { mkdir } from "node:fs/promises";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import path from "node:path";

import type { UsageDeps } from "../usage-data/run";

/** One event as a request carried it. */
export interface SentEvent {
  event: string;
  properties: Record<string, unknown>;
}

/** The events in a request body the sender wrote. */
function eventsOf(body: string): SentEvent[] {
  const { batch } = JSON.parse(body) as {
    batch: { event: string; properties: Record<string, unknown> }[];
  };
  return batch.map(({ event, properties }) => ({ event, properties }));
}

export interface RecordingFetch {
  fetch: typeof fetch;
  /** Every request body, in the order they were made. */
  bodies: string[];
  /** Every event sent, in order. */
  events(): SentEvent[];
  /** Called as each request is made, before it is answered. */
  onRequest?: (body: string) => void;
}

/** A fetch that answers every request at once, keeping what it was sent. */
export function recordingFetch(): RecordingFetch {
  const recorder: RecordingFetch = {
    bodies: [],
    events: () => recorder.bodies.flatMap(eventsOf),
    fetch: (async (_url: URL | RequestInfo, init?: RequestInit) => {
      const body = String(init?.body ?? "");
      recorder.bodies.push(body);
      recorder.onRequest?.(body);
      return new Response("{}");
    }) as typeof fetch,
  };
  return recorder;
}

export interface Receiver {
  /** The ingest address to give the run (ends in `/`). */
  endpoint: string;
  /** How many connections reached it. */
  connections(): number;
  /** Every event received, in order. */
  events(): SentEvent[];
  /** Each event's name and when its request arrived whole (`Date.now()`). */
  arrivals(): { event: string; at: number }[];
  close(): Promise<void>;
}

/**
 * A receiver on this machine; `silent` accepts and never answers, and
 * `delayMs` answers each request that long after it arrived (an event counts
 * as received once its request has arrived whole).
 */
export async function startReceiver(
  options: { silent?: boolean; delayMs?: number } = {}
): Promise<Receiver> {
  const bodies: string[] = [];
  const times: number[] = [];
  let connections = 0;
  const server: Server = createServer((req, res) => {
    let raw = "";
    req.on("data", (chunk: Buffer) => (raw += chunk.toString("utf8")));
    req.on("end", () => {
      bodies.push(raw);
      times.push(Date.now());
      if (options.silent) return;
      if (options.delayMs) setTimeout(() => res.end("{}"), options.delayMs);
      else res.end("{}");
    });
  });
  server.on("connection", () => {
    connections += 1;
  });
  await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address() as AddressInfo;
  return {
    endpoint: `http://127.0.0.1:${port}/`,
    connections: () => connections,
    events: () => bodies.flatMap(eventsOf),
    arrivals: () =>
      bodies.flatMap((body, index) =>
        eventsOf(body).map(({ event }) => ({ event, at: times[index] ?? 0 }))
      ),
    close: () =>
      new Promise<void>(resolve => {
        server.closeAllConnections();
        server.close(() => resolve());
      }),
  };
}

/** A settings folder for the machine's usage-data setting, inside `dir`. */
export async function settingsIn(dir: string): Promise<string> {
  const folder = path.join(dir, "settings");
  await mkdir(folder, { recursive: true });
  return folder;
}

/**
 * The run's usage data, kept on this machine: `env` (empty by default), the
 * settings folder, and where requests go. The lines said about usage data
 * go to `said` when given, in order with anything else the test records.
 */
export function usageDeps(options: {
  settingsFolder: string;
  fetch?: typeof fetch;
  endpoint?: string;
  env?: Record<string, string>;
  said?: string[];
}): UsageDeps {
  return {
    env: options.env ?? {},
    settingsFolder: options.settingsFolder,
    ...(options.fetch ? { fetch: options.fetch } : {}),
    // Nothing listens on port 9 (discard) here; a test that sends gives one.
    endpoint: options.endpoint ?? "http://127.0.0.1:9/",
    ...(options.said
      ? { say: (line: string) => options.said?.push(line) }
      : {}),
  };
}

/** The names of the events, in order. */
export const names = (events: readonly SentEvent[]): string[] =>
  events.map(sent => sent.event);
