/**
 * What one operation is: a thing Nextly can do (create a migration, list
 * posts, purge the cache), described once with every fact a surface needs. The
 * CLI, the agent doors and the generated reference all read these
 * declarations, so none of them keeps its own copy of a name, a schema or a
 * risk.
 *
 * A declaration states facts and runs nothing. Which of them must agree with
 * each other (a writer offers a dry run, an input only raises a level) is
 * checked when the list is assembled, in `start-up-checks.ts`.
 *
 * @module operations/definition
 * @experimental
 */
import type { Nextly } from "../direct-api/nextly";
import type { JsonValue } from "../direct-api/types/jobs";
import type { ApprovalRequestView } from "../domains/agent-access/approvals/request-view";

import type { OperationRunsContext } from "./long/runs";
import type {
  SchemaInput,
  SchemaOutput,
  StandardSchema,
} from "./standard-schema";

/**
 * How much harm a run can do, lowest first. The approval rules turn a level
 * into "run", "ask in the chat" or "wait for the approval page"; the list only
 * states it.
 *
 * - `read`: changes nothing.
 * - `draft`: creates or changes only drafts, uploads or other work nobody else
 *   sees yet.
 * - `change`: changes what others see or what the site does, and undo can put
 *   it back.
 * - `critical`: undo can't put it back, or it reaches other people.
 */
// Frozen as well as `as const`, which only the type checker reads: the order
// is what `levelRank` compares, so nothing may reorder or extend it.
export const RISK_LEVELS = Object.freeze([
  "read",
  "draft",
  "change",
  "critical",
] as const);

export type RiskLevel = (typeof RISK_LEVELS)[number];

/**
 * Where an operation may run.
 *
 * - `local`: the CLI on the person's machine, against a database on that
 *   machine.
 * - `deploy`: the CLI in a deploy pipeline, acting as the deployment; only
 *   operations that bring the database's schema up to the code, or check that
 *   it is.
 * - `site`: the site's command door, reached from the CLI with a saved site.
 * - `chat`: the door chat apps use, for operations also marked `chatExposed`.
 */
export const DOORS = Object.freeze([
  "local",
  "deploy",
  "site",
  "chat",
] as const);

export type Door = (typeof DOORS)[number];

/**
 * What a run does besides its level, each a separate fact: the agent doors
 * turn them into hints (a delete into the trash is `change` and `destroys`; a
 * mass email destroys nothing and is `critical` and `outside`).
 */
export interface OperationEffects {
  /** Removes or overwrites data that exists. */
  readonly destroys: boolean;
  /** Running it twice with the same input changes nothing more. */
  readonly idempotent: boolean;
  /** Reaches outside the site: email, webhooks, outside addresses. */
  readonly outside: boolean;
  /** Spends the site's AI budget. */
  readonly spendsAi: boolean;
}

/**
 * What an operation judged on the collection or Single its input names (`entity`) does to it, as
 * the stored permission's action: `read` on `posts` is `read-posts`.
 *
 * @experimental
 */
export const ENTITY_PERMISSION_ACTIONS = Object.freeze([
  "read",
  "create",
  "update",
  "delete",
  "publish",
  "unpublish",
  "restore",
  "empty",
] as const);

/** @experimental */
export type EntityPermissionAction = (typeof ENTITY_PERMISSION_ACTIONS)[number];

/**
 * What a run needs from the person it acts as, or why it needs nothing.
 *
 * - `permission`: a stored permission, spelled as stored (`read-posts`).
 * - `project`: changes only files in the project on the person's machine and
 *   reads or changes no site data, so there is no one to check.
 * - `maintenance`: brings the schema up to the code, or repairs it, on the
 *   person's machine or in a deploy.
 * - `own-data`: a plugin's operation that reads only that plugin's own data.
 * - `background-run`: reads or steers a background run, which a person may do
 *   for a run they may follow: one started by an operation whose permission
 *   they hold, or any run with `manage-background-jobs`. Decided at the access
 *   step for the run the input names, before the operation's code is called.
 *   Only core's `jobs.` operations may declare it.
 * - `own-approval-requests`: reads or withdraws the approval requests made
 *   through the caller's own command-line sign-in and the agent passes made
 *   from it, which the operation is handed already held to that sign-in
 *   (`OperationContext.approvals`). Only a door that knows the caller's
 *   sign-in hands them, so on any other door, and for an API key, the run is
 *   refused. Only core's `approvals.` operations may declare it.
 *   Experimental: its name and what it hands may change.
 * - `entity`: the stored permission for `action` on the collection or Single
 *   the run's input names (`collection` or `single`): `read-posts` for a read
 *   of `posts`. Made from the parsed input at the access step and asked as
 *   every stored permission is, before anything of the entry is read and
 *   before the operation's code is called. Input that names neither, both, or
 *   something that is not a slug is refused. Only core's `content.` and
 *   `trash.` operations may declare it. Experimental.
 *   For `restore` and `empty` the stored permission is all that is asked
 *   here, and a super-admin holds it on a collection closed to super-admins
 *   too. The trash service then answers them as it does whoever may not read
 *   the collection's deleted entries: an entry to restore, and a collection
 *   named to empty, are not found.
 * - `review-state`: reads where documents stand in review, as the person or
 *   the key that asks. What they may see is decided document by document, by
 *   the workflow service, with the check the admin and the REST API make, so
 *   a document they may not read, or a collection or Single, is not found,
 *   exactly as one that doesn't exist. Only core's `workflows.` operations
 *   may declare it, and only one that changes nothing. Experimental.
 *
 * The kinds without a fixed permission each carry the reason, so a reader of
 * the list sees why no one permission is checked.
 */
export type OperationPermission =
  | { readonly kind: "permission"; readonly name: string }
  | {
      readonly kind:
        | "project"
        | "maintenance"
        | "own-data"
        | "background-run"
        /** @experimental */
        | "own-approval-requests"
        /** @experimental */
        | "review-state";
      readonly reason: string;
    }
  /** @experimental */
  | {
      readonly kind: "entity";
      readonly action: EntityPermissionAction;
      readonly reason: string;
    };

/**
 * An old name an operation still answers to: its command words, the release
 * that added the alias and the earliest release that may remove it.
 */
export interface OperationAlias {
  readonly command: readonly string[];
  readonly addedIn: string;
  readonly removableFrom: string;
}

/**
 * An agent tool name an operation was called by before it was renamed, still
 * answered for a while without being listed: the name, the release that added
 * the alias and the earliest release that may remove it, at least one minor
 * release later.
 *
 * @experimental
 */
export interface OperationToolNameAlias {
  readonly name: string;
  readonly addedIn: string;
  readonly removableFrom: string;
}

/**
 * The flags a command keeps for work it no longer does, and how a run given
 * one ends: before anything is read, changing nothing, with `refusal`'s error
 * and exit 1.
 *
 * @experimental
 */
export interface OperationRetiredFlags {
  /**
   * Each flag as a command line declares it: `--force-unlock`, `-f, --force`,
   * `--target-table-name <name>`.
   */
  readonly flags: readonly string[];
  /** The error the run ends with: what the flag did, and what does that work now. */
  refusal(this: void): Promise<Error>;
}

/**
 * What a secret field holds on a dry run, which reads no secret and sends none: a placeholder,
 * never a value anyone gave. A dry-run operation's input schema must accept it in each secret
 * field, which the start-up checks hold, or every dry run of it would be refused.
 * @experimental
 */
export const SECRET_NOT_READ = "(not read on a dry run)";

/**
 * An input field that carries a secret, and the environment variable its command reads it from
 * (`secretInputs`).
 * @experimental
 */
export interface OperationSecretInput {
  /** A top-level text field of the input. */
  readonly field: string;
  /** The environment variable the command reads it from: upper case, digits and underscores. */
  readonly env: string;
}

/** One way to call an operation, which must parse against its input schema. */
export interface OperationExample<Input> {
  readonly summary: string;
  readonly input: Input;
}

/**
 * An exit code an operation may end with beyond the ones every command shares,
 * with what it means for this operation.
 */
export interface OperationExitCode {
  readonly code: number;
  readonly meaning: string;
}

/**
 * The exit codes every command shares, which an operation never redefines.
 * 2 is shared too (refused until something named is fixed), and an operation
 * may still declare what its own 2 means (a check that found differences).
 */
export const SHARED_EXIT_CODES: Readonly<Record<number, string>> =
  Object.freeze({
    0: "done, or nothing to do",
    1: "could not run",
    2: "out of step, or refused until something named is fixed or allowed",
    4: "stopped by the start-up probe",
    5: "waiting for a person's approval",
    130: "interrupted",
  });

/** Where an operation comes from: core, or a plugin by its package name. */
export type OperationSource =
  | { readonly kind: "core" }
  | { readonly kind: "plugin"; readonly name: string };

/**
 * What a level-raising rule reads: the parsed input, and the target as the
 * plan found it (an entry's state, a setting's key), which the plan supplies
 * before anything changes.
 */
export interface OperationRun<Input> {
  readonly input: Input;
  readonly target?: Readonly<Record<string, unknown>>;
}

/**
 * A case in which a run is riskier than the operation's declared level: an
 * update of more entries than the bulk threshold, a published entry, a
 * security setting. A rule may only raise; one naming a lower level than the
 * operation's is refused when the list is assembled.
 */
export interface OperationRaise<Input> {
  /** Says in words when the rule applies, for the list's readers. */
  readonly when: string;
  readonly level: RiskLevel;
  /**
   * Whether this run is such a case. Declared as a method so a list can hold
   * operations whose inputs differ.
   */
  applies(run: OperationRun<Input>): boolean;
}

/**
 * The person a run acts as, as the door that asked named them.
 *
 * @experimental
 */
export interface RunPerson {
  readonly id: string;
  /** Their name, or their email where the account has no name. */
  readonly name: string;
}

/**
 * How a run may reach the site's data, decided by the run path before the
 * operation's own code is called.
 *
 * - `person`: as this person, held to their permissions.
 * - `maintenance`: schema upkeep or a repair on the person's machine or in a
 *   deploy, with access checks off; `by` says who asked for it (the person,
 *   the deployment, or no one while the database has no administrator yet).
 * - `project`: only files in the project; no site data at all.
 *
 * @experimental
 */
export type OperationAccess =
  | { readonly kind: "person"; readonly person: RunPerson }
  | {
      readonly kind: "maintenance";
      readonly reason: string;
      readonly by: RunPerson | "deployment" | null;
    }
  | { readonly kind: "project"; readonly reason: string };

/**
 * Something a run would set off beyond its own change, which a plan lists so
 * a person deciding on it sees it: webhooks sent, emails sent, search updated.
 *
 * @experimental
 */
export interface OperationTrigger {
  readonly kind: "webhook" | "email" | "search";
  /** How many, where the plan can tell. */
  readonly count?: number;
  /** One line naming what is set off, such as the webhook's address. */
  readonly detail?: string;
}

/**
 * What an operation's `plan` answers: what the run would do, what it would
 * set off, and the target as it read it. The run path turns this into the
 * run's plan, with its level, its ID and a fingerprint of the target.
 *
 * @experimental
 */
export interface OperationPlanDraft {
  /** What it would do, one line each, in order. */
  readonly steps: readonly string[];
  readonly triggers: readonly OperationTrigger[];
  /**
   * What the run would change, as read now: an entry's state, a setting's
   * value. Raise rules read it, and its fingerprint is compared before a run
   * bound to the plan goes ahead, so it must hold every value the change
   * depends on.
   */
  readonly target: Readonly<Record<string, unknown>>;
  /**
   * The entry or Single the run writes, and the version (`_rev`) the plan
   * read of it. The run's handle hands that version to its update (or
   * publish, of an entry) and refuses one that asks to overwrite, so the
   * owning service refuses the write, inside its own transaction, when the
   * target changed since the plan; an operation need not pass it itself. A
   * delete takes no version.
   */
  readonly version?: OperationPlanVersion;
  /**
   * Whether the run would remove data for good, so that only a copy taken
   * first could bring it back: live content overwritten, a plugin removed
   * with its data. A delete into the trash says `false`, since the trash
   * brings it back. Left out, it is unknown, and the approval rules count a
   * run whose effects remove or overwrite data as removing it for good.
   */
  readonly removesForGood?: boolean;
  /**
   * What a person is asked before the run goes ahead, as a question a yes answers. They are shown
   * the plan's steps first, so those hold what the answer is about. Only the command line at a
   * terminal can ask, and `--yes` never answers it: anywhere else, such a run changes nothing.
   */
  readonly asks?: string;
  /**
   * The run in one line, as a person deciding on it reads it: what it does,
   * to how many of what (`count` is what the approval rules weigh against
   * the bulk number), and a detail line.
   */
  readonly summary?: OperationPlanSummary;
  /**
   * What the run would answer, as far as it is known before it, in the form of its result: a dry
   * run answers this as its own. Not in the plan, nor in its fingerprint.
   */
  readonly foretold?: unknown;
}

/**
 * A plan's one-line summary: "Delete 40 form submissions", with a detail
 * such as "From 'Contact', older than 2025-01-01".
 *
 * @experimental
 */
export interface OperationPlanSummary {
  /** The verb phrase: "Delete". */
  readonly action: string;
  /** How many items the run would change. */
  readonly count: number;
  /**
   * What they are, in the form each count takes: `{ one: "form submission",
   * other: "form submissions" }`. Both forms, because a request adds up the
   * counts of one kind and the total, not the plan, picks the form: "Delete 1
   * post" and "Delete 4 posts" from the same unit. A collection's or Single's
   * `labels.singular` and `labels.plural` are the usual source.
   */
  readonly unit: OperationPlanUnit;
  readonly detail?: string;
}

/**
 * The words for what a plan counts, as one and as several.
 *
 * @experimental
 */
export interface OperationPlanUnit {
  readonly one: string;
  readonly other: string;
}

/**
 * What a plan read the version of, and that version: an entry of a
 * collection, or a Single.
 *
 * @experimental
 */
export type OperationPlanVersion =
  | {
      readonly collection: string;
      readonly id: string;
      readonly rev: string;
    }
  | { readonly single: string; readonly rev: string };

/**
 * A run's plan: what the run would do and set off, the run's level, an ID,
 * and a fingerprint of the operation, its input and its target.
 *
 * @experimental
 */
export interface OperationPlan extends OperationPlanDraft {
  /** A UUIDv7, so plans sort by when they were made. */
  readonly id: string;
  /**
   * `sha256:<hex>` over the operation, its version, the input, the target, the
   * steps and what it sets off.
   */
  readonly fingerprint: string;
  readonly level: RiskLevel;
  readonly effects: OperationEffects;
}

/**
 * How an operation's own code reaches the site's data: the Direct API, as
 * the access the run path decided allows, made by the door the run came
 * through.
 *
 * @experimental
 */
export interface OperationSite {
  /**
   * Checked as the person for `person` access; trusted only for
   * `maintenance`, the one kind that runs without access checks and reaches
   * site data.
   */
  readonly nextly: Nextly;
}

/**
 * The approval requests made through the caller's own command-line sign-in
 * and the agent passes made from it, as an operation that declares the
 * `own-approval-requests` permission is handed them: held to that sign-in
 * already, by the door that knew it, so the operation can name no other.
 * A request of another sign-in reads as one that does not exist.
 *
 * @experimental
 */
export interface OperationApprovalsContext {
  /**
   * `limit` of the requests, newest first, after the first `offset`, and how
   * many there are in all.
   */
  list(page: { readonly limit: number; readonly offset: number }): Promise<{
    readonly items: readonly ApprovalRequestView[];
    readonly total: number;
  }>;
  /** One request. @throws NextlyError (`NOT_FOUND`) for one that is not the caller's. */
  get(id: string): Promise<ApprovalRequestView>;
  /**
   * Take a waiting request back. @throws NextlyError (`NOT_FOUND`) for one
   * that is not the caller's; (`CONFLICT`), naming its state, for one that no
   * longer waits.
   */
  withdraw(id: string): Promise<ApprovalRequestView>;
}

/**
 * The entry a draft is changed of: its collection and ID, and the revision (`_rev`) of the read the
 * change is made from.
 *
 * @experimental
 */
export interface OperationDraftTarget {
  readonly collection: string;
  readonly id: string;
  readonly rev: string;
  /** The one language that is changed; the site's own where left out. */
  readonly locale?: string;
}

/**
 * A change of an entry's draft: the fields that change, as `content.update` takes them.
 *
 * @experimental
 */
export interface OperationDraftChange extends OperationDraftTarget {
  readonly fields: Record<string, unknown>;
}

/**
 * What a saved change of a draft came to.
 *
 * @experimental
 */
export interface OperationDraftSaved {
  /** `nothing` where the entry says all of it already. */
  readonly saved: "draft" | "nothing";
  /** The revision to make the next change from. */
  readonly _rev?: string;
  /** When a release that is planned already publishes the draft, as an ISO 8601 time. */
  readonly goesLiveAt?: string;
  /** The fields that are different now. */
  readonly changed: readonly string[];
  /** Where the admin opens it, after a sign-in: never a link that shows a draft without one. */
  readonly adminPath: string;
}

/**
 * The one way an operation that saves drafts only (`savesDraftsOnly`) changes an entry, which is
 * `content.update`'s: each call asks first whether the person may change entries of the collection,
 * and is refused, with nothing saved, where they may not, where the entry changed since `rev`, where
 * somebody has it open in the admin, and where visitors would see the change at once.
 *
 * @experimental
 */
export interface OperationDraftsContext {
  /**
   * The entry as the change is made to it, its waiting draft in place, once nothing stands in the
   * way: without what the person may not read, and with each value as it is stored, before a read
   * hook changes it or leaves it out. For composing the change on, never for showing.
   */
  open(target: OperationDraftTarget): Promise<Record<string, unknown>>;
  /** What saving the change would do, for the operation's own plan: nothing is saved. */
  plan(change: OperationDraftChange): Promise<OperationPlanDraft>;
  /** Saves the change as a draft. Refused while planning, which writes nothing. */
  save(change: OperationDraftChange): Promise<OperationDraftSaved>;
}

/**
 * How long an API key made for a run's person lasts: 7, 30 or 90 days. Never
 * unlimited, so a key an agent asked for always ends.
 *
 * @experimental
 */
export type OperationApiKeyExpiry = "7d" | "30d" | "90d";

/**
 * What an API key made for a run's person may do: the creator's reads, the
 * creator's every permission, or a role's.
 *
 * @experimental
 */
export type OperationApiKeyAccess = "read-only" | "full-access" | "role-based";

/**
 * A key a run would make, as its plan reads what it may do: its access and,
 * for a role-based key, the role.
 *
 * @experimental
 */
export interface OperationApiKeyShape {
  readonly tokenType: OperationApiKeyAccess;
  readonly roleId: string | null;
}

/**
 * An API key a run makes for its person: its shape, its name and
 * description, and how long it lasts.
 *
 * @experimental
 */
export interface OperationApiKeyToMake extends OperationApiKeyShape {
  readonly name: string;
  readonly description: string | null;
  readonly expiresIn: OperationApiKeyExpiry;
}

/**
 * An API key a run made: what may be shown of it, and `key`, the secret,
 * which the run hands over (`OperationRunContext.handOver`) and never puts
 * in its result.
 *
 * @experimental
 */
export interface OperationMadeApiKey {
  readonly id: string;
  readonly name: string;
  /** The first characters of the key, kept to show it by. */
  readonly prefix: string;
  /** When it ends, as an ISO 8601 time. */
  readonly expiresAt: string | null;
  readonly key: string;
}

/**
 * The API keys of a run's person, as an operation that hands a secret over
 * (`handsOver`) is given them: held to that person by the door, which made
 * them from the credential it resolved, never from the input. A key made here
 * is always the person's own and always marked as an agent's.
 *
 * @experimental
 */
export interface OperationApiKeysContext {
  /**
   * What a key of this shape made now would be able to do, as permission
   * slugs, sorted. Refused as making it would be: a role-based key with no
   * role, or a role above the person's own rights.
   */
  grants(shape: OperationApiKeyShape): Promise<readonly string[]>;
  /**
   * Whether the database stores the agent mark a made key carries; false
   * where `nextly migrate` has not yet added it.
   */
  agentMarkStored(): Promise<boolean>;
  /** Make the key. Refused while planning, which writes nothing. */
  make(key: OperationApiKeyToMake): Promise<OperationMadeApiKey>;
}

/**
 * A secret a run hands over once, to the person whose approval let it run:
 * an API key it made. Kept apart from the result, which is stored and shown
 * to whoever asked.
 *
 * @experimental
 */
export interface OperationHandOver {
  readonly key: string;
}

/**
 * What an operation's own code is given: the door the run came through, how
 * it may reach the site's data, and the handle to reach it with.
 *
 * @experimental
 */
export interface OperationContext {
  readonly door: Door;
  readonly access: OperationAccess;
  /**
   * The site's data, or null for project work, which reaches none, and on a
   * door that gives none.
   */
  readonly site: OperationSite | null;
  /**
   * Set where the run was made at a terminal on this machine that could ask something, with no
   * coding tool known to make it: only the command line says so. It tells of a terminal, not of who
   * sits at it. Left out for every other run, one through a site's door or a script's among them,
   * so an operation that keeps something for a terminal refuses whatever isn't known to be at one.
   *
   * @experimental
   */
  readonly atTerminal?: true;
  /**
   * Set where an agent is known to make the run: one with an agent's pass or key, one of the MCP
   * server, or a command run by a coding tool that says so. Left out where none is known, which
   * doesn't say that none is there.
   *
   * @experimental
   */
  readonly byAgent?: true;
  /**
   * The site's background runs, and which of them this person may follow:
   * given only to an operation that declares the `background-run` permission,
   * on a door that keeps runs.
   *
   * @experimental
   */
  readonly runs?: OperationRunsContext;
  /**
   * The caller's own approval requests: given only to an operation that
   * declares the `own-approval-requests` permission, on a door that knows
   * the caller's command-line sign-in.
   *
   * @experimental
   */
  readonly approvals?: OperationApprovalsContext;
  /**
   * How it changes an entry's draft: given only to an operation that saves
   * drafts only (`savesDraftsOnly`).
   *
   * @experimental
   */
  readonly drafts?: OperationDraftsContext;
  /**
   * The person's API keys: given only to an operation that hands a secret
   * over (`handsOver`), on a door that makes keys.
   *
   * @experimental
   */
  readonly apiKeys?: OperationApiKeysContext;
  /**
   * The configuration file the run was pointed at (`--config`), for project
   * work on the person's machine: an operation that reads the project's
   * configuration loads this file rather than the one its folder's search
   * finds. Left out where none was named, and for every other run.
   *
   * @experimental
   */
  readonly configPath?: string;
}

/**
 * What an operation's `run` is given besides its input: the context, and the
 * plan the run path made and checked, or null for a read that has none.
 *
 * @experimental
 */
export interface OperationRunContext extends OperationContext {
  readonly plan: OperationPlan | null;
  /**
   * Hand a secret over to the person whose approval let the run go ahead,
   * once: given only to an operation that declares `handsOver`. The secret
   * goes into the outcome's own field, never its result, so the stored
   * request, the door's answer and `--json` never hold it.
   *
   * @experimental
   */
  readonly handOver?: (secret: OperationHandOver) => void;
  /**
   * The approved request this run is the server's run of, by id: given only
   * to such a run, so an operation's failure can name the request in its log
   * for the operator. Never part of what the run answers.
   *
   * @experimental
   */
  readonly approvedRequestId?: string;
}

/**
 * What a long operation's `run` answers in place of its result: the input of
 * its background run, a JSON object. The run path records the run on the
 * site's run record under the run kind registered with the operation's own
 * ID, and answers its ID at once; that kind's last step's result is the
 * operation's output.
 *
 * @experimental
 */
export type OperationRunInput = { readonly [key: string]: JsonValue };

/**
 * One operation, as its owner declares it. Every field without a `?` is
 * required, so a declaration that leaves one out does not compile. `Long` is
 * what `long` is declared as, which decides what `run` answers.
 */
export interface OperationDefinition<
  In extends StandardSchema = StandardSchema,
  Out extends StandardSchema = StandardSchema,
  Long extends boolean = boolean,
> {
  /** Stable and never reused: dotted, `<noun>.<verb>` (`migrations.create`). */
  readonly id: string;
  /**
   * The version of its result's shape, from 1: `--json` names it as
   * `nextly.<id>/<version>`. A new version, never a removed field or a changed
   * meaning, marks a change agents and scripts must adapt to.
   */
  readonly version: number;
  /** The words after `nextly` that run it: `["migrations", "create"]`. */
  readonly command: readonly string[];
  /** Old command words it still answers to; empty when it has none. */
  readonly aliases: readonly OperationAlias[];
  /** One line, for help and lists. */
  readonly summary: string;
  /** For agents: what it does, what it never does, what to call first. */
  readonly description: string;
  readonly input: In;
  /** The shape of the run's result. */
  readonly output: Out;
  readonly level: RiskLevel;
  /** The cases that raise this run's level above `level`. */
  readonly raise?: readonly OperationRaise<SchemaOutput<In>>[];
  /**
   * Whether the answer of an operation that only reads shows what the site
   * holds: content, media, people, settings, or what another operation's run
   * answered. `false` where it shows only the project's own files and names
   * from its schema. A coding tool set up with
   * `nextly agents setup` runs a read marked `false` without asking its
   * person, and asks before any other.
   *
   * Each of core's reads says which. A plugin's read that leaves it out counts
   * as one that shows it. Not read on an operation that may write.
   *
   * @experimental
   */
  readonly showsSiteData?: boolean;
  readonly effects: OperationEffects;
  readonly doors: readonly Door[];
  /**
   * Whether chat apps may see it; off unless set. It does not by itself let a
   * chat app run anything: the owner's switches and the person's grant still
   * decide that.
   */
  readonly chatExposed?: boolean;
  /**
   * Set on an operation that coding tools are served through `nextly mcp`, on
   * this machine and on a saved site, and that chat apps may not see: it runs
   * on no chat door. One that chat apps may see (`chatExposed`) is served to
   * coding tools too, and leaves this out.
   *
   * @experimental
   */
  readonly codingTools?: true;
  readonly permission: OperationPermission;
  /** Whether `--dry-run` returns the run's plan without changing anything. */
  readonly dryRun: boolean;
  /**
   * Whether it runs in the background with an ID to check or cancel. A long
   * operation counts as one that writes, since starting it records a run.
   */
  readonly long: Long;
  /**
   * Set on an operation that can print a secret, such as a setup token: its command takes
   * `--reveal` and prints the secret only when given it. Left out on every other operation, whose
   * command refuses `--reveal` as a flag it does not know.
   *
   * @experimental
   */
  readonly printsSecret?: true;
  /**
   * The input fields that carry a secret, such as a provider's key. Its command makes no flag and
   * no `--data` key for one, since a command line's words reach shell history and the process
   * list: it reads the field from standard input (`--<field>-stdin`) or from the environment
   * variable named here, and refuses it anywhere else, without echoing it. A door never holds such
   * a run for a person's approval (the request would keep the secret), and the chat door never
   * serves it. Each names a top-level text field of the input. On an operation with a dry run,
   * each field must accept `SECRET_NOT_READ`, what a dry run sends in its place. Left out on every
   * other operation.
   * @experimental
   */
  readonly secretInputs?: readonly OperationSecretInput[];
  /**
   * Set on an act kept for a person: approving or requesting changes in a workflow, publishing
   * without review, making a preview link, accepting a translation suggestion, a mark in a
   * document's history. A door runs it only for a person's own sign-in, and refuses it to an
   * agent pass and an API key whatever their person may do. Left out on every other operation.
   *
   * @experimental
   */
  readonly personOnly?: true;
  /**
   * Set on an act that runs only once a person approves it on the approval page, on every site,
   * staging and preview included: a door holds every run of it for the page, and the run path
   * refuses it unless it is an approved request's run from the page's decision. Site door only,
   * critical, never long. Left out on every other operation.
   *
   * @experimental
   */
  readonly pageOnly?: true;
  /**
   * Set on a page-only act whose run hands a secret over to the approving person (a new API key):
   * its run is given `handOver`, and the request holding it holds nothing else. Left out on every
   * other operation.
   *
   * @experimental
   */
  readonly handsOver?: true;
  /**
   * Whether it reads or writes a collection's or Single's content: its command takes
   * `--locale <code>`, for one language. Left out on an operation that touches no content.
   *
   * @experimental
   */
  readonly content?: "read" | "write";
  /**
   * Set on an operation whose every save stays a draft: its run may create and update entries and
   * Singles and write nothing else, and a save that would change what visitors see is refused by
   * the service that makes it, with nothing written. Held by the handle its run is given, so its
   * own code can't leave it out: an operation of a plugin that writes past that handle breaks its
   * word. It is handed `drafts`, the one change of an entry's draft with all that asks. On the
   * `draft` level.
   *
   * @experimental
   */
  readonly savesDraftsOnly?: true;
  /**
   * Fields of the input its command takes as words after its own, in this
   * order: `["name", "url"]` makes `nextly sites add <name> <url>`. Each names
   * a text field of the input, which then takes no flag of its own, and each
   * word is required, but the last where the input may leave it out
   * (`nextly upgrade [version]`). Left out, the command takes its input
   * through flags alone.
   *
   * @experimental
   */
  readonly positional?: readonly string[];
  /**
   * Flags its command took for work it no longer does, still accepted so a run
   * given one ends saying where that work went rather than as a flag it does
   * not know. Hidden from help and from the command list, never input, and
   * taken by no other door. Left out on an operation that has none.
   *
   * @experimental
   */
  readonly retiredFlags?: OperationRetiredFlags;
  /** At least one. */
  readonly examples: readonly [
    OperationExample<SchemaInput<In>>,
    ...OperationExample<SchemaInput<In>>[],
  ];
  /** The codes beyond the shared ones; empty when it adds none. */
  readonly exitCodes: readonly OperationExitCode[];
  readonly source: OperationSource;
  readonly stability: "experimental" | "stable";
  /** An agent tool name that replaces the derived one, for names already in use. */
  readonly toolName?: string;
  /**
   * Agent tool names it was called by before a rename, still answered and not
   * listed; absent when it has none.
   *
   * @experimental
   */
  readonly toolNameAliases?: readonly OperationToolNameAlias[];
  /** A link to its section of the reference. */
  readonly docs?: string;
  /**
   * Works out what a run would do, by reading only: never writes. Required of
   * every operation that may write (a level above `read`, or a raise rule),
   * which the list checks when it is assembled; a plain read has no plan.
   * Declared as a method so a list can hold operations whose inputs differ,
   * and with no `this`, so the run path may hold it apart from the
   * declaration.
   *
   * @experimental
   */
  plan?(
    this: void,
    context: OperationContext,
    input: SchemaOutput<In>
  ): Promise<OperationPlanDraft>;
  /**
   * Does the work, through the service that owns the data, as `context.access`
   * allows. Only the run path calls it, after the input, the door, the
   * permission, the plan and the approval rules have all let the run go ahead.
   * A long operation does no work here: it answers its background run's
   * input (`OperationRunInput`), and the run path starts the run.
   *
   * @experimental
   */
  run(
    this: void,
    context: OperationRunContext,
    input: SchemaOutput<In>
  ): Promise<Long extends true ? OperationRunInput : SchemaOutput<Out>>;
  /**
   * The lines a person reads for a run that is done, made from its result: a table with a count,
   * a sentence saying what changed. `color` says whether they may carry color; `again` is the
   * command as typed again (its words, then the options given but `--after`), for a line that
   * names the next page. Left out, a person reads the result as indented JSON. Never asked under
   * `--json`, where the result goes into the one document as it is.
   *
   * @experimental
   */
  text?(
    this: void,
    result: SchemaOutput<Out>,
    style: { readonly color: boolean; readonly again: readonly string[] }
  ): readonly string[];
}

/**
 * Declares an operation. It returns the declaration unchanged: its job is to
 * infer the input and output types from the schemas, so the examples and the
 * raise rules are checked against them.
 */
export function defineOperation<
  In extends StandardSchema,
  Out extends StandardSchema,
  Long extends boolean = boolean,
>(
  definition: OperationDefinition<In, Out, Long>
): OperationDefinition<In, Out, Long> {
  return definition;
}
