/**
 * Every declared REST operation, whichever entry point answers it: the general router's rows, the
 * auth router's, the media routes' and the health check's. The document is built from this list,
 * so it lists every route those entry points answer, each from the row it is answered by.
 *
 * Kept apart from `table.ts`, which the general router imports: the router reads its own rows
 * alone, and the other entry points read theirs.
 *
 * @module api/rest-operations/declared
 * @experimental
 */
import type { DeclaredOperation } from "./operation";
import { REST_OPERATIONS } from "./table";
import { AUTH_OPERATIONS } from "./table-auth-routes";
import { HEALTH_OPERATIONS } from "./table-health";
import { MEDIA_OPERATIONS } from "./table-media";

export const DECLARED_OPERATIONS: readonly DeclaredOperation[] = [
  ...REST_OPERATIONS,
  ...AUTH_OPERATIONS,
  ...MEDIA_OPERATIONS,
  ...HEALTH_OPERATIONS,
];
