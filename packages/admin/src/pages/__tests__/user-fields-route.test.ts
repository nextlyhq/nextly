/**
 * The rail offers User fields by `USER_FIELDS_ROUTE_REQUIREMENT` alone, without reading the route
 * table, so it cannot see whether the route is registered. This holds that it is, with exactly that
 * requirement: removing the entry, or giving it another requirement, would otherwise leave the rail
 * offering a link the router does not have, or one it guards differently.
 */
import { describe, expect, it } from "vitest";

import { ROUTES } from "@admin/constants/routes";
import { USER_FIELDS_ROUTE_REQUIREMENT } from "@admin/lib/permissions/user-fields-route";

import { routeConfig } from "../registry";

describe("the User fields route", () => {
  it("is registered with the requirement the rail reads", () => {
    const route = routeConfig[ROUTES.USERS_FIELDS];
    expect({
      requiresBuilder: route?.requiresBuilder,
      requiredPermission: route?.requiredPermission,
    }).toEqual(USER_FIELDS_ROUTE_REQUIREMENT);
  });
});
