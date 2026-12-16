/**
 * `workflows` in `defineConfig`: the review workflows a site defines for the Schema Builder to
 * offer, carried through to the sanitized configuration and judged as attachments are.
 */
import { describe, expect, it } from "vitest";

import { defineWorkflow } from "../../../domains/workflows/define-workflow";
import { reviewWorkflow } from "../../../domains/workflows/preset";
import { text } from "../../fields/helpers";
import { defineCollection } from "../define-collection";
import { defineConfig } from "../define-config";

const legal = defineWorkflow({
  slug: "legal",
  label: "Legal check",
  stages: [
    { name: "draft", label: "Draft" },
    { name: "cleared", label: "Cleared", allowsPublish: true },
  ],
  steps: [
    {
      name: "clear",
      label: "Clear",
      kind: "approve",
      from: "draft",
      to: "cleared",
    },
  ],
});

/** The problems `run` is refused with, as `path: message` lines. */
function refusalOf(run: () => unknown): string[] {
  try {
    run();
  } catch (error) {
    const data = (
      error as { publicData?: { errors?: { path: string; message: string }[] } }
    ).publicData;
    return (data?.errors ?? []).map(e => `${e.path}: ${e.message}`);
  }
  return [];
}

describe("the workflows a configuration lists", () => {
  it("are kept on the sanitized configuration, and default to none", () => {
    expect(defineConfig({ workflows: [legal] }).workflows).toEqual([legal]);
    expect(defineConfig({}).workflows).toEqual([]);
  });

  it("may list a workflow a collection also attaches", () => {
    const config = defineConfig({
      workflows: [legal],
      collections: [
        defineCollection({
          slug: "posts",
          status: true,
          versions: { drafts: true },
          workflow: legal,
          fields: [text({ name: "title" })],
        }),
      ],
    });
    expect(config.workflows).toEqual([legal]);
  });

  it("refuse two different workflows under one slug", () => {
    expect(
      refusalOf(() =>
        defineConfig({
          workflows: [reviewWorkflow(), reviewWorkflow({ label: "Other" })],
        })
      )
    ).toEqual([
      "workflows[1]: Two different workflows are named `review` (workflows[1] and workflows[0]); give each definition its own slug.",
    ]);
  });
});
