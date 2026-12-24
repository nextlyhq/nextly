/**
 * A document's review state, as `GET /api/workflows/review-state` answers it,
 * and a workflow and its settings, as `GET /api/workflows` and
 * `/api/workflows/:slug/settings` answer them.
 *
 * Spelled here because the server keeps these shapes in its workflows domain
 * (`review-api.ts`, `workflow-settings-api.ts`) rather than in
 * `nextly/schemas`, so there is no type to import. Dates arrive as ISO strings
 * over JSON.
 *
 * @module types/workflows
 */

/** What a step does, which decides where the editor draws it. */
export type WorkflowStepKind =
  | "submit"
  | "approve"
  | "request-changes"
  | "move";

/** A step a part may take from the stage it stands in. */
export interface ReviewStep {
  name: string;
  label: string;
  kind: WorkflowStepKind;
  to: string;
  /** Whether the caller may take it on this part, as the server judges the step's own checks. */
  mayTake: boolean;
  /** Whether it is its stage's primary step: the editor's main action there. */
  primary: boolean;
  /** Whether it is taken only with a comment, as its definition says. */
  commentRequired: boolean;
}

/** Whom a part is assigned to: one person, or anyone holding one role. */
export interface ReviewAssignee {
  kind: "user" | "role";
  id: string;
}

/** Who a part waits for: one person, or anyone holding one of some roles. */
export type ReviewWaitingFor =
  | { kind: "user"; id: string; name: string | null }
  | { kind: "roles"; roles: { id: string; name: string | null }[] };

/** The part's latest workflow event other than an assignment. */
export interface ReviewLastMove {
  kind: string;
  /** Who moved it; a system move names no one, and may name no id. */
  actor: { kind: string; id?: string; name?: string | null };
  at: string;
  from: string | null;
  to: string | null;
  comment: string | null;
}

/** One part's review state: a language, or `null` for the shared part. */
export interface PartReview {
  part: string | null;
  /** Null for a live part with nothing waiting to go live. */
  stage: string | null;
  /** Its stage's label as Settings shows it: the label saved there, else the code's. */
  stageLabel: string | null;
  /** Its stage's colour as saved in Settings, a hex value; null where none is. */
  stageColour: string | null;
  /** Whether its stage allows publishing. */
  publishable: boolean;
  /** Whether its stage is a review stage: one an approval leaves. */
  reviewStage: boolean;
  enteredAt: string | null;
  enteredBy: string | null;
  assignee: ReviewAssignee | null;
  dueAt: string | null;
  approval: { versionNo: number; by: string; at: string } | null;
  /** What a step or an assignment says it saw. */
  revision: number;
  version: string | null;
  /**
   * The number of the part's version under review: its newest recorded version, in its language
   * or, for the shared part, in any. What approving the part approves.
   */
  reviewedVersionNo: number | null;
  steps: ReviewStep[];
  waitingFor: ReviewWaitingFor | null;
  lastMove: ReviewLastMove | null;
  /**
   * The stage its review state holds where the workflow no longer has it: its stored name and its
   * last known label. The part still reads as being in the first stage (`stage`); null otherwise.
   */
  removedStage: RemovedStage | null;
}

/** A stage a part was left in that its workflow no longer has. */
export interface RemovedStage {
  name: string;
  label: string;
}

/**
 * One part of a listed document, where it stands, as a list read gives it under each row's
 * `_review` (`reviewState`): what the Review column shows and a bulk move names as seen. Its last
 * move is the review read's, narrowed to its kind, time and the stage it moved into.
 */
export type RowPartReview = Pick<
  PartReview,
  | "part"
  | "stage"
  | "stageLabel"
  | "stageColour"
  | "publishable"
  | "reviewStage"
  | "enteredAt"
  | "assignee"
  | "dueAt"
  | "waitingFor"
  | "revision"
  | "version"
  | "removedStage"
> & { lastMove: Pick<ReviewLastMove, "kind" | "at" | "to"> | null };

/** A document's review state, part by part. */
export interface DocumentReview {
  /** Null where no workflow is attached; there are then no parts. */
  workflow: { slug: string; label: string } | null;
  parts: PartReview[];
  /** Whether the caller may publish the document without review, as the server judges it. */
  mayPublishWithoutReview: boolean;
}

/**
 * What the editor knows of a document's review: no workflow attached, or the
 * attached workflow's state. Kept apart from a failed read, which is an error.
 */
export type ReviewStateAnswer =
  | { attached: false }
  | { attached: true; review: DocumentReview };

/** A document as the workflow routes name it. */
export type WorkflowDocumentRef =
  | { collection: string; id: string }
  | { single: string };

/** The body of `POST /api/workflows/steps`. */
export interface TakeStepPayload {
  document: WorkflowDocumentRef;
  step: string;
  /**
   * The parts to move: languages, and null for the shared part. `"all"` is
   * every part of the document; those whose stage the step does not leave
   * from are named in the answer's `left`.
   */
  parts: (string | null)[] | "all";
  seen: { part: string | null; revision: number; version: string }[];
  comment?: string | null;
}

/** One assignment in `POST /api/workflows/assignments`. */
export interface AssignmentPayload {
  document: WorkflowDocumentRef;
  part: string | null;
  revision: number;
  assignee: ReviewAssignee | null;
  dueAt?: string | null;
}

/** A part waiting for the caller, as `GET /api/workflows/waiting` names it. */
export interface WaitingItem {
  document: {
    scopeKind: "collection" | "single";
    scopeSlug: string;
    entryId: string;
  };
  part: string | null;
  stage: string;
  stageLabel: string;
  /** The stage's colour as saved in Settings, a hex value; null where none is. */
  stageColour: string | null;
  /** Whether its stage allows publishing. */
  publishable: boolean;
  /** Whether its stage is a review stage: one an approval leaves. */
  reviewStage: boolean;
  /** Who it is assigned to; null for unassigned work, which waits for every holder. */
  assignee: ReviewAssignee | null;
  /** Whom it waits for, named as the document's own review read names it. */
  waitingFor: ReviewWaitingFor | null;
  /** The document's title as the caller reads it; null where they may not read its title. */
  title: string | null;
  enteredAt: string;
  dueAt: string | null;
  /** Its last move, narrowed as a list row's is: its kind, when, and the stage it moved into. */
  lastMove: Pick<ReviewLastMove, "kind" | "at" | "to"> | null;
}

/** One document of `POST /api/workflows/steps/bulk`, with the parts it moves as the caller saw them. */
export interface StepManyDocument {
  document: WorkflowDocumentRef;
  parts: "all" | (string | null)[];
  seen: TakeStepPayload["seen"];
}

/** `POST /api/workflows/steps/bulk`: one step over several documents. Never an approval. */
export interface StepManyPayload {
  step: string;
  comment?: string | null;
  documents: StepManyDocument[];
}

/** One refusal of a move over several documents: the document by id, or a Single by slug. */
export type BulkMoveRefusal = ({ id: string } | { single: string }) & {
  code: string;
  message: string;
};

/** A move over several documents answered: what moved, and each refusal with its reason. */
export interface BulkMoveAnswer {
  message?: string;
  items: unknown[];
  errors: BulkMoveRefusal[];
}

/** A stage of a registered workflow. */
export interface WorkflowStageSummary {
  /** Its name in code, the API and the record. */
  name: string;
  /** The label the code gives it. */
  label: string;
  allowsPublish: boolean;
  /** The step its default reviewer must hold: its only step out, or the one marked primary. */
  primaryStep: string | null;
  /** Whether it is a review stage: one with a step of kind approve out of it. */
  review: boolean;
  /** Its label as every surface shows it: the one saved in Settings, else `label`. */
  shownLabel: string;
  /** Its colour as saved in Settings, a hex value; null where none is. */
  colour: string | null;
}

/** A step of a registered workflow. */
export interface WorkflowStepSummary {
  name: string;
  label: string;
  kind: WorkflowStepKind;
  from: string[];
  to: string;
  /** Marked primary in code; a stage's only step out of it is its primary step too. */
  primary: boolean;
  /** Whether which roles hold it is a setting: a step naming a permission of its own. */
  grantable: boolean;
  /** The action taking it needs: its own, or the collection's `update` or `publish`. */
  permission: string;
  commentRequired: boolean;
}

/** A registered workflow, as `GET /workflows` lists it. */
export interface WorkflowSummary {
  slug: string;
  label: string;
  /** The configuration file registering it, relative to the project root, or null. */
  configPath: string | null;
  stages: WorkflowStageSummary[];
  steps: WorkflowStepSummary[];
  /** Where an edit to approved content moves it, and the fields whose edits keep the approval. */
  onEdit: { to: string; exemptFields: string[] };
  /** The stage a part's next draft starts at once it is published. */
  afterPublish: string;
  /** How many documents are recorded in each stage, by stage name. */
  stageCounts: Record<string, number>;
  collections: string[];
  singles: string[];
  /**
   * Those of `collections` and `singles` whose workflow is chosen in the Schema Builder, so
   * Settings tells them from the ones the code attaches.
   */
  setInBuilder: { collections: string[]; singles: string[] };
  /** Whether it is the built-in "Review" rather than a workflow the site defines in code. */
  builtIn: boolean;
}

/**
 * A workflow a Schema Builder collection or Single may name, as `GET /workflows/candidates`
 * lists it: every workflow the site's code defines, and the built-in "Review" unless the code
 * defines its own under that slug. Its stages as every surface shows them.
 */
export interface WorkflowCandidate {
  slug: string;
  label: string;
  builtIn: boolean;
  stages: { name: string; shownLabel: string; colour: string | null }[];
}

/**
 * A Schema Builder collection or Single whose workflow could not be used at this start, so it
 * has none, as `GET /workflows/fallbacks` and its schema read (`workflowFallback`) name it: the
 * workflow is not defined (`missing`), or the attachment is refused (`cannot-attach`), most often
 * because it no longer keeps drafts. `why` says it in the server's words.
 */
export interface WorkflowFallback {
  kind: "collection" | "single";
  slug: string;
  /** The slug its definition names. */
  workflow: string;
  reason: "missing" | "cannot-attach";
  /** On a `cannot-attach` one, the rule that refuses it, as the server names it. */
  rule?: "drafts" | "fields" | "attachment";
  why: string;
}

/** Whether a person or role holds a step: `holds`, or why not. */
export type WorkflowHolderAnswer =
  | "holds"
  | "lacks"
  | "not-found"
  | "deactivated";

/** A default reviewer: a person or a whole role, as a part's assignee is named. */
export type WorkflowAssignee = ReviewAssignee;

/** Whether each notification also sends an email. */
export interface WorkflowEmailSettings {
  assigned: boolean;
  approved: boolean;
  changesRequested: boolean;
}

/** The triggers a notification email can be switched for. */
export type WorkflowEmailTrigger = keyof WorkflowEmailSettings;

/** A stage's label and colour shown over the code's. */
export interface WorkflowStageLabel {
  label?: string;
  colour?: string;
}

/** A grantable step's permission as it stands, beyond the roles holding it everywhere. */
export interface GrantableStepView {
  /** The action it needs, held as `<permission>-<slug>` on each attachment. */
  permission: string;
  /** Roles holding it on some attachments only; a write naming the step takes it from them. */
  partialRoles: { id: string; name: string | null }[];
  /** Other grantable steps needing the same permission, which hold whatever this one holds. */
  sharesPermissionWith: string[];
}

/** A workflow's settings, as `GET /workflows/:slug/settings` answers them. */
export interface WorkflowSettingsView {
  workflow: string;
  /** What a write says it read; 0 for settings never changed. */
  revision: number;
  defaultReviewers: Record<string, WorkflowAssignee>;
  labels: Record<string, WorkflowStageLabel>;
  emails: WorkflowEmailSettings;
  /** The roles holding each grantable step everywhere, super-admin left out. */
  grants: Record<string, string[]>;
  grantableSteps: Record<string, GrantableStepView>;
  /** Whether each stage's default reviewer still holds its primary step everywhere. */
  defaultReviewerHolds: Record<string, WorkflowHolderAnswer>;
  /**
   * The roles holding each review stage's primary step on every attachment, by stage name:
   * granted it, inheriting it or super-admin. Whom a default reviewer is chosen from, a person
   * through any of these roles.
   */
  reviewerRoles: Record<string, string[]>;
}

/**
 * One change to a workflow's settings, without the revision it is made over:
 * a stage named with `null` loses its default reviewer or labels, and a step
 * named in `grants` is held by exactly the roles listed.
 */
export interface WorkflowSettingsPatch {
  defaultReviewers?: Record<string, WorkflowAssignee | null>;
  labels?: Record<
    string,
    { label?: string | null; colour?: string | null } | null
  >;
  emails?: Partial<WorkflowEmailSettings>;
  grants?: Record<string, string[]>;
}

/** A change as the PATCH body sends it: the patch, over the revision read. */
export interface WorkflowSettingsChange extends WorkflowSettingsPatch {
  revision: number;
}
