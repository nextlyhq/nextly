/**
 * The definition an update writes names the review workflow the update chose, drops the key when
 * the update removes it, and leaves it as it was when the update does not say.
 */
import { describe, expect, it } from "vitest";

import type { UiSchemaEntity } from "../../../../schemas/_zod/ui-schema";
import { entityAfterUpdate } from "../update-save";

const named = {
  slug: "news",
  status: true,
  versions: true,
  workflow: "review",
  fields: [],
} as unknown as UiSchemaEntity;

describe("entityAfterUpdate and the review workflow", () => {
  it("names the workflow the update chose", () => {
    const after = entityAfterUpdate(
      { ...named, workflow: undefined },
      { workflow: "legal" },
      []
    );
    expect(after.workflow).toBe("legal");
  });

  it("drops the key when the update removes the workflow, so the file names none", () => {
    const after = entityAfterUpdate(named, { workflow: null }, []);
    expect(after).not.toHaveProperty("workflow");
  });

  it("keeps the workflow when the update does not name one", () => {
    const after = entityAfterUpdate(named, { label: "Newsroom" }, []);
    expect(after.workflow).toBe("review");
  });
});
