/**
 * Guards the auth tier of the dynamic dispatcher routes. The standalone
 * `nextly/api/field-groups` route gates listing behind a permission check, so
 * the dispatcher path (which templates actually mount via
 * `createDynamicHandlers`) must not leave the same listing unauthenticated —
 * otherwise anonymous callers could still enumerate component schemas.
 *
 * The router has no public tier any longer: the routes answered with no credential (the auth
 * routes) are answered by the auth router before it, and its `isPublicEndpoint` answered for
 * those alone, under a service name no parser produced. With it removed, so are this file's
 * checks that the component routes and the retired `forms` service were not in that tier, and
 * that registering was: no route can be in a tier that does not exist.
 */
import { describe, expect, it } from "vitest";

import { requiresAuthOnly } from "../route-parser";

describe("component route auth tier", () => {
  it("requires authentication (no specific permission) to list components", () => {
    // Same class as listCollections/listSingles/getComponent: any signed-in
    // user may read builder-surface metadata; the palette needs it.
    expect(requiresAuthOnly("field-groups", "listComponents")).toBe(true);
    expect(requiresAuthOnly("field-groups", "getComponent")).toBe(true);
  });

  it("keeps field-group mutations behind a permission check", () => {
    // Mutations must be neither public nor merely authenticated: they resolve
    // to the settings grants in `resolveAuthorization`, which keys on this same
    // service name. A rename that moves the parser but not that branch drops
    // these into the default `<action>-field-groups` grants, which are never
    // seeded — so every mutation 403s for users who should be allowed.
    for (const method of [
      "createComponent",
      "updateComponent",
      "deleteComponent",
      "previewComponentSchemaChanges",
      "applyComponentSchemaChanges",
      "reconcileComponent",
      // Writes nothing, and still belongs in this list: it reports live column shapes and the
      // drift against the stored definition, so it must be no more reachable than the repair it
      // describes. Its verb is GET, which is exactly why leaving it out would be easy.
      "previewComponentReconcile",
    ]) {
      expect(requiresAuthOnly("field-groups", method)).toBe(false);
    }
  });
});
