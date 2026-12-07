/**
 * A collection or Single made in the Schema Builder names its workflow by slug. The registry
 * judges it by the rules a code attachment is judged by, with one difference: a Builder
 * attachment that cannot be used falls back to no workflow, recorded, instead of refusing the
 * start. The built-in "Review" is always a candidate, unless the code defines its own `review`.
 */
import { afterEach, describe, expect, it, vi } from "vitest";

// The component registry, for the components a configuration does not define.
vi.mock("../../../di", () => ({
  getService: vi.fn(() => ({ getComponentBySlug: vi.fn() })),
}));

import type { FieldConfig } from "../../../collections/fields/types";
import type { WorkflowTarget } from "../attachments";
import { defineWorkflow } from "../define-workflow";
import { reviewWorkflow } from "../preset";
import {
  judgeWorkflowAttachments,
  publishWorkflowFallbacks,
  publishWorkflows,
  workflowAttachedTo,
  workflowCandidates,
  workflowCandidatesOf,
  workflowFallbacks,
  workflowFallbackWarning,
  type BuilderWorkflowTarget,
} from "../registry";
import type { Workflow } from "../types";

const TITLE = { name: "title", type: "text" } as FieldConfig;
const NO_REGISTRY = { readRegistry: false };

/** A code collection or Single that keeps drafts, with `workflow` attached. */
function codeTarget(slug: string, workflow?: Workflow): WorkflowTarget {
  return {
    slug,
    status: true,
    versions: { drafts: true },
    fields: [TITLE],
    ...(workflow === undefined ? {} : { workflow }),
  };
}

/** A Builder collection or Single that keeps drafts, naming `workflow` by slug. */
function builderTarget(
  slug: string,
  workflow?: string,
  extra: Partial<BuilderWorkflowTarget> = {}
): BuilderWorkflowTarget {
  return {
    slug,
    status: true,
    versions: { drafts: true },
    fields: [TITLE],
    ...(workflow === undefined ? {} : { workflow }),
    ...extra,
  };
}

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
      permission: "clear",
    },
  ],
});

afterEach(() => {
  publishWorkflows(new Map());
  publishWorkflowFallbacks([]);
});

describe("the workflows a Builder entity may name", () => {
  it("offers the built-in Review on a site whose code defines no workflow", () => {
    const candidates = workflowCandidatesOf([]);
    expect(candidates.map(c => [c.workflow.slug, c.builtIn])).toEqual([
      ["review", true],
    ]);
    // The preset with its defaults, so it reads as the Review every site knows.
    expect(candidates[0]?.workflow).toEqual(reviewWorkflow());
  });

  it("lists each code workflow, and the built-in Review after them", () => {
    expect(
      workflowCandidatesOf([legal]).map(c => [c.workflow.slug, c.builtIn])
    ).toEqual([
      ["legal", false],
      ["review", true],
    ]);
  });

  it("lists a code workflow named `review` once, in place of the built-in one", () => {
    const ownReview = reviewWorkflow({ label: "Editorial review" });
    const candidates = workflowCandidatesOf([legal, ownReview]);
    expect(candidates.map(c => [c.workflow.slug, c.builtIn])).toEqual([
      ["legal", false],
      ["review", false],
    ]);
    expect(
      candidates.find(c => c.workflow.slug === "review")?.workflow.label
    ).toBe("Editorial review");
  });

  it("reads the candidates from the registry in force", async () => {
    const { registered } = await judgeWorkflowAttachments(
      { collections: [codeTarget("posts", legal)] },
      null,
      NO_REGISTRY,
      { collections: [builderTarget("news", "review")] }
    );
    publishWorkflows(registered);
    // The built-in Review in use by a Builder collection is offered once, as built in.
    expect(workflowCandidates().map(c => [c.workflow.slug, c.builtIn])).toEqual(
      [
        ["legal", false],
        ["review", true],
      ]
    );
  });
});

describe("a Builder entity's workflow, judged by the registry", () => {
  it("attaches the built-in Review to a Builder collection on a site with no code workflow", async () => {
    const { registered, fallbacks } = await judgeWorkflowAttachments(
      {},
      "/app/nextly.config.ts",
      NO_REGISTRY,
      { collections: [builderTarget("news", "review"), builderTarget("tags")] }
    );
    expect(fallbacks).toEqual([]);
    const review = registered.get("review");
    expect(review).toMatchObject({
      collections: ["news"],
      singles: [],
      setInBuilder: { collections: ["news"], singles: [] },
      builtIn: true,
      // Core's, registered by no configuration file.
      configPath: null,
    });
    expect(review?.workflow).toEqual(reviewWorkflow());
    publishWorkflows(registered);
    // Every reader of the registry sees it as any attachment: the gate, the seeded
    // permissions, the review state and the cleanup all ask `workflowAttachedTo`.
    expect(workflowAttachedTo("collection", "news")?.workflow.slug).toBe(
      "review"
    );
    expect(workflowAttachedTo("collection", "tags")).toBeUndefined();
  });

  it("attaches a code workflow to a Builder collection and a Builder Single beside its code attachments", async () => {
    const { registered, fallbacks } = await judgeWorkflowAttachments(
      { collections: [codeTarget("posts", legal)] },
      "/app/nextly.config.ts",
      NO_REGISTRY,
      {
        collections: [builderTarget("news", "legal")],
        singles: [builderTarget("home", "legal")],
      }
    );
    expect(fallbacks).toEqual([]);
    expect(registered.get("legal")).toMatchObject({
      collections: ["posts", "news"],
      singles: ["home"],
      setInBuilder: { collections: ["news"], singles: ["home"] },
      configPath: "/app/nextly.config.ts",
    });
    expect(registered.get("legal")?.builtIn).toBeUndefined();
    // The workflow the code defines, not a copy.
    expect(registered.get("legal")?.workflow).toBe(legal);
  });

  it("uses the code's own `review` for a Builder entity that names it", async () => {
    const ownReview = reviewWorkflow({ label: "Editorial review" });
    const { registered } = await judgeWorkflowAttachments(
      { collections: [codeTarget("posts", ownReview)] },
      null,
      NO_REGISTRY,
      { collections: [builderTarget("news", "review")] }
    );
    expect(registered.size).toBe(1);
    expect(registered.get("review")?.workflow).toBe(ownReview);
    expect(registered.get("review")?.builtIn).toBeUndefined();
    expect(registered.get("review")?.collections).toEqual(["posts", "news"]);
  });

  it("registers nothing for a Builder entity that names no workflow", async () => {
    const { registered, fallbacks } = await judgeWorkflowAttachments(
      {},
      null,
      NO_REGISTRY,
      {
        collections: [builderTarget("news")],
        singles: [builderTarget("home")],
      }
    );
    expect(registered.size).toBe(0);
    expect(fallbacks).toEqual([]);
  });

  it("falls back to no workflow, recorded, where the named workflow is not defined", async () => {
    const { registered, fallbacks } = await judgeWorkflowAttachments(
      { collections: [codeTarget("posts", legal)] },
      null,
      NO_REGISTRY,
      {
        collections: [builderTarget("news", "gone")],
        singles: [builderTarget("home", "gone")],
      }
    );
    expect(registered.get("legal")?.collections).toEqual(["posts"]);
    expect(registered.has("gone")).toBe(false);
    expect(fallbacks).toEqual([
      {
        kind: "collection",
        slug: "news",
        workflow: "gone",
        reason: "missing",
        why: "the site defines no workflow named `gone`: define it in code, or name another.",
      },
      {
        kind: "single",
        slug: "home",
        workflow: "gone",
        reason: "missing",
        why: "the site defines no workflow named `gone`: define it in code, or name another.",
      },
    ]);
  });

  it("falls back where the Builder entity no longer keeps drafts, saying why as a code attachment is told", async () => {
    const { registered, fallbacks } = await judgeWorkflowAttachments(
      {},
      null,
      NO_REGISTRY,
      {
        collections: [builderTarget("news", "review", { status: false })],
        singles: [builderTarget("home", "review", { versions: false })],
      }
    );
    expect(registered.size).toBe(0);
    expect(fallbacks).toEqual([
      {
        kind: "collection",
        slug: "news",
        workflow: "review",
        reason: "cannot-attach",
        why: "it has no Draft/Published lifecycle: set `status: true`.",
      },
      {
        kind: "single",
        slug: "home",
        workflow: "review",
        reason: "cannot-attach",
        why: "it does not keep drafts: set `status: true` and `versions: { drafts: true }`.",
      },
    ]);
  });

  it("falls back where a permission the workflow seeds would be another entity's, by the code's rule", async () => {
    // `publish-without-review-posts` is the built-in workflow's own permission on `posts`, and
    // also `publish` on an entity named `without-review-posts`.
    const { registered, fallbacks } = await judgeWorkflowAttachments(
      { collections: [codeTarget("without-review-posts")] },
      null,
      NO_REGISTRY,
      { collections: [builderTarget("posts", "review")] }
    );
    expect(registered.size).toBe(0);
    expect(fallbacks).toEqual([
      {
        kind: "collection",
        slug: "posts",
        workflow: "review",
        reason: "cannot-attach",
        why: "`publish-without-review-posts` would also be the `publish` permission of `without-review-posts`; rename the step's action or one of the two entities before attaching a workflow to `posts`.",
      },
    ]);
  });

  it("keeps refusing a code attachment that cannot be used, Builder entities or not", async () => {
    await expect(
      judgeWorkflowAttachments(
        {
          collections: [{ ...codeTarget("posts", legal), versions: false }],
        },
        null,
        NO_REGISTRY,
        { collections: [builderTarget("news", "review")] }
      )
    ).rejects.toMatchObject({
      publicData: {
        errors: [
          {
            path: "collections.posts.workflow",
            code: "workflow_needs_drafts",
          },
        ],
      },
    });
  });

  it("publishes the fallbacks as the record the admin reads, and gives back the one it replaces", async () => {
    const { fallbacks } = await judgeWorkflowAttachments(
      {},
      null,
      NO_REGISTRY,
      { collections: [builderTarget("news", "gone")] }
    );
    expect(publishWorkflowFallbacks(fallbacks)).toEqual([]);
    expect(workflowFallbacks()).toEqual(fallbacks);
    expect(publishWorkflowFallbacks([])).toEqual(fallbacks);
  });
});

describe("the fallback warning", () => {
  it("names the entity, the definition file, the workflow and what it means for content", () => {
    expect(
      workflowFallbackWarning(
        {
          kind: "collection",
          slug: "news",
          workflow: "gone",
          reason: "missing",
          why: "the site defines no workflow named `gone`: define it in code, or name another.",
        },
        "ui-schema.json"
      )
    ).toBe(
      "Collection `news` names the workflow `gone` in ui-schema.json, which cannot be used: " +
        "the site defines no workflow named `gone`: define it in code, or name another. " +
        "Until this is fixed it has no workflow: its review state is removed and its drafts can " +
        "be published without review. Choose another workflow in the Schema Builder, or restore " +
        "the one it names."
    );
  });
});
