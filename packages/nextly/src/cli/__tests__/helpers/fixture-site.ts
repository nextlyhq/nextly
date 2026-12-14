/**
 * A site on this machine for the command line to call: an HTTP server on a
 * loopback port that answers its discovery document as a test sets it, and
 * records every request it was sent (method, path and headers), so a test
 * can see what the command line sent, and that it sent nothing.
 *
 * Its document starts as `discoveryDocument` builds a site's own, from
 * fixture facts, so a test changes only what it is about.
 */
import {
  createServer,
  type IncomingHttpHeaders,
  type IncomingMessage,
  type Server,
  type ServerResponse,
} from "node:http";
import type { AddressInfo } from "node:net";

import {
  discoveryDocument,
  type DiscoveryDocument,
} from "../../../api/command-door/discovery/document";

/** One request the site was sent, its body as JSON where it had one. */
export interface SiteRequest {
  method: string;
  path: string;
  headers: IncomingHttpHeaders;
  body?: unknown;
}

/** How the site answers a call to another of its routes: a status and a JSON body. */
export interface RouteAnswer {
  status: number;
  body: unknown;
}

/** How the site answers its discovery document's path. */
export type DiscoveryAnswer =
  | { kind: "document"; document: unknown }
  | { kind: "status"; status: number; body?: unknown };

export interface FixtureSite {
  /** Its origin: `http://127.0.0.1:<port>`. */
  readonly url: string;
  readonly requests: SiteRequest[];
  /** How the next calls for its discovery document are answered. */
  answer: DiscoveryAnswer;
  /** While set, each call for its discovery document waits for it before it is answered. */
  hold?: Promise<void>;
  /**
   * How it answers its other routes, by `<METHOD> <path>` under the API path
   * (`GET /command/caller`); any route not here answers 404.
   */
  routes: Map<string, (request: SiteRequest) => RouteAnswer>;
  close(): Promise<void>;
}

/** The document a site at `url` with the version `version` serves, from fixture facts. */
export function fixtureDocument(
  url: string,
  version = "0.0.2-alpha.90"
): DiscoveryDocument {
  return discoveryDocument({
    version,
    issuer: url,
    phoneSignIn: true,
    operations: [],
  });
}

/** Starts a fixture site on a free loopback port. */
export async function startFixtureSite(): Promise<FixtureSite> {
  const requests: SiteRequest[] = [];
  const site = {
    answer: { kind: "status", status: 404 },
    routes: new Map(),
  } as {
    answer: DiscoveryAnswer;
    hold?: Promise<void>;
    routes: Map<string, (request: SiteRequest) => RouteAnswer>;
  };
  const server: Server = createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on("data", (chunk: Buffer) => chunks.push(chunk));
    req.on("end", () => answer(req, res, Buffer.concat(chunks).toString()));
  });
  function answer(
    req: IncomingMessage,
    res: ServerResponse,
    text: string
  ): void {
    let body: unknown;
    try {
      body = text === "" ? undefined : (JSON.parse(text) as unknown);
    } catch {
      body = text;
    }
    const request: SiteRequest = {
      method: req.method ?? "",
      path: req.url ?? "",
      headers: req.headers,
      ...(body === undefined ? {} : { body }),
    };
    requests.push(request);
    const reply = (status: number, replyBody: unknown) => {
      res.writeHead(status, { "content-type": "application/json" });
      res.end(JSON.stringify(replyBody));
    };
    if (req.url !== "/admin/api/command/discovery") {
      const path = (req.url ?? "").replace(/^\/admin\/api/, "");
      const route = site.routes.get(`${request.method} ${path}`);
      if (route === undefined) {
        reply(404, { error: { code: "NOT_FOUND", message: "Not found." } });
        return;
      }
      const routed = route(request);
      reply(routed.status, routed.body);
      return;
    }
    const discovery = site.answer;
    void (site.hold ?? Promise.resolve()).then(() => {
      if (discovery.kind === "document") reply(200, discovery.document);
      else reply(discovery.status, discovery.body ?? {});
    });
  }
  await new Promise<void>(resolve =>
    server.listen(0, "127.0.0.1", () => resolve())
  );
  const { port } = server.address() as AddressInfo;
  const url = `http://127.0.0.1:${port}`;
  site.answer = { kind: "document", document: fixtureDocument(url) };
  return Object.assign(site, {
    url,
    requests,
    close: () =>
      new Promise<void>(resolve => {
        server.closeAllConnections();
        server.close(() => resolve());
      }),
  });
}
