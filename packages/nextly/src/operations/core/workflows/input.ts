/**
 * What the reads of review state are given, and what they answer.
 *
 * Each answer is the workflow service's own, with every time as ISO text on both doors. Its shape
 * here names what the command's text reads and lets everything else the service tells through, so
 * a field the service gains reaches a program without a change here.
 *
 * @module operations/core/workflows/input
 * @experimental
 */
import { z } from "zod";

import { WaitingCursor } from "../../../domains/workflows/waiting-cursor";
import { LIST_PAGE_META } from "../list-page";

/** How many parts one page lists unless told, and at most. */
export const WAITING_PAGE_DEFAULT = 20;
const WAITING_PAGE_MOST = 100;

const SLUG = z.string().min(1).max(200);

/** A collection or a Single, by its slug. */
const ENTITY = {
  collection: SLUG.optional().describe("The collection, by its slug"),
  single: SLUG.optional().describe("The Single, by its slug"),
};

/** Refuses an input that names no collection or Single, or both. */
function namesOne(
  input: { collection?: string; single?: string },
  issues: z.RefinementCtx
): void {
  if ((input.collection === undefined) !== (input.single === undefined)) return;
  issues.addIssue({
    code: "custom",
    path: [input.collection === undefined ? "collection" : "single"],
    message:
      input.collection === undefined
        ? "is needed, unless single names a Single"
        : "can't be given with collection: name one of the two",
  });
}

export const WORKFLOW_GET_INPUT = z
  .object(ENTITY)
  .strict()
  .superRefine(namesOne);

export type WorkflowGetInput = z.infer<typeof WORKFLOW_GET_INPUT>;

export const WORKFLOW_STATUS_INPUT = z
  .object({
    ...ENTITY,
    id: SLUG.optional().describe("The entry's ID, for a collection"),
  })
  .strict()
  .superRefine((input, issues) => {
    namesOne(input, issues);
    if (input.collection !== undefined && input.id === undefined) {
      issues.addIssue({
        code: "custom",
        path: ["id"],
        message: "is needed to name an entry of a collection",
      });
    }
    if (input.collection === undefined && input.id !== undefined) {
      issues.addIssue({
        code: "custom",
        path: ["id"],
        message:
          "names an entry of a collection; give the collection too, and no ID for a Single",
      });
    }
  });

export type WorkflowStatusInput = z.infer<typeof WORKFLOW_STATUS_INPUT>;

export const WAITING_LIST_INPUT = z
  .object({
    limit: z.number().int().min(1).max(WAITING_PAGE_MOST).optional(),
    after: z
      .string()
      .refine(cursor => WaitingCursor.safeParse(cursor).success, {
        message: "is not a cursor `nextly workflows waiting list` gave",
      })
      .optional(),
  })
  .strict();

export type WaitingListInput = z.infer<typeof WAITING_LIST_INPUT>;

export const WORKFLOW_GET_OUTPUT = z.looseObject({
  workflow: z
    .looseObject({
      slug: z.string(),
      label: z.string(),
      stages: z.array(
        z.looseObject({
          name: z.string(),
          label: z.string(),
          allowsPublish: z.boolean(),
        })
      ),
      steps: z.array(
        z.looseObject({
          name: z.string(),
          label: z.string(),
          kind: z.string(),
          from: z.array(z.string()),
          to: z.string(),
        })
      ),
    })
    .nullable()
    .describe("The workflow's slug, label, stages and steps, or null"),
});

export type WorkflowGetOutput = z.infer<typeof WORKFLOW_GET_OUTPUT>;

/** Whom a part waits for: a person, or everyone holding one of some roles. */
const WAITING_FOR = z
  .looseObject({
    kind: z.string(),
    name: z.string().nullish(),
    roles: z.array(z.looseObject({ name: z.string().nullable() })).optional(),
  })
  .nullable();

/** A part of a document: a language, or null for the part every language shares. */
const PART = z.string().nullable();

export const WORKFLOW_STATUS_OUTPUT = z.looseObject({
  workflow: z
    .looseObject({ slug: z.string(), label: z.string() })
    .nullable()
    .describe("The workflow's slug and label, or null where none is attached"),
  parts: z
    .array(
      z.looseObject({
        part: PART,
        stage: z.string().nullable(),
        stageLabel: z.string().nullable(),
        publishable: z.boolean(),
        revision: z.number(),
        version: z.string().nullable(),
        steps: z.array(
          z.looseObject({
            name: z.string(),
            label: z.string(),
            mayTake: z.boolean(),
          })
        ),
        waitingFor: WAITING_FOR,
        dueAt: z.string().nullable(),
      })
    )
    .describe("Each part you may read, where it stands"),
  mayPublishWithoutReview: z.boolean(),
});

export type WorkflowStatusOutput = z.infer<typeof WORKFLOW_STATUS_OUTPUT>;

export const WAITING_LIST_OUTPUT = z.object({
  items: z.array(
    z.looseObject({
      document: z.union([
        z.object({ collection: z.string(), id: z.string() }),
        z.object({ single: z.string() }),
      ]),
      title: z.string().nullable(),
      part: PART,
      stage: z.string(),
      stageLabel: z.string(),
      waitingFor: WAITING_FOR,
      enteredAt: z.string(),
      dueAt: z.string().nullable(),
    })
  ),
  meta: LIST_PAGE_META,
});

export type WaitingListOutput = z.infer<typeof WAITING_LIST_OUTPUT>;
