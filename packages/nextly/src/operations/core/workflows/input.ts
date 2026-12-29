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

/** Refuses an input that names both a collection and a Single. */
function namesNotBoth(
  input: { collection?: string; single?: string },
  issues: z.RefinementCtx
): void {
  if (input.collection === undefined || input.single === undefined) return;
  issues.addIssue({
    code: "custom",
    path: ["single"],
    message: "can't be given with collection: name one of the two",
  });
}

export const WORKFLOW_GET_INPUT = z
  .object({
    collection: SLUG.optional().describe("A collection's slug"),
    single: SLUG.optional().describe("A Single's slug"),
  })
  .strict()
  .superRefine((input, issues) => {
    namesNotBoth(input, issues);
    if (input.collection === undefined && input.single === undefined) {
      issues.addIssue({
        code: "custom",
        path: ["collection"],
        message: "is needed, unless single names a Single",
      });
    }
  });

export type WorkflowGetInput = z.infer<typeof WORKFLOW_GET_INPUT>;

/** A document in one value, as the waiting list names each: an entry, or a Single. */
const DOCUMENT = z
  .union([
    z
      .object({
        collection: SLUG.describe("The collection's slug"),
        id: SLUG.describe("The entry's id"),
      })
      .strict(),
    z.object({ single: SLUG.describe("The Single's slug") }).strict(),
  ])
  .describe(
    "The document: `{ collection, id }` for an entry, `{ single }` for a Single"
  );

/**
 * The document asked about, named one of two ways: by `collection` and `id`, or `single`, as a
 * command types it; or whole, as `document`, as the waiting list hands it over.
 */
export const WORKFLOW_STATUS_INPUT = z
  .object({
    collection: SLUG.optional().describe("The collection, by its slug"),
    single: SLUG.optional().describe("The Single, by its slug"),
    id: SLUG.optional().describe("The entry's ID, for a collection"),
    document: DOCUMENT.optional(),
  })
  .strict()
  .superRefine((input, issues) => {
    const words = (["collection", "single", "id"] as const).filter(
      name => input[name] !== undefined
    );
    if (input.document !== undefined || words.length === 0) {
      if (input.document !== undefined && words.length === 0) return;
      issues.addIssue({
        code: "custom",
        path: ["document"],
        message:
          words.length === 0
            ? "is not named: give an entry's collection and ID, or a Single"
            : "can't be given with collection, single or id: name the document once",
      });
      return;
    }
    namesNotBoth(input, issues);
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
  .union([
    z.looseObject({ kind: z.literal("user"), name: z.string().nullable() }),
    z.looseObject({
      kind: z.literal("roles"),
      roles: z.array(z.looseObject({ name: z.string().nullable() })),
    }),
  ])
  .nullable();

/** A part's latest move: its kind, when, the stage it moved into, and more where it is told. */
const LAST_MOVE = z
  .looseObject({
    kind: z.string(),
    at: z.string(),
    to: z.string().nullable(),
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
            kind: z.string(),
            to: z.string(),
            commentRequired: z.boolean(),
            mayTake: z.boolean(),
          })
        ),
        waitingFor: WAITING_FOR,
        dueAt: z.string().nullable(),
        lastMove: LAST_MOVE,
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
      lastMove: LAST_MOVE,
    })
  ),
  meta: LIST_PAGE_META,
});

export type WaitingListOutput = z.infer<typeof WAITING_LIST_OUTPUT>;
