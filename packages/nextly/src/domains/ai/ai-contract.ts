/**
 * The AI contract: what core asks of the package that provides AI, and the
 * shapes core and that package exchange.
 *
 * A leaf on purpose, like the page-metadata contract. It holds the names a
 * provider declares, the shapes it answers with and the three permissions,
 * and imports nothing, so boot validation, the Direct API, the status route
 * and the permission seeding read one spelling of each name.
 *
 * Core holds no provider code, model names or keys. A package provides AI by
 * declaring the capability and contributing the service under its name:
 *
 * ```ts
 * definePlugin({
 *   provides: ["ai"],
 *   contributes: { services: { ai: () => provider } },
 * });
 * ```
 *
 * One plugin at most provides it: boot refuses a capability provided twice.
 *
 * Published as `nextly/ai-contract`, an entry of its own that a browser
 * bundle may reach: it imports nothing, so a client typing its AI calls takes
 * no server code and none of Next's types. It is the contract's only
 * published home: re-exported from `nextly/runtime`, it moves that entry's
 * declarations, and Next's types with them, behind `nextly/config`.
 *
 * @experimental The contract settles as the first AI feature exercises it.
 * @module domains/ai/ai-contract
 */

/** The capability an AI provider declares in `provides`. */
export const AI_CAPABILITY = "ai";

/** The `contributes.services` key the provider is registered under. */
export const AI_SERVICE = "ai";

/**
 * @experimental The command noun core keeps for AI, as part of this
 * contract: `nextly ai ...`. Core's own commands under it are
 * {@link AI_CORE_COMMAND_VERBS}; the package that provides the "ai"
 * capability adds its own operations under it (its settings), and no other
 * plugin may.
 */
export const AI_COMMAND_NOUN = "ai";

/** @experimental The verbs under {@link AI_COMMAND_NOUN} core keeps for its own commands. */
export const AI_CORE_COMMAND_VERBS = Object.freeze([
  "setup",
  "test",
  "status",
] as const);

/**
 * The deploy-time lock that turns AI off for a site: `NEXTLY_AI=off` in the
 * environment where it is deployed, which wins over the config's `ai`
 * setting. Nothing in the admin undoes it, and the AI settings are kept as
 * they were.
 */
export const AI_LOCK_VARIABLE = "NEXTLY_AI";

/** The {@link AI_LOCK_VARIABLE} value that turns AI off. */
export const AI_LOCK_OFF = "off";

/**
 * @experimental The site's AI access setting's four levels, lowest first:
 * each allows what the one below it allows, and more. Off holds every agent
 * and AI app out; the lock above holds the setting at Off whatever is
 * stored. Here, in a leaf a browser bundle may import, so the admin names
 * them with core's own spelling rather than a copy of it.
 */
export const AI_ACCESS_LEVELS = ["off", "read-only", "drafts", "full"] as const;

/** @experimental One of {@link AI_ACCESS_LEVELS}. */
export type AIAccessLevel = (typeof AI_ACCESS_LEVELS)[number];

/**
 * @experimental Each of {@link AI_ACCESS_LEVELS} as a person reads it: on
 * screens, in the Activity log and in the owners' email.
 */
export const AI_ACCESS_LEVEL_LABELS: Readonly<Record<AIAccessLevel, string>> =
  Object.freeze({
    off: "Off",
    "read-only": "Read only",
    drafts: "Drafts",
    full: "Full",
  });

/**
 * @experimental The kinds of model a task may ask for. A task names a role,
 * never a model; the owner maps each role to a model in the provider.
 */
export const AI_MODEL_ROLES = [
  "fast",
  "writer",
  "vision",
  "embedding",
  "image",
] as const;

/** @experimental One of {@link AI_MODEL_ROLES}. */
export type AIModelRole = (typeof AI_MODEL_ROLES)[number];

/**
 * @experimental The three things a person may be allowed to do with AI: use
 * it on content they may edit, run bulk jobs, and manage its settings. Core
 * names no permission for them: the package that provides AI registers its
 * own and says which one stands for each ({@link AIProvider.permissions}).
 */
const AI_PERMISSION_KEYS = ["use", "bulk", "manage"] as const;

/** @experimental One of {@link AI_PERMISSION_KEYS}. */
export type AIPermissionKey = (typeof AI_PERMISSION_KEYS)[number];

/** @experimental A permission as stored: an action on a resource. */
export interface AIPermissionRef {
  action: string;
  resource: string;
}

/**
 * @experimental A task as core knows it: enough to say who may run it and
 * which model role it needs. The full declaration (shapes, instructions,
 * fields read) belongs to the task registry the plugin SDK fills.
 */
export interface AITaskRef {
  /** The package or plugin that registered the task. */
  owner: string;
  /** The task's name, unique within its owner. */
  name: string;
  /** The model role the task asks for. */
  role: AIModelRole;
  /**
   * Whether the task's result is written where it points (a draft or a
   * suggestion on the target), so running it needs the right to edit there.
   * A task whose result goes back to the caller only needs to read.
   */
  writesToTarget: boolean;
}

/**
 * @experimental The content a run reads and writes back to: a collection or
 * a Single, by slug. The caller must be allowed to read it, and to edit it
 * when the task writes its result there.
 */
export interface AIRunTarget {
  collection: string;
  /** The entry, when the run is about one. */
  id?: string;
  /**
   * @experimental The field the run's result is for, by its name, where the
   * task's result is written beside or into one field (a suggestion or a
   * draft). Core carries it to the provider and decides nothing on it: the
   * caller's right to edit the target is checked whatever field is named, and
   * the write itself is judged by the field's own rules.
   */
  field?: string;
  /**
   * @experimental The language the run reads and writes in, one of the
   * site's configured languages: the run's reader reads the target in it, and
   * its draft writer writes into it. Absent, the site's default language. A
   * language the site doesn't configure is refused before the run starts.
   */
  locale?: string;
}

/** @experimental The longest field name a run's target may name. */
export const AI_RUN_TARGET_FIELD_MAX = 200;

/**
 * @experimental Whether a save kept back part of a proposed value: at some
 * leaf the proposal changes (`proposed` differs there from `previous`, the
 * value as it stood before the save), the stored value is the previous one
 * exactly. A save's field rules put a value they refuse back at its stored
 * value, while a hook that normalises a value (trims it, say) leaves one of
 * its own, so a leaf the proposal changed that comes back unchanged is
 * judged refused. Compared at every depth: an object's keys (a key the
 * previous value held that the proposal leaves out is a removal, as a save
 * stores a group as sent), and a list's rows of objects matched by their
 * `id`, occurrence by occurrence where rows share one (by position where a
 * row has none);
 * and at every container, as a whole, so a container the proposal changes
 * (a key or a row removed, or cleared) that comes back exactly as it was is
 * judged refused too. A list of plain values (tags, ids) is judged only as
 * a whole, and as the values it holds whatever their order, so one read or
 * sorted in another order isn't taken for one put back.
 *
 * A normalisation that lands exactly on the previous value is judged the
 * same way, and refused though it changed nothing: the safe reading where
 * the two can't be told apart.
 *
 * TODO: precise per-field write refusals from core (`entryWriteRefusals`)
 * replace this inference.
 */
export function savedKeptBack(
  proposed: unknown,
  previous: unknown,
  stored: unknown
): boolean {
  return keptBackAt(proposed, previous, stored, "value");
}

/**
 * Where a value sits: a field's value or a group's (`value`), or a row of a
 * list (`row`), whose `id` is the store's.
 */
type Place = "value" | "row";

/** {@link savedKeptBack} for a value at `place`. */
function keptBackAt(
  proposed: unknown,
  previous: unknown,
  stored: unknown,
  place: Place
): boolean {
  // Stored exactly as proposed: nothing kept back.
  if (sameValue(stored, proposed)) return false;
  // Changed, and stored exactly as it was: a leaf, or a container whole.
  if (!sameValue(proposed, previous) && sameValue(stored, previous)) {
    return true;
  }
  if (Array.isArray(proposed)) return rowKeptBack(proposed, previous, stored);
  if (isPlainRecord(proposed)) {
    return keyKeptBack(proposed, previous, stored, place);
  }
  return false;
}

/** Whether any row of a proposed list was kept back, each against its own. */
function rowKeptBack(
  proposed: readonly unknown[],
  previous: unknown,
  stored: unknown
): boolean {
  // Plain values have no row of their own to put back: the whole list,
  // judged as a whole, is all there is to judge. An emptied list proposes
  // no row, and its dropped rows are still judged below.
  if (proposed.length > 0 && proposed.every(isPlainLeaf)) return false;
  const before = Array.isArray(previous) ? previous : [];
  const after = Array.isArray(stored) ? stored : [];
  return (
    proposed.some((row, index) =>
      keptBackAt(
        row,
        rowMatching(row, proposed, index, before),
        rowMatching(row, proposed, index, after),
        "row"
      )
    ) || droppedRowKeptBack(proposed, before, after)
  );
}

/**
 * Whether a row the previous list held, by its id, that no proposed row
 * stands for (by its id, or by its place where it sends none) is still
 * stored: a save stores a list as sent, and puts back a row whose removal
 * its rules refuse (one holding a value the caller may not change). Rows
 * sharing an id are counted: one is put back where the stored list holds
 * more rows with the id than the proposal's rows stand for. A row with no id
 * has none to be found by.
 */
function droppedRowKeptBack(
  proposed: readonly unknown[],
  before: readonly unknown[],
  after: readonly unknown[]
): boolean {
  const paired = new Set(
    proposed.map((row, index) => rowMatching(row, proposed, index, before))
  );
  const withId = (rows: Iterable<unknown>, id: unknown) =>
    [...rows].filter(each => rowIdOf(each) === id).length;
  return before.some(row => {
    const id = rowIdOf(row);
    return (
      id !== undefined &&
      !paired.has(row) &&
      withId(after, id) > withId(paired, id)
    );
  });
}

/** A list row's id, or undefined where it holds none. */
function rowIdOf(row: unknown): unknown {
  return isPlainRecord(row) ? (row["id"] ?? undefined) : undefined;
}

/**
 * The timestamps a field-group instance's own row carries beside its values,
 * in both spellings: read back with it, never sent by an editor.
 */
const STORE_OWN_TIMESTAMPS: ReadonlySet<string> = new Set([
  "created_at",
  "updated_at",
  "createdAt",
  "updatedAt",
]);

/**
 * Whether a stored object is a field-group instance as its own row reads
 * back: its id beside both of its row's timestamps, in one spelling.
 */
function isFieldGroupInstance(stored: Record<string, unknown>): boolean {
  const has = (key: string) => Object.hasOwn(stored, key);
  return (
    has("id") &&
    ((has("created_at") && has("updated_at")) ||
      (has("createdAt") && has("updatedAt")))
  );
}

/**
 * Whether a key of a stored object at `place` is the store's own rather than
 * authored content: a system key (`_`, such as an instance's type and its
 * place in its parent) anywhere; a list row's id; and a field-group
 * instance's id and its row's timestamps. A field named `id` or `createdAt`
 * in a plain group is authored, and counts. Core's own list of an instance's
 * keys is `COMPONENT_META_KEYS`; this contract imports nothing, so a test
 * holds the two together.
 */
function isStoreOwnKey(
  key: string,
  stored: Record<string, unknown>,
  place: Place
): boolean {
  if (key.startsWith("_")) return true;
  if (key === "id" && place === "row") return true;
  return (
    (key === "id" || STORE_OWN_TIMESTAMPS.has(key)) &&
    isFieldGroupInstance(stored)
  );
}

/** Whether any key of a proposed object was kept back. */
function keyKeptBack(
  proposed: Record<string, unknown>,
  previous: unknown,
  stored: unknown,
  place: Place
): boolean {
  const before = isPlainRecord(previous) ? previous : {};
  const after = isPlainRecord(stored) ? stored : {};
  // The keys proposed, and those the previous value held that the proposal
  // leaves out, each a removal: a save stores a group as sent, and puts a
  // refused removal back as it was. A key the store keeps of its own is
  // never a proposal's to remove.
  const removed = Object.keys(before).filter(
    key => !Object.hasOwn(proposed, key) && !isStoreOwnKey(key, before, place)
  );
  return [...Object.keys(proposed), ...removed].some(key =>
    keptBackAt(proposed[key], before[key], after[key], "value")
  );
}

/**
 * The row of `rows` that the proposal's row at `index` stands for: the one
 * with its id, occurrence by occurrence where rows share an id (the second
 * proposed row with an id against the second row holding it), else the one
 * at its place.
 */
function rowMatching(
  row: unknown,
  proposedRows: readonly unknown[],
  index: number,
  rows: readonly unknown[]
): unknown {
  const id = isPlainRecord(row) ? row["id"] : undefined;
  if (typeof id !== "string" && typeof id !== "number") return rows[index];
  const occurrence = proposedRows
    .slice(0, index)
    .filter(each => isPlainRecord(each) && each["id"] === id).length;
  return rows.filter(each => isPlainRecord(each) && each["id"] === id)[
    occurrence
  ];
}

/**
 * Whether `value` is an object with keys: not a list, and not a date, which
 * is one value judged by its instant (`sameInstant`), never by keys it
 * hasn't got.
 */
function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return (
    typeof value === "object" &&
    value !== null &&
    !Array.isArray(value) &&
    !(value instanceof Date)
  );
}

/** Whether a value is a plain one: no object or list of its own. */
function isPlainLeaf(value: unknown): boolean {
  return value === null || typeof value !== "object";
}

/** Whether two lists of plain values hold the same values, whatever their order. */
function sameValues(a: readonly unknown[], b: readonly unknown[]): boolean {
  const key = (value: unknown) => `${typeof value}:${String(value)}`;
  const sortedA = a.map(key).sort();
  const sortedB = b.map(key).sort();
  return sortedA.every((each, index) => each === sortedB[index]);
}

/**
 * Whether two values are the same, none and null alike, at every depth:
 * lists of objects row by row, lists of plain values whatever their order,
 * and objects key by key whatever their order.
 */
function sameValue(left: unknown, right: unknown): boolean {
  const a = left ?? null;
  const b = right ?? null;
  if (a === b) return true;
  if (Array.isArray(a) || Array.isArray(b)) return sameList(a, b);
  if (isPlainRecord(a) && isPlainRecord(b)) return sameRecord(a, b);
  return sameInstant(a, b);
}

/** Whether two values are dates of the same instant. */
function sameInstant(a: unknown, b: unknown): boolean {
  return a instanceof Date && b instanceof Date && a.getTime() === b.getTime();
}

/** Whether two values are the same list: plain values in any order, else row by row. */
function sameList(a: unknown, b: unknown): boolean {
  if (!Array.isArray(a) || !Array.isArray(b) || a.length !== b.length) {
    return false;
  }
  // Lists of plain values are compared as multisets: relationship, many-value
  // select and tag storage may hand a list back in another order than it was
  // saved in. The cost is that an ORDERED list (a JSON array) whose reorder a
  // refused rewrite lost reads as unchanged.
  // TODO(entryWriteRefusals): judge from the save's own per-field refusals,
  // which detect that lost reorder, and drop this comparison.
  if (a.every(isPlainLeaf) && b.every(isPlainLeaf)) return sameValues(a, b);
  return a.every((row, index) => sameValue(row, b[index]));
}

/** Whether two objects hold the same values, key by key, whatever their order. */
function sameRecord(
  a: Record<string, unknown>,
  b: Record<string, unknown>
): boolean {
  const keys = new Set([...Object.keys(a), ...Object.keys(b)]);
  return [...keys].every(key => sameValue(a[key], b[key]));
}

/** @experimental An agent acting for the person, recorded with the run. */
export interface AIAgent {
  /** The agent's stable id. */
  id: string;
  /** A display name for the agent, such as the client it signed in from. */
  name?: string | null;
}

/**
 * @experimental How a run started, as its usage is recorded: from the admin,
 * the command line, an agent, a bulk job, or any other call through the API.
 * Here, in a leaf a browser bundle may import, so a client names them with
 * core's own spelling.
 *
 * Attribution only, never authority: core decides no permission, budget,
 * limit or anything else on it. It says where a run came from in records and
 * reports, and nothing more.
 */
export const AI_RUN_STARTED_BY = [
  "admin",
  "cli",
  "agent",
  "bulk",
  "api",
] as const;

/** @experimental One of {@link AI_RUN_STARTED_BY}. */
export type AIRunStartedBy = (typeof AI_RUN_STARTED_BY)[number];

/** @experimental What the provider says about its own setup. */
export interface AIProviderStatus {
  /** For each role, whether the owner has mapped it to a model. */
  roles: Partial<Record<AIModelRole, boolean>>;
}

/**
 * @experimental The most content fields a run's usage may say were left out.
 * A count above it is no real request's, so it is dropped as unreadable.
 */
export const AI_FIELDS_LEFT_OUT_MAX = 100_000;

/** @experimental What one run used, as the provider measured it. */
export interface AIRunUsage {
  /** The model that answered, as the provider names it. */
  model: string | null;
  tokensIn: number;
  tokensOut: number;
  /**
   * The estimated cost in millionths of a US dollar, a whole number, or null
   * where the model has no price. Never a float: sums stay exact.
   */
  estimatedCostMicroUsd: number | null;
  /**
   * @experimental How many content fields the provider left out of the
   * request, a whole number from 0 to {@link AI_FIELDS_LEFT_OUT_MAX}. A count
   * and nothing else: which fields, and what they held, never travel with the
   * usage, so a listener learns that content was held back without learning
   * any of it. Any other value is dropped with a warning, and the run and
   * what it used stand.
   */
  fieldsLeftOut?: number;
}

/**
 * @experimental A task's input or output shape as a JSON Schema (draft
 * 2020-12), deep-frozen. Plain data, not the task's own zod schema: a zod
 * schema writes to itself as it is used, so it cannot be frozen, and handing
 * the registry's own would let a provider change the shape core checks
 * every later run against.
 */
export type AITaskJsonSchema = Readonly<Record<string, unknown>>;

/**
 * @experimental What the provider is told of the task it runs, so it can
 * build the model's request. A deep-frozen copy of the task's declaration,
 * made once when the task is registered and handed to every run of it: none
 * of the plugin's own objects is in it, and it holds this task alone. The
 * task's `toResult` is not in it, since core runs that itself on the checked
 * output.
 *
 * This limits what a provider is handed; it is no defence against a hostile
 * provider, which runs in the site's own process and can reach whatever that
 * process can.
 */
export interface AIProviderTaskDeclaration {
  /** Raised by the task's owner when its instructions or shapes change. */
  readonly version: number;
  /** The task's fixed instructions to the model. */
  readonly instructions: string;
  /**
   * The run's input as the provider is handed it in
   * {@link AIProviderRunRequest.input}: already parsed by the task's input
   * shape, so its defaults are filled. A strict or plain object is closed to
   * keys it doesn't declare; a loose one is not. A part JSON Schema can't
   * express, such as a date or a transform's result, is left open (`{}`).
   */
  readonly input: AITaskJsonSchema;
  /**
   * The answer the model must give: what the task's output shape takes, before
   * any transform of its own runs, with parts JSON Schema can't express left
   * open. Core parses the answer with the shape itself, whatever the provider
   * does with this.
   */
  readonly output: AITaskJsonSchema;
  /** The content fields the task reads, by name; empty when it names none. */
  readonly reads: readonly string[];
  /** Where the task's result goes. */
  readonly resultGoesTo: "suggestion" | "draft" | "caller";
  /** Whether a run's answer may be reused for the same input. */
  readonly cacheable: boolean;
  /** What the task needs of a model beyond its role; false when not declared. */
  readonly abilities: {
    /** The answer must follow the output shape exactly. */
    readonly structuredOutput: boolean;
    /** The input carries an image the model must see. */
    readonly imageInput: boolean;
  };
}

/**
 * @experimental One entry, or a Single's document, as a run's reader answers
 * it: the fields the run's caller may read, and no others.
 */
export interface AIRunDocument {
  readonly id: string;
  readonly [field: string]: unknown;
}

/**
 * @experimental A page of entries as a run's reader answers it: the entries
 * the caller may read that match, and how many there are in all.
 */
export interface AIRunEntryPage {
  readonly data: readonly AIRunDocument[];
  readonly pagination: {
    readonly total: number;
    readonly limit: number;
    readonly offset: number;
    readonly hasMore: boolean;
  };
}

/**
 * @experimental How a run's read of one entry may ask for it: `withWorkingDraft`
 * for an editor's view, its editable working draft in place of the live row
 * where the caller may edit it, with relationships as ids.
 */
export interface AIRunEntryReadOptions {
  withWorkingDraft?: boolean;
}

/**
 * @experimental What a run's list of entries may ask: which entries, in what
 * order, how many, and which of their fields.
 */
export interface AIRunListOptions {
  where?: Record<string, unknown>;
  sort?: { field: string; direction: "asc" | "desc" };
  pagination?: { limit?: number; offset?: number; page?: number };
  /** How deep related entries are expanded. */
  depth?: number;
  /** The fields to answer with; the rest are left out. */
  select?: Record<string, boolean>;
}

/**
 * @experimental Reads of content made as the run's caller, judged exactly as
 * that caller's own REST read would be: the person, the API key's own scope
 * when the run came on one, and the claims their token carried. A key
 * narrower than its owner reads as the key, and a rule that decides on a
 * claim the run's caller doesn't carry refuses.
 *
 * Spelled here, plainly, rather than as the task reader's own type, so this
 * entry stays a leaf that imports nothing; the service that builds it is
 * held to it by the compiler.
 *
 * For one run only: once the run ends (succeeded, failed or cancelled) every
 * read is refused, so a provider that keeps it can read nothing later. Each
 * read first asks again whether the caller still stands, as
 * {@link AIProviderRunRequest.recheckCaller} does, and is refused, reading
 * nothing, once they don't.
 */
export interface AIRunContentReader {
  /** Entries of `collection` the caller may read. */
  listEntries(
    collection: string,
    options?: AIRunListOptions
  ): Promise<AIRunEntryPage>;
  /** One entry the caller may read; refused as missing where they may not. */
  findEntryById(
    collection: string,
    id: string,
    options?: AIRunEntryReadOptions
  ): Promise<AIRunDocument>;
  /** How many entries of `collection` the caller may read match. */
  count(
    collection: string,
    options?: { where?: Record<string, unknown>; search?: string }
  ): Promise<number>;
  /**
   * The Single `slug` as the caller may read it. A Single nobody has written
   * yet answers its default document, and nothing is stored. `depth` is how
   * deep its relationships are expanded, as a REST read's `?depth=` says: 0
   * answers them as ids. Nothing else is read from the options.
   */
  findSingle(
    slug: string,
    options?: { depth?: number }
  ): Promise<AIRunDocument>;
}

/**
 * @experimental What a run's draft writer is asked to say of a value it
 * writes for a field that holds a value per language: that a machine wrote
 * it, and which engine, as the site's value provenance records it.
 */
export interface AIRunDraftSaveOptions {
  /** The engine to record, such as `openai:gpt-5-mini`. At most 191 characters. */
  machineEngine?: string;
}

/** @experimental What a run's draft writer answers once a save is held. */
export interface AIRunDraftSaved {
  /** The entry written. */
  readonly id: string;
  /** The entry's version after the save, as a read answers it (`_rev`). */
  readonly rev: string | null;
  /**
   * The durable versions the save recorded (number and language), as it
   * recorded them: what is attributed to this save names exactly these.
   * Empty where the collection keeps no versions or nothing changed.
   */
  readonly versions: readonly {
    readonly versionNo: number;
    readonly locale: string | null;
  }[];
}

/**
 * @experimental Saves into the run's target, as the run's caller, held as a
 * draft: the write a person's own save of those fields would be, through the
 * ordinary save path with its access, field rules, hooks and versions, judged
 * as the caller (the person, their API key's own scope, their claims), never
 * as a key's owner. Bound to the run's target entry and language: it writes
 * nowhere else.
 *
 * It never publishes and never changes a live document. A save is refused
 * unless it would be held: on an entry whose collection keeps drafts beside
 * its published copy, or on an entry not yet published. A collection with no
 * drafts, whose every save goes live, is always refused, as is a lifecycle
 * field (`status`) or a system field (one beginning with `_`, `id`) among the
 * values.
 *
 * For one run only, as the reader is: once the run ends every save is
 * refused, and each first asks again whether the caller still stands.
 */
export interface AIRunDraftWriter {
  /**
   * Refuses, writing nothing, when a save to the target couldn't be held as a
   * draft now: the check {@link save} makes first, for a provider to ask
   * before it spends anything on a result it couldn't write.
   */
  check(): Promise<void>;
  /**
   * Saves `values` (fields by name) into the target, held as a draft, after
   * {@link check}'s refusal and against the version read for it, so a target
   * published or changed between the check and the write is refused rather
   * than written live.
   */
  save(
    values: Readonly<Record<string, unknown>>,
    options?: AIRunDraftSaveOptions
  ): Promise<AIRunDraftSaved>;
}

/**
 * @experimental What core's answer check made of an answer. Inside an
 * object, so a parsed answer that carries a `then` is handed back as it is,
 * never taken for a promise and called.
 */
export interface AICheckedAnswer {
  readonly value: unknown;
}

/** @experimental What core hands the provider for one run. */
export interface AIProviderRunRequest {
  task: AITaskRef;
  input: unknown;
  target: AIRunTarget | null;
  /** The person the run acts for, or null for trusted server code. */
  personId: string | null;
  agent: AIAgent | null;
  /**
   * @experimental How the run started, as core derived it: always set. A
   * caller's claim is kept only where core can stand behind it; an agent's
   * run is always `"agent"`, a claim from an API key is never `"admin"`,
   * `"agent"` or `"cli"`, and anything core can't verify is `"api"`.
   *
   * Attribution only, never authority: core decides no permission, budget,
   * limit or anything else on it, and it is no ground for one. It is for
   * records and reports.
   */
  startedBy: AIRunStartedBy;
  /**
   * @experimental The bulk job the run belongs to, by its id: set only where
   * {@link startedBy} is `"bulk"`, null otherwise. At most 64 letters, digits,
   * underscores or hyphens, so no free text reaches a report.
   *
   * Attribution only, never authority, as {@link startedBy} is: core decides
   * nothing on it.
   */
  jobId: string | null;
  /**
   * @experimental The API key the run's caller came on, by its id, or null
   * for a session, trusted server code or a caller with no key.
   *
   * Attribution only, never authority, as {@link startedBy} is: core decides
   * no permission on it, and neither may a provider. Reads and writes are
   * judged by the key's scope core captured, never by this id.
   */
  apiKeyId?: string | null;
  /**
   * @experimental The caller asked for a new result rather than a reused
   * one. Absent, or false, when they didn't. Core only passes it on.
   */
  fresh?: boolean;
  /**
   * @experimental The declaration of the task this run is for. Here, on the
   * run, rather than on {@link AITaskRef}: a ref is also what the task list
   * and the status read, and those have no need of any task's instructions.
   * Absent only for a task core holds no declaration for.
   */
  declaration?: AIProviderTaskDeclaration;
  /**
   * @experimental Reads of content as this run's caller, for this run only:
   * the way a provider reads the run's target and what the task names.
   * Absent for trusted server code, which names no caller to read as: with
   * no reader, the provider reads nothing.
   */
  content?: AIRunContentReader;
  /**
   * @experimental Saves into the run's target as this run's caller, held as a
   * draft, for this run only. Present where the run has a caller, a target
   * entry and a task whose result is written there; absent otherwise, and
   * for trusted server code, which names no caller to write as.
   */
  drafts?: AIRunDraftWriter;
  /**
   * @experimental Core's own check of an answer against this run's task's
   * output shape: the parsed answer, as `value`, or the refusal core gives
   * an answer that doesn't match. The very check core runs on the run's
   * output once the provider returns, so a provider calls it before it
   * writes a result or keeps an answer to reuse, and nothing unchecked is
   * written or kept. Bound to the task core registered when the run was
   * asked for: it takes the answer alone, and nothing the provider changes
   * or passes alters the shape it checks with.
   *
   * It checks a copy of the answer taken when it is called, and keeps what
   * it made of it: the provider returning that answer, or the `value` it was
   * handed, is not parsed again at the end, so the shape's refinements and
   * transforms run once; an answer checked again and refused is no longer
   * kept. Refused once the run has ended. Absent on a stream and for a task
   * core holds no declaration for.
   */
  checkAnswer?(output: unknown): Promise<AICheckedAnswer>;
  /**
   * @experimental Ask again whether the run's caller still stands as
   * authentication would judge them now: their API key not revoked, expired
   * or changed in role or grants since the run captured it, and their
   * account (or the key's creator's) active. Resolves while they do; refuses
   * with one generic answer, whatever the cause, once they don't, when it
   * can't be told, and once the run has ended. A provider calls it before
   * each model call, so a run, or a job replaying a captured caller, stops
   * with the caller's authority rather than going on with what was captured.
   * The same check every read of {@link content} asks first. Core sets it on
   * every request it builds; for trusted server code it asks nothing.
   */
  recheckCaller?(): Promise<void>;
}

/** @experimental A finished run: the task's checked output and its usage. */
export interface AIProviderRunOutcome {
  output: unknown;
  usage: AIRunUsage;
}

/** @experimental A streamed run: its text as it comes, then its usage. */
export interface AIProviderStream {
  text: AsyncIterable<string>;
  /**
   * Settles once the text has ended, or once core has stopped it because
   * the reader stopped early, with what was used up to then. Core waits a
   * few seconds for it after a stop, then records the run with no usage.
   */
  usage: Promise<AIRunUsage>;
}

/** @experimental What core hands the provider to embed text. */
export interface AIProviderEmbedRequest {
  texts: readonly string[];
  personId: string | null;
  agent: AIAgent | null;
}

/** @experimental Embedded text: one vector per text, in order. */
export interface AIProviderEmbedOutcome {
  vectors: number[][];
  usage: AIRunUsage;
}

/**
 * @experimental How one check of a key test ended: passed, failed, or not
 * tested (the provider can't be checked without making something, or no
 * role uses it). Only a failed check fails the test.
 */
export const AI_KEY_TEST_RESULTS = ["passed", "failed", "not-tested"] as const;

/** @experimental One of {@link AI_KEY_TEST_RESULTS}. */
export type AIKeyTestResult = (typeof AI_KEY_TEST_RESULTS)[number];

/**
 * @experimental One line of a key test: a configured provider's key, or a
 * role's model (its fallback on a line of its own), with what came of it in
 * plain words. Never a key, nor anything a provider answered beyond the
 * fact of its answer.
 */
export interface AIKeyTestCheck {
  /** A provider's key, or a role's model. */
  readonly kind: "provider" | "role";
  /** The provider, by the id the site configures it under. */
  readonly provider: string;
  /** The role, for a role's line; null for a provider's. */
  readonly role: AIModelRole | null;
  /** Whether the line is the role's fallback model rather than its own. */
  readonly fallback: boolean;
  /** The model asked, for a role's line; null for a provider's. */
  readonly model: string | null;
  readonly result: AIKeyTestResult;
  /** What came of it, and for a failure what to do next, in plain words. */
  readonly message: string;
  /** A failure's error code; null otherwise. */
  readonly code: string | null;
  /** The code's docs page; null where there is no code. */
  readonly docs: string | null;
  /** How long the model took, in milliseconds; null where none was asked. */
  readonly ms: number | null;
  /**
   * What the check cost, in millionths of a US dollar, as the usage ledger
   * recorded it; null where nothing was sent or the model has no price.
   */
  readonly costMicroUsd: number | null;
}

/** @experimental What a key test found, one line per provider and per role. */
export interface AIKeyTestReport {
  readonly checks: readonly AIKeyTestCheck[];
}

/**
 * @experimental Where a provider's key comes from, never the key: the
 * server's environment, saved in the AI settings, saved but no longer
 * readable (the site's secret changed), or nowhere.
 */
export const AI_KEY_SOURCES = [
  "environment",
  "stored",
  "stored-unreadable",
  "none",
] as const;

/**
 * @experimental The name of an environment variable a provider's key may be
 * read from: upper-case letters, digits and underscores, not starting with a
 * digit, of any length, as the config has always taken. The one rule for
 * it: the AI package checks its config's `apiKeyEnv` with it, and core
 * reads the settings summary's `variable` with it, so every name the config
 * takes, the summary takes too, and no other.
 */
export const AI_KEY_VARIABLE_PATTERN = /^[A-Z_][A-Z0-9_]*$/;

/** @experimental One of {@link AI_KEY_SOURCES}. */
export type AIKeySource = (typeof AI_KEY_SOURCES)[number];

/**
 * @experimental One configured provider in the settings summary: what it is,
 * where its key comes from, and the model proposed for each role it offers.
 * Whether a key is there, never any part of one: no value, no length, no
 * last characters.
 */
export interface AISettingsProvider {
  /** The provider, by the id the site configures it under. */
  readonly id: string;
  /** Its kind, as the AI package names it (`openai`, `anthropic`, ...). */
  readonly kind: string;
  readonly key: AIKeySource;
  /** The variable the server's key is read from, or null for a kind with none. */
  readonly variable: string | null;
  /** The model proposed for each role the provider offers. */
  readonly proposed: Partial<Record<AIModelRole, string>>;
}

/**
 * @experimental A kind of provider the AI package can be configured with,
 * as setup offers it: whether it needs only a key (setup sets it up end to
 * end), and the lines that name it in the site's config, which setup
 * prints for the person to add. The package's own words: core holds no
 * provider names or config of its own.
 */
export interface AISettingsProviderKind {
  readonly kind: string;
  /** Whether a key is all it needs; otherwise its address or account goes in the config too. */
  readonly keyOnly: boolean;
  /** The lines that name it in the site's config: an import, then the `plugins` entry. */
  readonly configLines: readonly string[];
}

/** @experimental A role's model in the settings summary, and where it was set. */
export interface AISettingsRole {
  readonly provider: string;
  readonly model: string;
  /** In the site's config (which the AI settings can't change), or in the AI settings. */
  readonly setIn: "config" | "settings";
  /** The model asked when the first provider fails, on a second provider; null when none is set. */
  readonly fallback: {
    readonly provider: string;
    readonly model: string;
  } | null;
}

/**
 * @experimental The longest name a task's owner may have: a package's name,
 * which npm holds to 214 characters. The one rule for it: the AI plugin's
 * budgets name a task's owner with it, and core reads the settings summary
 * with it.
 */
export const AI_TASK_OWNER_MAX_LENGTH = 214;

/** @experimental One monthly budget in the settings summary, with this month's use. */
export interface AISettingsBudget {
  /** The site's, the one each person has, or one task's. */
  readonly scope: "site" | "per-person" | "task";
  /** The task, for a task's budget; null otherwise. */
  readonly task: { readonly owner: string; readonly name: string } | null;
  /** The limit, in millionths of a US dollar of estimated cost a month. */
  readonly limitMicroUsd: number;
  /**
   * What this month used of it, in millionths of a US dollar; null for the
   * per-person budget, which each person uses on their own.
   */
  readonly usedMicroUsd: number | null;
}

/**
 * @experimental The AI settings in a summary a command or a screen can show:
 * each provider and where its key comes from, each role's model, whether
 * keys may be saved, the budgets and this month's spend. Read from config
 * and the site's own records alone: asking for it calls no provider and
 * spends nothing. Holds no key, nor any part of one.
 */
export interface AISettingsSummary {
  readonly providers: readonly AISettingsProvider[];
  /** The kinds of provider the package can be configured with, for setup to offer. */
  readonly kinds: readonly AISettingsProviderKind[];
  /** Each role's model; null for a role no model serves. */
  readonly roles: Readonly<Record<AIModelRole, AISettingsRole | null>>;
  /** Whether keys may be saved in the AI settings; false when the config turned it off. */
  readonly storedKeys: boolean;
  readonly budgets: readonly AISettingsBudget[];
  /** The month the spend is for, `YYYY-MM` in UTC. */
  readonly month: string;
  /** What the site spent on AI this month, in millionths of a US dollar of estimated cost. */
  readonly spentMicroUsd: number;
}

/**
 * @experimental The operations the package that provides AI implements for
 * its settings, by the IDs core runs them by (`nextly ai setup` and
 * `nextly ai status`, on this machine's door and a live site's command
 * door). Their inputs are the `AI...Input` shapes below.
 */
export const AI_SETTINGS_OPERATIONS = Object.freeze({
  /** The settings summary; input `{}`, output {@link AISettingsSummary}. */
  show: "ai.settings",
  /** A role's model; input {@link AISetRoleInput}. */
  setRole: "ai.roles.set",
  /** Clears a role's saved model; input {@link AIClearRoleInput}. */
  clearRole: "ai.roles.clear",
  /** The site's and each person's monthly budget; input {@link AISetBudgetsInput}. */
  setBudgets: "ai.budgets.set",
  /** Saves a provider's key, sealed; input {@link AISaveKeyInput}, its `key` a secret input. */
  saveKey: "ai.keys.save",
  /** Removes a provider's saved key; input {@link AIRemoveKeyInput}. */
  removeKey: "ai.keys.remove",
} as const);

/** @experimental `ai.roles.set`'s input. */
export interface AISetRoleInput {
  readonly role: AIModelRole;
  readonly provider: string;
  readonly model: string;
  readonly fallback?: { readonly provider: string; readonly model: string };
}

/** @experimental `ai.roles.clear`'s input. */
export interface AIClearRoleInput {
  readonly role: AIModelRole;
}

/**
 * @experimental `ai.budgets.set`'s input: each a dollar amount as text, or
 * `"none"` to remove it; one left out is kept.
 */
export interface AISetBudgetsInput {
  readonly siteUsd?: string;
  readonly perPersonUsd?: string;
}

/** @experimental `ai.keys.save`'s input; `key` is a secret input, read from {@link AI_KEY_INPUT_VARIABLE} or standard input. */
export interface AISaveKeyInput {
  readonly provider: string;
  readonly key: string;
}

/** @experimental `ai.keys.remove`'s input. */
export interface AIRemoveKeyInput {
  readonly provider: string;
}

/**
 * @experimental The environment variable a command line reads
 * `ai.keys.save`'s key from, beside standard input: a key is never a flag.
 */
export const AI_KEY_INPUT_VARIABLE = "NEXTLY_AI_KEY";

/** @experimental What core hands the provider for a key test. */
export interface AIKeyTestRequest {
  /** The person the test runs for, or null for trusted server code. */
  readonly personId: string | null;
  /** How the test started, as core derived it: attribution only. */
  readonly startedBy: AIRunStartedBy;
}

/**
 * @experimental The service an AI provider contributes under
 * {@link AI_SERVICE}. Core has checked the caller before calling any of it.
 */
export interface AIProvider {
  /**
   * Which of the provider's own permissions stands for each of the three, so
   * core asks its one access decision with them. The provider registers
   * them; core never names one.
   */
  readonly permissions: Readonly<Record<AIPermissionKey, AIPermissionRef>>;
  status(): AIProviderStatus | Promise<AIProviderStatus>;
  run(request: AIProviderRunRequest): Promise<AIProviderRunOutcome>;
  stream(request: AIProviderRunRequest): Promise<AIProviderStream>;
  embed(request: AIProviderEmbedRequest): Promise<AIProviderEmbedOutcome>;
  /**
   * @experimental Checks each configured provider's key and each role's
   * model with the smallest request that proves it answers as the role
   * needs, and reports each in plain words. Core asks it only of a caller
   * who may manage AI's settings. Optional: a provider older than this
   * contract has none, and core then says the test isn't available.
   */
  test?(request: AIKeyTestRequest): Promise<AIKeyTestReport>;
  /**
   * @experimental The AI settings in summary, for the status of a caller
   * who may manage them: read from config and the site's records, calling no
   * provider and holding no key. Core asks it only of such a caller, and
   * reads the answer as outside input. Optional: a provider older than this
   * contract has none, and the status then carries no summary.
   */
  settings?(): Promise<AISettingsSummary>;
}

/**
 * @experimental Why AI is not configured: no package provides it, or the
 * site's environment turned it off.
 */
export type AINotConfiguredReason = "no-ai-package" | "turned-off";

/**
 * @experimental Why a task is not available to a caller. `not-configured`
 * covers both reasons AI as a whole is unavailable.
 */
export type AITaskUnavailableReason =
  | "not-configured"
  | "no-model-for-role"
  | "missing-permission";

/** @experimental One task, and whether this caller may run it. */
export interface AITaskStatus {
  owner: string;
  name: string;
  role: AIModelRole;
  available: boolean;
  /** Present when the task is not available. */
  reason?: AITaskUnavailableReason;
  /** The permission the caller lacks, when that is the reason. */
  permission?: string;
}

/** @experimental The answer to "is AI here, and what may I do with it?". */
export interface AIStatus {
  configured: boolean;
  /** Present when AI is not configured. */
  reason?: AINotConfiguredReason;
  /**
   * Present when `reason` is `turned-off`: the plugins the start kept quiet
   * for it, by package name, those providing AI and those needing it. Their
   * permissions are kept but not enforced while AI is off, so the admin
   * leaves them out of the roles screen; empty when no plugin was kept quiet.
   */
  quietPlugins?: string[];
  /** For each role, whether it has a model; all false when not configured. */
  roles: Record<AIModelRole, boolean>;
  /** Which of the three permissions the caller holds. */
  permissions: Record<AIPermissionKey, boolean>;
  /** Every registered task, and whether this caller may run it. */
  tasks: AITaskStatus[];
  /**
   * @experimental The AI settings in summary: present only where the status
   * was asked for them, AI is configured, the caller may manage AI's
   * settings, and the provider can give one. Never a key.
   */
  settings?: AISettingsSummary;
  /**
   * @experimental Where the status was asked for the settings and the caller
   * may not see them: the permission they need, spelled as stored, as the
   * package that provides AI names it.
   */
  settingsPermission?: string;
}

/** @experimental How a run ended. */
export type AIRunResult = "succeeded" | "failed" | "refused" | "cancelled";

/**
 * @experimental The one event every run emits when it ends, whatever its
 * result. Carries no content: what was sent and what came back stay out.
 */
export interface AIUsageEvent {
  kind: "run" | "stream" | "embed";
  /** The task, or null for an embedding. */
  task: { owner: string; name: string } | null;
  /** The model that answered, or null when none was reached. */
  model: string | null;
  tokensIn: number;
  tokensOut: number;
  estimatedCostMicroUsd: number | null;
  /**
   * @experimental How many content fields the provider left out of the run's
   * request, when it said: a count, never which fields or what they held.
   */
  fieldsLeftOut?: number;
  /** The person the run acted for, or null for trusted server code. */
  personId: string | null;
  agent: AIAgent | null;
  result: AIRunResult;
  /** When the run ended. */
  endedAt: Date;
}

/** @experimental A listener for {@link AIUsageEvent}. */
export type AIUsageListener = (event: AIUsageEvent) => void | Promise<void>;
