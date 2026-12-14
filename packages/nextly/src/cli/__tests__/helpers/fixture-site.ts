/**
 * A site on this machine for the command line to call: an HTTP server on a
 * loopback port that answers its discovery document as a test sets it, and
 * records every request it was sent (method, path and headers), so a test
 * can see what the command line sent, and that it sent nothing.
 *
 * Its document starts as `discoveryDocument` builds a site's own, from
 * fixture facts, so a test changes only what it is about.
 */
import { createServer, type IncomingHttpHeaders, type Server } from "node:http";
import type { AddressInfo } from "node:net";

import {
  discoveryDocument,
  type DiscoveryDocument,
} from "../../../api/command-door/discovery/document";

/** One request the site was sent. */
export interface SiteRequest {
  method: string;
  path: string;
  headers: IncomingHttpHeaders;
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
  const site = { answer: { kind: "status", status: 404 } } as {
    answer: DiscoveryAnswer;
    hold?: Promise<void>;
  };
  const server: Server = createServer((req, res) => {
    requests.push({
      method: req.method ?? "",
      path: req.url ?? "",
      headers: req.headers,
    });
    const reply = (status: number, body: unknown) => {
      res.writeHead(status, { "content-type": "application/json" });
      res.end(JSON.stringify(body));
    };
    if (req.url !== "/admin/api/command/discovery") {
      reply(404, { error: { code: "NOT_FOUND", message: "Not found." } });
      return;
    }
    const { answer } = site;
    void (site.hold ?? Promise.resolve()).then(() => {
      if (answer.kind === "document") reply(200, answer.document);
      else reply(answer.status, answer.body ?? {});
    });
  });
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
