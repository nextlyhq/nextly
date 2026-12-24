/**
 * The health check (`/health`), declared as rows of the REST operations table. It is its own
 * route file on the public mount, answering one path by its exported methods alone, so its rows
 * are its methods: a guard holds the module's exports to these rows (`health-routes.test.ts`).
 *
 * @module api/rest-operations/table-health
 * @experimental
 */
import type { DeclaredOperation } from "./operation";

export const HEALTH_OPERATIONS = [
  {
    id: "getHealth",
    verb: "GET",
    path: ["health"],
    summary:
      "Say whether the site is up and its database answers, with the version it runs and how long it has run.",
    auth: { kind: "public" },
    envelope: "data",
    stability: "stable",
    mounts: ["public"],
  },
  {
    id: "headHealth",
    verb: "HEAD",
    path: ["health"],
    summary:
      "Say whether the site is up and its database answers, by the status alone.",
    auth: { kind: "public" },
    envelope: "empty",
    stability: "stable",
    mounts: ["public"],
  },
] as const satisfies readonly DeclaredOperation[];
