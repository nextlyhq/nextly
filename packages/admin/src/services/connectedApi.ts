/**
 * What is connected to the site on people's behalf, as Settings › AI ›
 * Access lists and ends it through `/api/ai-access/connected`.
 *
 * The list is made of sources, each paged on its own: the command line's
 * sign-ins, the API keys made for agents, and what a plugin adds. The server
 * decides whose connections a person sees and which of them they may end.
 *
 * @module services/connectedApi
 */

import { fetcher } from "../lib/api/fetcher";
import type {
  ActionResponse,
  ListResponse,
  MutationResponse,
} from "../lib/api/response-types";

/** The words one kind of connection is counted in. */
export interface ConnectionKindWords {
  one: string;
  many: string;
}

/** One part of the list. */
export interface ConnectionSource {
  source: string;
  title: string;
  /** One line under the title; null where the source gives none. */
  about: string | null;
  kinds: Readonly<Record<string, ConnectionKindWords>>;
}

/** What the list is made of, and whether this person sees everybody's. */
export interface ConnectionSources {
  everybody: boolean;
  sources: ConnectionSource[];
}

/** One connection. Times are ISO 8601. */
export interface Connection {
  id: string;
  kind: string;
  source: string;
  person: { id: string; name: string | null; you: boolean };
  /** What it calls itself; null where it gave no name. */
  name: string | null;
  /** Where it comes from, such as an app's host. */
  address: string | null;
  may: {
    level: "person" | "site" | "role" | "read" | "draft";
    role?: string;
    collections: string[] | null;
  };
  madeAt: string;
  lastUsedAt: string | null;
  endsAt: string | null;
  /** Whether this person may end it. */
  canEnd: boolean;
  /** What works through it and ends with it. */
  through?: Connection[];
}

/** How many connections of one kind. */
export interface ConnectionCount {
  source: string;
  kind: string;
  count: number;
}

/**
 * Whose connections are asked for. Always said, never left to the server to
 * choose: it would answer by what the person may see now, which can be another
 * thing than what the page shows. Everybody's is refused to whoever may not
 * see it.
 */
export type ConnectionScope = "mine" | "everybody";

/** What "revoke all" would end now, with the version of exactly that. */
export interface ConnectionsEnding {
  of: ConnectionScope;
  version: string;
  ends: ConnectionCount[];
  people: number;
  you: boolean;
  leaves: (ConnectionCount & { why: "not-allowed" })[];
  overLimit: { source: string; count: number }[];
  failed: string[];
}

const BASE = "/ai-access/connected";
const at = (source: string) => `${BASE}/${encodeURIComponent(source)}`;

/** The parts of the list. */
export async function getConnectionSources(): Promise<ConnectionSources> {
  return fetcher<ConnectionSources>(BASE, { cache: "no-store" }, true);
}

/** One page of one part. */
export async function getConnections(
  source: string,
  page: number,
  of: ConnectionScope
): Promise<ListResponse<Connection>> {
  return fetcher<ListResponse<Connection>>(
    `${at(source)}?of=${of}&page=${page}`,
    { cache: "no-store" },
    true
  );
}

/** End one connection, and what works through it. */
export async function endConnection(connection: {
  source: string;
  id: string;
}): Promise<string> {
  const { message } = await fetcher<
    MutationResponse<{ source: string; id: string }>
  >(
    `${at(connection.source)}/${encodeURIComponent(connection.id)}`,
    { method: "DELETE" },
    true
  );
  return message;
}

/** What "revoke all" would end now. */
export async function getConnectionsEnding(
  of: ConnectionScope
): Promise<ConnectionsEnding> {
  return fetcher<ConnectionsEnding>(
    `${BASE}/ending?of=${of}`,
    { cache: "no-store" },
    true
  );
}

/** End exactly what `ending` counted; refused when that is no longer it. */
export async function endAllConnections({
  of,
  version,
}: Pick<ConnectionsEnding, "of" | "version">): Promise<string> {
  const { message } = await fetcher<ActionResponse>(
    `${BASE}/end-all`,
    { method: "POST", body: JSON.stringify({ of, version }) },
    true
  );
  return message;
}
