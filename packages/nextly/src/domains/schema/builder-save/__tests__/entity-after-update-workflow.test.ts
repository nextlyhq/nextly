/**
 * The definition an update writes names the review workflow the update chose, drops the key when
 * the update removes it, and leaves it as it was when the update does not say.
 */
import { describe, expect, it } from "vitest";

import type { UiSchemaEntity } from "../../../../schemas/_zod/ui-schema";
import { entityAfterUpdate } from "../update-save";

const named0 = {
  slug: "news",
  status: true,
  versions: true,
  workflow: "review",
  fields: [],
} as unknown as UiSchemaEntity;
const named = named0;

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

  it("turns drafts on with a workflow, leaves them on when it is removed, and off with history", () => {
    const named = entityAfterUpdate(
      { ...named0, workflow: undefined },
      { workflow: "review" },
      []
    );
    expect(named).toMatchObject({ workflow: "review", drafts: true });

    const removed = entityAfterUpdate(named, { workflow: null }, []);
    expect(removed).not.toHaveProperty("workflow");
    expect(removed.drafts).toBe(true);

    const historyOff = entityAfterUpdate(removed, { versions: false }, []);
    expect(historyOff).not.toHaveProperty("drafts");
  });

  it("keeps drafts on when it removes a workflow the definition names without saying drafts", () => {
    // A definition that names a workflow keeps drafts through it, said or not.
    expect(named).not.toHaveProperty("drafts");

    const removed = entityAfterUpdate(named, { workflow: null }, []);
    expect(removed).not.toHaveProperty("workflow");
    expect(removed.drafts).toBe(true);

    const historyOff = entityAfterUpdate(
      named,
      { workflow: null, versions: false },
      []
    );
    expect(historyOff).not.toHaveProperty("drafts");
  });
});
