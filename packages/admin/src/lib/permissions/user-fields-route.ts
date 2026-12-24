/**
 * What the user-field screens ask of a reader, as their route declares it: the schema builder on,
 * and the settings read. One declaration that the route table spreads into the route and the
 * rail's check (`userFieldsOpenTo`) reads, so the check needs no route table: the rail is drawn on
 * every screen, and the table it would pull in belongs to the router, not to the first frame.
 *
 * @module lib/permissions/user-fields-route
 */

import { READ_SETTINGS } from "./system-policy";

export const USER_FIELDS_ROUTE_REQUIREMENT = {
  requiresBuilder: true,
  requiredPermission: READ_SETTINGS,
} as const;
