/**
 * The definition an update writes keeps a collection's Content menu group as
 * written, so a replayed update artifact lists it under the same heading the
 * registry shows: "Online Shop", not "online shop".
 */
import { describe, expect, it } from "vitest";

import type { UiSchemaEntity } from "../../../../schemas/_zod/ui-schema";
import { entityAfterUpdate } from "../update-save";

const previous = {
  slug: "products",
  fields: [],
  admin: { group: "Shop", icon: "Package" },
} as unknown as UiSchemaEntity;

describe("entityAfterUpdate", () => {
  it("keeps the group as written, without its surrounding spaces", () => {
    const after = entityAfterUpdate(previous, { group: " Online Shop " }, []);
    expect(after.admin).toMatchObject({
      group: "Online Shop",
      icon: "Package",
    });
  });

  it("leaves the group as it was when the update does not name one", () => {
    const after = entityAfterUpdate(previous, { icon: "Store" }, []);
    expect(after.admin).toMatchObject({ group: "Shop", icon: "Store" });
  });
});
