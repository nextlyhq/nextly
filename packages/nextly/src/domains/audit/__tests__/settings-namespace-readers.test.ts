/**
 * Every settings namespace states who reads its rows: a seeded system
 * permission, the one its own screen asks, or owners alone. None is read by
 * the entity of its name, which no content type is kept from taking.
 */
import { describe, expect, it } from "vitest";

import { SYSTEM_PERMISSIONS } from "../../auth/services/permission-seed-service";
import {
  SETTINGS_ACTIVITY_NAMESPACES,
  settingsNamespaceReadWith,
} from "../settings-activity-namespaces";

const SEEDED = new Set(SYSTEM_PERMISSIONS.map(permission => permission.slug));

describe("the reader each settings namespace states", () => {
  it("reads every namespace", () => {
    // The population: the namespaces the reader and the dashboard ask.
    expect(SETTINGS_ACTIVITY_NAMESPACES).toContain("schema");
    expect(SETTINGS_ACTIVITY_NAMESPACES).toContain("webhooks");
  });

  it.each(SETTINGS_ACTIVITY_NAMESPACES)(
    "%s is read with a seeded system permission, or by owners alone",
    namespace => {
      const readWith = settingsNamespaceReadWith(namespace);
      if (readWith !== null) expect(SEEDED.has(readWith)).toBe(true);
    }
  );

  it("keeps the Schema Builder's rows to owners", () => {
    expect(settingsNamespaceReadWith("schema")).toBeNull();
  });
});
