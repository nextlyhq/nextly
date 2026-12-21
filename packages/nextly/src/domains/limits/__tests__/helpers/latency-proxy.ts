/**
 * A TCP proxy that puts a network's distance between a test and its database.
 *
 * Every chunk is passed on after half the round trip it is set to, each way,
 * in the order it came, so each statement, and each step of opening a
 * connection, costs one round trip more as it would to a database in another
 * region. `hold` stops passing anything on, as a database that has stopped
 * answering does, while its connections stay open; `resume` passes on what
 * was held, so a test can let the statements it stalled finish before it
 * closes their connections.
 */
import { createServer, connect, type Server, type Socket } from "node:net";

/** A running proxy. */
export interface LatencyProxy {
  /** The port it listens on, on 127.0.0.1. */
  port: number;
  /** Stop passing anything on, either way, keeping it until `resume`. */
  hold(): void;
  /** Pass on what was held, and everything after it, as before. */
  resume(): void;
  /** Close every connection and stop listening. */
  close(): Promise<void>;
}

/** Start a proxy to `host:port` with the given round trip. */
export async function startLatencyProxy(target: {
  host: string;
  port: number;
  roundTripMs: number;
}): Promise<LatencyProxy> {
  const oneWayMs = target.roundTripMs / 2;
  let held = false;
  let closed = false;
  const sockets = new Set<Socket>();
  const timers = new Set<ReturnType<typeof setTimeout>>();
  /** What arrived while held, in the order it came, with where it goes. */
  const waiting: Array<{ to: Socket; chunk: Buffer }> = [];

  /** Write `chunk` to `to` half a round trip from now, unless held by then. */
  const send = (to: Socket, chunk: Buffer) => {
    const timer = setTimeout(() => {
      timers.delete(timer);
      if (held) waiting.push({ to, chunk });
      else if (!to.destroyed) to.write(chunk);
    }, oneWayMs);
    timers.add(timer);
  };

  /** Pass what `from` sends on to `to`, half a round trip later. */
  const relay = (from: Socket, to: Socket) => {
    from.on("data", (chunk: Buffer) => {
      if (closed) return;
      if (held) waiting.push({ to, chunk });
      else send(to, chunk);
    });
    from.on("close", () => {
      // Closed after what is still on its way, as a network would.
      const timer = setTimeout(() => {
        timers.delete(timer);
        to.destroy();
      }, oneWayMs);
      timers.add(timer);
    });
    from.on("error", () => to.destroy());
  };

  const server: Server = createServer(client => {
    const upstream = connect(target.port, target.host);
    sockets.add(client);
    sockets.add(upstream);
    client.on("close", () => sockets.delete(client));
    upstream.on("close", () => sockets.delete(upstream));
    relay(client, upstream);
    relay(upstream, client);
  });

  await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  if (address === null || typeof address === "string") {
    throw new Error("the latency proxy has no port");
  }

  return {
    port: address.port,
    hold() {
      held = true;
    },
    resume() {
      held = false;
      for (const { to, chunk } of waiting.splice(0)) send(to, chunk);
    },
    async close() {
      closed = true;
      for (const timer of timers) clearTimeout(timer);
      for (const socket of sockets) socket.destroy();
      await new Promise<void>(resolve => server.close(() => resolve()));
    },
  };
}
