/**
 * `nextly.workflows`: a document's review state, taking a step, assigning, what waits for the
 * caller, steps or assignments over several documents, the workflows and their settings, the
 * workflows a Schema Builder collection or Single may name and those it could not use, from
 * server code.
 *
 * Each runs the operation the REST route runs (`api/workflows`), so one caller gets one answer
 * through either door. A trusted call (`overrideAccess: true`) takes a step as the system, which
 * may not approve or request changes, and no read check holds it back. A checked call (the
 * default) names who it is for, as a REST request is signed in, one naming nobody is refused,
 * and is held to the same read check and step rules as that request. One made for an API key is
 * made as the key its scope names, or, beside a scope built by hand, the one `apiKeyId` names.
 *
 * @module direct-api/namespaces/workflows
 */
import type { PaginationMeta } from "../../api/response-shapes";
import type { NamedRefusal } from "../../api/workflows";
import { keyOfScope } from "../../auth/authenticated-scope";
import type { WorkflowFallback } from "../../domains/workflows/registry";
import type {
  DocumentReview,
  WaitingPart,
} from "../../domains/workflows/review-api";
import type { ReviewDocument } from "../../domains/workflows/review-state-repository";
import type {
  AssignResult,
  TakeStepResult,
} from "../../domains/workflows/steps";
import type {
  WorkflowCandidateSummary,
  WorkflowDefinition,
  WorkflowSettingsChange,
  WorkflowSettingsView,
  WorkflowSummary,
} from "../../domains/workflows/workflow-settings-api";
import { NextlyError } from "../../errors";
import type { DirectAPIConfig, RunAsPrincipal } from "../types/shared";

import type { NextlyContext } from "./context";
import {
  accessOptions,
  checkedCaller,
  mergeConfig,
  requestsKeyIdFor,
  runAsCaller,
} from "./helpers";

/** Who a call is made for, beyond the Direct API's own options. */
export interface WorkflowCallArgs extends DirectAPIConfig, RunAsPrincipal {
  /**
   * The API key a checked call is made for, by its id, beside a scope built by hand. A scope
   * authentication made for a key says which key it is, and the id given with it is not read.
   */
  apiKeyId?: string;
}

/** A document, as a call names it: an entry of a collection, or a Single. */
export type WorkflowDocumentRef =
  | { collection: string; id: string }
  | { single: string };

/** A collection or a Single, as a call names it. */
export type WorkflowEntityRef = { collection: string } | { single: string };

/** A part as the caller saw it: its review-state revision and the document's version. */
export interface WorkflowSeenPart {
  part: string | null;
  revision: number;
  version: string;
}

export interface WorkflowsNamespace {
  /** The document's review state, part by part. */
  reviewState(
    args: WorkflowCallArgs & { document: WorkflowDocumentRef }
  ): Promise<DocumentReview>;
  /**
   * The stages and steps of the workflow attached to a collection or Single, as its code defines
   * them; `workflow` is null where none is attached. A checked call for a caller who may not read
   * the collection or Single is answered not found, as one naming none that exists is.
   */
  definitionOf(
    args: WorkflowCallArgs & WorkflowEntityRef
  ): Promise<{ workflow: WorkflowDefinition | null }>;
  /** Take one step on one document, as the caller saw its parts. */
  takeStep(
    args: WorkflowCallArgs & {
      document: WorkflowDocumentRef;
      step: string;
      parts: (string | null)[] | "all";
      seen: WorkflowSeenPart[];
      comment?: string | null;
    }
  ): Promise<TakeStepResult>;
  /** Assign parts, all or nothing. */
  assign(
    args: WorkflowCallArgs & { assignments: WorkflowAssignmentInput[] }
  ): Promise<AssignResult>;
  /** One step over several documents; an approval is refused before anything moves. */
  stepMany(
    args: WorkflowCallArgs & {
      step: string;
      comment?: string | null;
      documents: {
        document: WorkflowDocumentRef;
        parts: (string | null)[] | "all";
        seen: WorkflowSeenPart[];
      }[];
    }
  ): Promise<{
    moved: { document: ReviewDocument; result: TakeStepResult }[];
    /** Each document refused, named as the call named it: a Single by its slug alone. */
    refused: NamedRefusal[];
  }>;
  /** Assignments over several documents, each document's made or refused on its own. */
  assignMany(
    args: WorkflowCallArgs & { assignments: WorkflowAssignmentInput[] }
  ): Promise<{ assigned: ReviewDocument[]; refused: NamedRefusal[] }>;
  /** What waits for the caller, a page at a time. A checked call only: it names who waits. */
  waiting(
    args: WorkflowCallArgs & {
      page?: number;
      limit?: number;
      /**
       * An opaque position: pass `nextBefore` back as `before` to get the next page; this list runs
       * oldest first. Additive to `page`, which works as it always has.
       */
      before?: string;
    }
  ): Promise<{ items: WaitingPart[]; meta: PaginationMeta }>;
  /** The registered workflows, each with its stages, steps and attachments. */
  list(
    args?: WorkflowCallArgs
  ): Promise<{ items: WorkflowSummary[]; meta: PaginationMeta }>;
  /**
   * The workflows a Schema Builder collection or Single may name, each with its stages as every
   * surface shows them. A checked call asks what the Builder's schema saves ask.
   */
  candidates(
    args?: WorkflowCallArgs
  ): Promise<{ items: WorkflowCandidateSummary[]; meta: PaginationMeta }>;
  /** The Schema Builder collections and Singles whose workflow this start could not use. */
  fallbacks(
    args?: WorkflowCallArgs
  ): Promise<{ items: WorkflowFallback[]; meta: PaginationMeta }>;
  /** A workflow's settings: read them, or change them over the revision read. */
  settings: WorkflowSettingsNamespace;
}

/** `nextly.workflows.settings`. */
export interface WorkflowSettingsNamespace {
  /** The workflow's settings, as they read now. */
  read(
    args: WorkflowCallArgs & { slug: string }
  ): Promise<WorkflowSettingsView>;
  /**
   * Change the workflow's settings over `revision`, the one read; each part named is merged into
   * what is stored. A part of the definition named is refused, as is a stale revision.
   */
  update(
    args: WorkflowCallArgs & { slug: string } & WorkflowSettingsChange
  ): Promise<WorkflowSettingsView>;
}

/**
 * Every option a call is made with rather than the change it asks for, by name: one entry for each
 * key of `WorkflowCallArgs`, which the type requires, so an option the call gains and this leaves
 * out fails to compile. Everything else in a settings update's arguments is the change, passed on
 * whole so a part the change may not name is refused rather than dropped.
 */
const CALL_OPTION_KEYS = {
  overrideAccess: true,
  trusted: true,
  enforceFieldAccess: true,
  fieldAccessUser: true,
  user: true,
  actor: true,
  req: true,
  context: true,
  request: true,
  showHiddenFields: true,
  disableErrors: true,
  disableTransaction: true,
  depth: true,
  richTextFormat: true,
  richTextStyles: true,
  overrideLock: true,
  forms: true,
  locale: true,
  fallbackLocale: true,
  principal: true,
  apiKeyId: true,
} as const satisfies Record<keyof WorkflowCallArgs, true>;

const CALL_OPTIONS: ReadonlySet<string> = new Set(
  Object.keys(CALL_OPTION_KEYS)
);

/**
 * A settings update's arguments without the options the call is made with: the change it asks
 * for, passed on whole.
 */
export function settingsChangeOf(args: object): Record<string, unknown> {
  return Object.fromEntries(
    Object.entries(args).filter(([key]) => !CALL_OPTIONS.has(key))
  );
}

/** One assignment, as a call names it. */
export interface WorkflowAssignmentInput {
  document: WorkflowDocumentRef;
  part: string | null;
  revision: number;
  assignee: { kind: "user" | "role"; id: string } | null;
  dueAt?: Date | null;
}

export function createWorkflowsNamespace(
  ctx: NextlyContext
): WorkflowsNamespace {
  const defaultConfig = ctx.defaultConfig;

  /** The operations, loaded when first used, and who the call is for: null for trusted code. */
  async function prepared(args: WorkflowCallArgs) {
    const operations = await import("../../api/workflows");
    const auth = checkedCaller(defaultConfig, args);
    // The trimmed caller answers the permission checks; the read checks are asked as the user the
    // call names, whole, as `nextly.find` and `nextly.versions` read for it, so a read hook deciding
    // on a claim, a name or an email gives one answer through every door.
    const access = accessOptions(mergeConfig(defaultConfig, args));
    const asker =
      auth === null
        ? null
        : await operations.workflowAskerOf(
            auth,
            // Where the request's own key decides, the asker is that key. A
            // scope authentication made for a key names it itself, so the
            // call is recorded as the key it is judged by, whatever id is
            // given beside it: the id is for a scope built by hand.
            requestsKeyIdFor(defaultConfig, args) ??
              keyOfScope(access.authenticatedScope)?.keyId ??
              args.apiKeyId,
            access.user
          );
    return { operations: operations.workflowOperations, asker };
  }

  return {
    reviewState: args =>
      runAsCaller(defaultConfig, args, async a => {
        const { operations, asker } = await prepared(a);
        return operations.reviewState(asker, a.document);
      }),
    definitionOf: args =>
      runAsCaller(defaultConfig, args, async a => {
        const { operations, asker } = await prepared(a);
        // Each name the call gives, so one giving both is refused as a request giving both is.
        return operations.definitionOf(asker, {
          ...("collection" in a ? { collection: a.collection } : {}),
          ...("single" in a ? { single: a.single } : {}),
        });
      }),
    takeStep: args =>
      runAsCaller(defaultConfig, args, async a => {
        const { operations, asker } = await prepared(a);
        return operations.takeStep(asker, {
          document: a.document,
          step: a.step,
          parts: a.parts,
          seen: a.seen,
          ...(a.comment === undefined ? {} : { comment: a.comment }),
        });
      }),
    assign: args =>
      runAsCaller(defaultConfig, args, async a => {
        const { operations, asker } = await prepared(a);
        return operations.assign(asker, { assignments: a.assignments });
      }),
    stepMany: args =>
      runAsCaller(defaultConfig, args, async a => {
        const { operations, asker } = await prepared(a);
        return operations.stepMany(asker, {
          step: a.step,
          documents: a.documents,
          ...(a.comment === undefined ? {} : { comment: a.comment }),
        });
      }),
    assignMany: args =>
      runAsCaller(defaultConfig, args, async a => {
        const { operations, asker } = await prepared(a);
        return operations.assignMany(asker, {
          assignments: a.assignments,
        });
      }),
    waiting: args =>
      runAsCaller(defaultConfig, args, async a => {
        const { operations, asker } = await prepared(a);
        if (asker === null) {
          throw NextlyError.validation({
            errors: [
              {
                path: "user",
                code: "WORKFLOW_WAITING_NEEDS_A_CALLER",
                message:
                  "What waits is read for someone: make the call with a `user`.",
              },
            ],
          });
        }
        return operations.waiting(asker, {
          ...(a.page === undefined ? {} : { page: a.page }),
          ...(a.limit === undefined ? {} : { limit: a.limit }),
          ...(a.before === undefined ? {} : { before: a.before }),
        });
      }),
    list: (args = {}) =>
      runAsCaller(defaultConfig, args, async a => {
        const { operations, asker } = await prepared(a);
        return operations.list(asker);
      }),
    candidates: (args = {}) =>
      runAsCaller(defaultConfig, args, async a => {
        const { operations, asker } = await prepared(a);
        return operations.candidates(asker);
      }),
    fallbacks: (args = {}) =>
      runAsCaller(defaultConfig, args, async a => {
        const { operations, asker } = await prepared(a);
        return operations.fallbacks(asker);
      }),
    settings: {
      read: args =>
        runAsCaller(defaultConfig, args, async a => {
          const { operations, asker } = await prepared(a);
          return operations.readSettings(asker, { slug: a.slug });
        }),
      update: args =>
        runAsCaller(defaultConfig, args, async a => {
          const { operations, asker } = await prepared(a);
          return operations.updateSettings(asker, settingsChangeOf(a));
        }),
    },
  };
}
