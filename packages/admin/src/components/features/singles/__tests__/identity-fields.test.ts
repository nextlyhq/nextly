import type { FieldConfig } from "nextly/config";
import { describe, it, expect } from "vitest";

import { fixedIdentityNames, ownTitleInHeading } from "../identity-fields";

describe("ownTitleInHeading", () => {
  const title = (extra: Record<string, unknown>) =>
    ({ type: "text", name: "title", ...extra }) as unknown as FieldConfig;

  it("draws a plain, always-shown text title in the heading", () => {
    expect(ownTitleInHeading(title({}))).toBe(true);
  });

  it("leaves any title the one-line heading can't hold to its own control", () => {
    expect(ownTitleInHeading(title({ type: "number" }))).toBe(false);
    expect(ownTitleInHeading(title({ hasMany: true }))).toBe(false);
    expect(
      ownTitleInHeading(title({ admin: { component: "@acme/x#Editor" } }))
    ).toBe(false);
    expect(ownTitleInHeading(title({ admin: { hidden: true } }))).toBe(false);
    expect(
      ownTitleInHeading(
        title({
          admin: {
            condition: { field: "intro", operator: "exists" },
          },
        })
      )
    ).toBe(false);
  });
});
