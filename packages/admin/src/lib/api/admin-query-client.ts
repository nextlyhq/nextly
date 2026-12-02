/**
 * The admin's query client, for what runs outside React yet fills the cache
 * the screens read: a route's first read, started as the route is preloaded,
 * before anything that could ask `useQueryClient()` is mounted. `QueryProvider`
 * registers the client it makes. Where a host draws the admin under a client
 * of its own instead, nothing is registered, and those reads are simply not
 * started ahead: each screen asks for its data itself, as it would anyway.
 *
 * @module lib/api/admin-query-client
 */
import type { QueryClient } from "@tanstack/react-query";

let registered: QueryClient | null = null;

/** Called by `QueryProvider` with the client it made. */
export function setAdminQueryClient(client: QueryClient): void {
  registered = client;
}

/** The client `QueryProvider` made, or `null` where none was. */
export function adminQueryClient(): QueryClient | null {
  return registered;
}
