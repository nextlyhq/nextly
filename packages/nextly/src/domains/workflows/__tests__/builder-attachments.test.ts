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
  assertBuilderWorkflowNamed,
  assertNoWorkflowTaken,
  builderWorkflowTargetsOfDefinition,
  currentWorkflowJudgement,
  judgeWorkflowAttachments,
  listedWorkflows,
  publishWorkflowFallbacks,
  publishWorkflowJudgement,
  publishWorkflows,
  workflowAttachedTo,
  workflowCandidates,
  workflowCandidatesOf,
  workflowFallbacks,
  workflowFallbackWarning,
  type BuilderWorkflowTarget,
  workflowFieldsReadingsOf,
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

const legalDefinition = {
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
} as const;
const legal = defineWorkflow(legalDefinition);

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

  it("falls back where the Builder entity no longer keeps drafts, saying why in the Schema Builder's words", async () => {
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
        rule: "drafts",
        why: "it does not keep drafts: turn on Status and Version history for this collection in the Schema Builder.",
      },
      {
        kind: "single",
        slug: "home",
        workflow: "review",
        reason: "cannot-attach",
        rule: "drafts",
        why: "it does not keep drafts: turn on Status and Version history for this Single in the Schema Builder.",
      },
    ]);
  });

  it("falls back by the `fields` rule where the Builder entity keeps drafts but a field it holds cannot keep one, recording what that rule read", async () => {
    const judgement = await judgeWorkflowAttachments({}, null, NO_REGISTRY, {
      collections: [
        builderTarget("news", "review", {
          fields: [
            TITLE,
            { name: "secret", type: "password" } as FieldConfig,
            {
              name: "sections",
              type: "component",
              components: ["hero", "aside"],
            } as unknown as FieldConfig,
          ],
          localized: true,
        }),
      ],
    });
    expect(judgement.registered.size).toBe(0);
    expect(judgement.fallbacks).toEqual([
      {
        kind: "collection",
        slug: "news",
        workflow: "review",
        reason: "cannot-attach",
        rule: "fields",
        why: "it has a password field, so it cannot keep a draft beside the live version.",
      },
    ]);
    expect(workflowFieldsReadingsOf("collection", "news", judgement)).toEqual([
      {
        passwordReachable: true,
        storedFieldGroups: ["aside", "hero"],
        virtualFieldGroups: [],
        localized: true,
      },
    ]);
  });

  it("records what the `fields` rule read of both the fields judged and the fields the row stores, where a start judges others than it stores", async () => {
    const judgement = await judgeWorkflowAttachments({}, null, NO_REGISTRY, {
      collections: [
        builderTarget("news", "review", {
          // As a start judges it: a plugin's password field merged in before the
          // start writes it to the row.
          fields: [TITLE, { name: "secret", type: "password" } as FieldConfig],
          storedFields: [TITLE],
        }),
      ],
    });
    expect(
      workflowFieldsReadingsOf("collection", "news", judgement).map(
        reading => reading.passwordReachable
      )
    ).toEqual([true, false]);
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
        rule: "attachment",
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
        "Until this is fixed it has no workflow: its publishing is no longer held by `gone`, so " +
        "its drafts can be published without review. Choose another workflow in the Schema " +
        "Builder, or restore the one it names."
    );
  });
});

/** The problems a configuration is refused with, as `path: message` lines. */
async function refusalOf(run: () => Promise<unknown>): Promise<string[]> {
  try {
    await run();
  } catch (error) {
    const data = (
      error as { publicData?: { errors?: { path: string; message: string }[] } }
    ).publicData;
    return (data?.errors ?? []).map(e => `${e.path}: ${e.message}`);
  }
  return [];
}

describe("workflows the configuration lists for the Schema Builder", () => {
  it("offers a listed workflow no code entity attaches, and registers it once a Builder entity names it", async () => {
    const { registered, fallbacks, candidates } =
      await judgeWorkflowAttachments(
        { workflows: [legal] },
        "/app/nextly.config.ts",
        NO_REGISTRY,
        { collections: [builderTarget("news", "legal")] }
      );
    expect(candidates.map(c => [c.workflow.slug, c.builtIn])).toEqual([
      ["legal", false],
      ["review", true],
    ]);
    expect(fallbacks).toEqual([]);
    expect(registered.get("legal")).toMatchObject({
      collections: ["news"],
      setInBuilder: { collections: ["news"], singles: [] },
      configPath: "/app/nextly.config.ts",
    });
    expect(registered.get("legal")?.workflow).toBe(legal);
  });

  it("counts the same workflow listed and attached once", async () => {
    const { candidates } = await judgeWorkflowAttachments(
      { collections: [codeTarget("posts", legal)], workflows: [legal, legal] },
      null,
      NO_REGISTRY
    );
    expect(candidates.map(c => c.workflow.slug)).toEqual(["legal", "review"]);
  });

  it("refuses two different workflows under one slug, listed or attached, naming both places", async () => {
    const otherLegal = defineWorkflow({ ...legalDefinition, label: "Other" });
    expect(
      await refusalOf(() =>
        judgeWorkflowAttachments(
          {
            collections: [codeTarget("posts", legal)],
            workflows: [otherLegal],
          },
          null,
          NO_REGISTRY
        )
      )
    ).toEqual([
      "workflows[0]: Two different workflows are named `legal` (workflows[0] and collections.posts.workflow); give each definition its own slug.",
    ]);
  });

  it("refuses a listed value that did not come from defineWorkflow", async () => {
    const handBuilt = {
      ...legal,
      kind: "something-else",
    } as unknown as Workflow;
    expect(
      await refusalOf(() =>
        judgeWorkflowAttachments({ workflows: [handBuilt] }, null, NO_REGISTRY)
      )
    ).toEqual([
      "workflows[0]: Pass a workflow from `defineWorkflow` or `reviewWorkflow`.",
    ]);
  });

  it("refuses a listed `null`, at its place, rather than reading it", async () => {
    const refused = await judgeWorkflowAttachments(
      { workflows: [null as unknown as Workflow] },
      null,
      NO_REGISTRY
    ).then(
      () => null,
      (error: unknown) =>
        (
          error as {
            publicData?: { errors?: { path: string; code: string }[] };
          }
        ).publicData?.errors
    );
    expect(refused).toEqual([
      expect.objectContaining({
        path: "workflows[0]",
        code: "workflow_not_defined",
      }),
    ]);
  });

  it("lets a listed workflow named `review` take the built-in one's place", async () => {
    const ownReview = reviewWorkflow({ label: "Editorial review" });
    const { candidates } = await judgeWorkflowAttachments(
      { workflows: [ownReview] },
      null,
      NO_REGISTRY
    );
    expect(candidates.map(c => [c.workflow.label, c.builtIn])).toEqual([
      ["Editorial review", false],
    ]);
  });

  it("publishes what may be named with the judgement, a listed workflow included", async () => {
    const judgement = await judgeWorkflowAttachments(
      { workflows: [legal] },
      null,
      NO_REGISTRY
    );
    const previous = publishWorkflowJudgement(judgement);
    try {
      expect(workflowCandidates().map(c => c.workflow.slug)).toEqual([
        "legal",
        "review",
      ]);
      expect(currentWorkflowJudgement().candidates).toEqual(
        judgement.candidates
      );
    } finally {
      publishWorkflowJudgement(previous);
    }
  });
});

describe("the Builder's entities as its definition file records them", () => {
  it("judges an entry's workflow with the drafts its named workflow keeps, leaving code's slugs out", async () => {
    const targets = builderWorkflowTargetsOfDefinition(
      {
        collections: [
          {
            slug: "news",
            status: true,
            versions: true,
            workflow: "review",
            fields: [],
          },
          // History off: a named workflow cannot keep drafts there.
          {
            slug: "notes",
            status: true,
            versions: false,
            workflow: "review",
            fields: [],
          },
          // Declared in code too: the code owns the slug.
          {
            slug: "posts",
            status: true,
            versions: true,
            workflow: "review",
            fields: [],
          },
        ],
        singles: [
          {
            slug: "home",
            status: true,
            versions: true,
            workflow: "review",
            fields: [],
          },
        ],
      },
      { collections: [{ slug: "posts" }] }
    );
    expect(targets.collections.map(t => t.slug)).toEqual(["news", "notes"]);
    const { registered, fallbacks } = await judgeWorkflowAttachments(
      {},
      null,
      NO_REGISTRY,
      targets
    );
    expect(registered.get("review")).toMatchObject({
      collections: ["news"],
      singles: ["home"],
    });
    expect(fallbacks).toEqual([
      {
        kind: "collection",
        slug: "notes",
        workflow: "review",
        reason: "cannot-attach",
        rule: "drafts",
        why: "it does not keep drafts: turn on Status and Version history for this collection in the Schema Builder.",
      },
    ]);
  });
});

describe("a Builder save that names a workflow", () => {
  /** A site whose code defines no workflow and has no other Builder entity. */
  const EMPTY_SITE = { config: {}, builder: {}, source: NO_REGISTRY };

  const saved = (workflow: unknown, extra: Record<string, unknown> = {}) => ({
    slug: "news",
    status: true,
    versions: { drafts: { enabled: true } },
    localized: false,
    fields: [TITLE],
    workflow,
    ...extra,
  });

  it("passes a workflow it may name, and naming none", async () => {
    await expect(
      assertBuilderWorkflowNamed(saved("review"), "collection", EMPTY_SITE)
    ).resolves.toBeUndefined();
    await expect(
      assertBuilderWorkflowNamed(saved(null), "collection", EMPTY_SITE)
    ).resolves.toBeUndefined();
    await expect(
      assertBuilderWorkflowNamed(saved(undefined), "collection", EMPTY_SITE)
    ).resolves.toBeUndefined();
  });

  it("refuses a workflow the site does not define, as the start would fall back from it", async () => {
    expect(
      await refusalOf(() =>
        assertBuilderWorkflowNamed(saved("gone"), "collection", EMPTY_SITE)
      )
    ).toEqual([
      "workflow: `gone` cannot be chosen for `news`: the site defines no workflow named `gone`: define it in code, or name another.",
    ]);
  });

  it("refuses a workflow on a Single that does not keep drafts, in the Schema Builder's words", async () => {
    expect(
      await refusalOf(() =>
        assertBuilderWorkflowNamed(
          saved("review", { slug: "home", status: false }),
          "single",
          EMPTY_SITE
        )
      )
    ).toEqual([
      "workflow: `review` cannot be chosen for `home`: it does not keep drafts: turn on Status and Version history for this Single in the Schema Builder.",
    ]);
  });

  it("refuses a workflow that is not a slug", async () => {
    expect(
      await refusalOf(() =>
        assertBuilderWorkflowNamed(saved(7), "collection", EMPTY_SITE)
      )
    ).toEqual([
      "workflow: Name a workflow by its slug, or send null for none.",
    ]);
  });

  it("refuses a workflow the whole judgement refuses: a permission another entity's would share", async () => {
    // `publish-without-review-posts` is Review's own permission on `posts`, and also `publish` on
    // a collection named `without-review-posts`: a start would fall back, so the save refuses.
    expect(
      await refusalOf(() =>
        assertBuilderWorkflowNamed(
          saved("review", { slug: "posts" }),
          "collection",
          {
            config: { collections: [codeTarget("without-review-posts")] },
            builder: {},
            source: NO_REGISTRY,
          }
        )
      )
    ).toEqual([
      "workflow: `review` cannot be chosen for `posts`: `publish-without-review-posts` would also be the `publish` permission of `without-review-posts`; rename the step's action or one of the two entities before attaching a workflow to `posts`.",
    ]);
  });

  it("refuses a save that would take a Builder entity's workflow from it, and names that entity", async () => {
    // `posts` names Review as stored; a new `without-review-posts` seeds `publish-without-review-posts`
    // as its own `publish` permission, which a start would answer by taking Review from `posts`.
    expect(
      await refusalOf(() =>
        assertBuilderWorkflowNamed(
          saved(undefined, { slug: "without-review-posts" }),
          "collection",
          {
            config: {},
            builder: { collections: [builderTarget("posts", "review")] },
            source: NO_REGISTRY,
          }
        )
      )
    ).toEqual([
      "slug: Saving `without-review-posts` would leave `posts` without its workflow `review`: `publish-without-review-posts` would also be the `publish` permission of `without-review-posts`; rename the step's action or one of the two entities before attaching a workflow to `posts`.",
    ]);
  });

  it("refuses a save that would take a code attachment's workflow from it", async () => {
    expect(
      await refusalOf(() =>
        assertBuilderWorkflowNamed(
          saved(null, { slug: "without-review-posts" }),
          "collection",
          {
            config: { collections: [codeTarget("posts", reviewWorkflow())] },
            builder: {},
            source: NO_REGISTRY,
          }
        )
      )
    ).toEqual([
      "slug: Saving `without-review-posts` would leave `posts` without its workflow `review`: `publish-without-review-posts` would also be the `publish` permission of `without-review-posts`; rename the step's action or one of the two entities before attaching a workflow to `posts`.",
    ]);
  });

  it("judges a change by what it brings, on a site whose code attaches a workflow that cannot be used", async () => {
    // `pages` holds a password field, so its own attachment is refused where the configuration is
    // judged: `notes` moving to `jottings` neither brings that nor is stopped by it.
    const context = {
      config: {
        collections: [
          {
            ...codeTarget("pages", legal),
            fields: [TITLE, { name: "pin", type: "password" } as FieldConfig],
          },
        ],
      },
      builder: {
        collections: [builderTarget("notes"), builderTarget("posts", "review")],
      },
      source: NO_REGISTRY,
    };
    await expect(
      judgeWorkflowAttachments(context.config, null, NO_REGISTRY)
    ).rejects.toMatchObject({ code: "VALIDATION_ERROR" });

    await expect(
      assertNoWorkflowTaken(builderTarget("jottings"), "collection", context, {
        renamedFrom: "notes",
      })
    ).resolves.toBeUndefined();

    // What the change does bring is refused on that site as on any other.
    expect(
      await refusalOf(() =>
        assertNoWorkflowTaken(
          builderTarget("without-review-posts"),
          "collection",
          context,
          { renamedFrom: "notes" }
        )
      )
    ).toEqual([
      expect.stringContaining(
        "slug: Saving `without-review-posts` would leave `posts` without its workflow `review`: "
      ),
    ]);
  });

  it("lets a save through where another entity's workflow was already refused before it", async () => {
    // `notes` names Review without keeping drafts: refused as stored, so a save of `news` that
    // changes nothing about it is not stopped by it.
    await expect(
      assertBuilderWorkflowNamed(saved(null), "collection", {
        config: {},
        builder: {
          collections: [
            builderTarget("notes", "review", { status: false }),
            builderTarget("news"),
          ],
        },
        source: NO_REGISTRY,
      })
    ).resolves.toBeUndefined();
  });

  it("judges the entity as the save leaves it, in place of its stored self", async () => {
    // Stored naming a workflow the site does not define, with drafts off; the save names Review
    // and turns drafts on. Judged as saved it passes; a judge that kept the stored self beside it
    // would find that self's fallback and refuse.
    await expect(
      assertBuilderWorkflowNamed(saved("review"), "collection", {
        config: {},
        builder: {
          collections: [builderTarget("news", "gone", { status: false })],
        },
        source: NO_REGISTRY,
      })
    ).resolves.toBeUndefined();
  });
});

describe("the judgement in force", () => {
  it("registers a workflow the configuration only lists from the configuration's file", async () => {
    const judgement = await judgeWorkflowAttachments(
      { workflows: [legal] },
      "/app/nextly.config.ts",
      NO_REGISTRY
    );
    publishWorkflowJudgement(judgement);

    expect(
      listedWorkflows().find(entry => entry.workflow.slug === "legal")
    ).toMatchObject({ configPath: "/app/nextly.config.ts", collections: [] });
    // The built-in Review is registered by no file.
    expect(
      listedWorkflows().find(entry => entry.workflow.slug === "review")
        ?.configPath
    ).toBeNull();
  });

  it("keeps the Builder registries a judgement could not read, until a registry alone replaces it", async () => {
    const judgement = await judgeWorkflowAttachments({}, null, NO_REGISTRY);
    publishWorkflowJudgement({
      ...judgement,
      builderRowsUnread: ["dynamic_singles"],
    });

    expect(currentWorkflowJudgement().builderRowsUnread).toEqual([
      "dynamic_singles",
    ]);
    // A rolled-back reload puts back what it replaced, the unread registries included.
    const previous = publishWorkflowJudgement(judgement);
    expect(previous.builderRowsUnread).toEqual(["dynamic_singles"]);
    expect(currentWorkflowJudgement().builderRowsUnread).toBeUndefined();

    publishWorkflowJudgement(previous);
    publishWorkflows(new Map());
    expect(currentWorkflowJudgement().builderRowsUnread).toBeUndefined();
  });
});
