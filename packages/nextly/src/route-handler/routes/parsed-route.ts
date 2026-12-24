/**
 * What parsing a REST path gives: the service, the operation and the
 * parameters the dispatcher calls it with.
 */

import type { ServiceType, OperationType } from "@nextly/services/dispatcher";

// ============================================================================
// Types
// ============================================================================

export interface ParsedRoute {
  service?: ServiceType;
  operation?: OperationType;
  method?: string;
  routeParams?: Record<string, string>;
}
