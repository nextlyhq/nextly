/**
 * New submissions in the Inbox: the kind this plugin declares, its words and
 * its group, and the hook that records one item for each person a form names
 * once a submission is stored.
 *
 * The Inbox belongs to core and the kind to this plugin: core decides who may
 * see an item (the kind's audience), groups a person's unread items and keeps
 * read state; this file decides what a submission says and when it records.
 *
 * @module notices/submission-inbox
 */
import {
  type AuthUser,
  defineNoticeKind,
  type NoticeKind,
  type PluginContext,
  type PluginDefinition,
} from "@nextlyhq/plugin-sdk";
import { z } from "zod";

import { formIdOf } from "../handlers/form-closing-hold";
import type { ResolvedFormBuilderConfig } from "../types";
import { normalizeFormSettings } from "../utils/form-settings";

/** The kind's key, in this plugin's own namespace. */
export const NEW_SUBMISSIONS_KIND_KEY =
  "nextlyhq-plugin-form-builder.new-submissions";

/**
 * What an item records: the form, by id and by the name it had when the
 * submission arrived, and the submission it reports, by id, so whether its
 * person may read it can be asked of that submission. Nothing a visitor
 * typed, so neither the Inbox nor its email ever carries a submission's
 * answers.
 */
interface NewSubmissionData {
  formId: string;
  formName: string;
  submissionId: string;
}

// Typed by the interface above, so the published declarations name the data
// without reading the schema, and the two cannot drift apart.
const newSubmissionData: z.ZodType<NewSubmissionData> = z.object({
  formId: z.string().min(1),
  formName: z.string(),
  submissionId: z.string().min(1),
});

/** The words of one item, or of a person's unread items of one form together. */
export function newSubmissionWords(
  data: NewSubmissionData,
  grouped: number | undefined
): { title: string } {
  const form = data.formName.trim() === "" ? "a form" : data.formName.trim();
  return {
    title:
      grouped !== undefined && grouped > 1
        ? `${grouped} new submissions on ${form}`
        : `New submission on ${form}`,
  };
}

/**
 * The kind, as this plugin declares it: the SDK's declaration, narrowed to
 * the activity kind that `ctx.notices.record` takes.
 */
export type NewSubmissionsKind = Extract<
  NoticeKind<NewSubmissionData>,
  { intent: "activity" }
>;

/**
 * Which of `ids` name a form that still exists, or `null` when that could not
 * be read.
 */
type FormsThatExist = (
  ids: readonly string[]
) => Promise<ReadonlySet<string> | null>;

/**
 * What the person with this id may read of the submissions collection now, as
 * its access rules judge them, a host's own read rule included: of `ids`,
 * those they may read; asked of no ids, an empty set when they may read the
 * collection at all. `null` when they may read none of it.
 */
type SubmissionsReadableBy = (
  userId: string,
  ids?: readonly string[]
) => Promise<ReadonlySet<string> | null>;

function buildKind(
  submissionsSlug: string,
  formsThatExist: FormsThatExist,
  readableBy: SubmissionsReadableBy
): NewSubmissionsKind {
  return defineNoticeKind({
    key: NEW_SUBMISSIONS_KIND_KEY,
    intent: "activity",
    label: "New form submissions",
    subjectType: "form",
    data: newSubmissionData,
    render: (data, { grouped }) => newSubmissionWords(data, grouped),
    // Collapsed per form: "8 new submissions on Contact form".
    group: data => data.formId,
    // The submissions list, showing the form's own: the page everyone told
    // may open, since being told needs only the right to read submissions,
    // where the form editor's Submissions tab also needs the forms. An item's
    // subject is its form, and core reads a subject left out of this answer
    // as gone, so only forms that still exist are linked. When that can't be
    // read, every form is linked: a read that failed must not show every item
    // as gone.
    link: async ids => {
      const found = await formsThatExist(ids);
      const linked = found === null ? ids : ids.filter(id => found.has(id));
      return new Map(
        linked.map(id => [
          id,
          `/admin/collections/${encodeURIComponent(submissionsSlug)}?form=${encodeURIComponent(id)}`,
        ])
      );
    },
    // The audience below is a permission, which core checks itself; the
    // collection's access rules can narrow it further, a host's own read rule
    // among them, down to some submissions only. So an item is recorded only
    // for someone those rules let read the submission it reports, and shown,
    // and emailed, only while they still may: anyone they refuse outright sees
    // none of this kind, and someone they narrow sees only the items about
    // submissions they may read.
    visible: async (userId, recording) => {
      const asked = recording?.data.submissionId;
      const found = await readableBy(
        userId,
        asked === undefined ? undefined : [asked]
      );
      return found !== null && (asked === undefined || found.has(asked));
    },
    readable: async (userId, notices) => {
      const asked = [...new Set(notices.map(each => each.data.submissionId))];
      const found = asked.length === 0 ? null : await readableBy(userId, asked);
      return new Map(
        notices
          .filter(each => found?.has(each.data.submissionId) === true)
          .map(each => [each.id, each.data])
      );
    },
    goneText: "The form has since been deleted.",
    // Only people who may read this site's submissions are ever told, however
    // a form names them; core checks it when recording and again when reading.
    // Named by the submissions collection as this site installed it, renamed
    // or not: startup refuses an audience naming a permission it lacks.
    audience: { action: "read", resource: submissionsSlug },
    // In the app by default, and no email unless a person turns it on: the
    // form's own notification emails are the team's way to hear by email.
    channels: { inApp: true, email: false },
  });
}

/** How the kind reads which forms exist, once `init` has the plugin's reads. */
const installedFormReader = new WeakMap<NewSubmissionsKind, FormsThatExist>();

/**
 * How the kind asks what a person may read of the submissions, once `init` has
 * the plugin's services. Until then nothing: an item is never shown on a guess.
 */
const installedReaderCheck = new WeakMap<
  NewSubmissionsKind,
  SubmissionsReadableBy
>();

/**
 * One kind per configuration and submissions collection, so the kind a site
 * declares and the one its recorder uses are the same.
 */
const kinds = new WeakMap<
  ResolvedFormBuilderConfig,
  Map<string, NewSubmissionsKind>
>();

/**
 * The "New form submissions" kind for this configuration of the plugin, for
 * the submissions collection named `submissionsSlug`: the configured one, or
 * the name a host's `.rename()` gave it.
 */
export function newSubmissionsKind(
  config: ResolvedFormBuilderConfig,
  submissionsSlug: string = config.formSubmissionOverrides.slug
): NewSubmissionsKind {
  const bySlug = kinds.get(config) ?? new Map<string, NewSubmissionsKind>();
  kinds.set(config, bySlug);
  const held = bySlug.get(submissionsSlug);
  if (held !== undefined) return held;
  const kind: NewSubmissionsKind = buildKind(
    submissionsSlug,
    ids => installedFormReader.get(kind)?.(ids) ?? Promise.resolve(null),
    (userId, ids) =>
      installedReaderCheck.get(kind)?.(userId, ids) ?? Promise.resolve(null)
  );
  bySlug.set(submissionsSlug, kind);
  return kind;
}

/**
 * The name `.rename()` gave one of the plugin's declared collections, as core
 * reads it: the map's own entry for that slug, or the slug unchanged.
 */
function renamedSlug(
  renameMap: Readonly<Record<string, string>> | undefined,
  declared: string
): string {
  const map = renameMap ?? {};
  return Object.prototype.hasOwnProperty.call(map, declared)
    ? (map[declared] ?? declared)
    : declared;
}

/**
 * `plugin`, whose `.rename()` also renames the submissions collection its
 * Inbox kind is addressed by. Core takes a kind's audience as written, and
 * checks it against the renamed collections at startup, so a kind still
 * naming the declared collection would stop a renamed site from starting.
 */
export function withRenamedInboxKind(
  plugin: PluginDefinition,
  config: ResolvedFormBuilderConfig
): PluginDefinition {
  const rename = plugin.rename;
  if (rename === undefined) return plugin;
  return {
    ...plugin,
    rename: map => {
      const renamed = rename(map);
      const kind = newSubmissionsKind(
        config,
        renamedSlug(renamed.renameMap, config.formSubmissionOverrides.slug)
      );
      const notices = (renamed.contributes?.notices ?? []).map(each =>
        each.key === NEW_SUBMISSIONS_KIND_KEY ? kind : each
      );
      return withRenamedInboxKind(
        { ...renamed, contributes: { ...renamed.contributes, notices } },
        config
      );
    },
  };
}

/** The parts of an after-create hook's context this file reads. */
interface CreatedSubmission {
  data?: { id?: unknown };
  user?: { id?: unknown } | null;
  context?: Record<string, unknown>;
  afterCommit?: (effect: () => unknown) => Promise<void>;
}

/**
 * The hook-context key under which `submitForm` names the signed-in person who
 * sent a submission through a public door, where the write itself is made as
 * a visitor and so carries no user.
 */
export const SUBMITTED_BY_CONTEXT = "formBuilderSubmittedBy";

/**
 * Whether `request` was sent by a page of this site: its `Origin` is the
 * request's own. Narrower than the origins core accepts, so a request passing
 * it is never one core refuses as another site's.
 */
function sentFromThisSite(request: Request): boolean {
  const origin = request.headers.get("origin");
  if (origin === null) return false;
  try {
    return origin.toLowerCase() === new URL(request.url).origin.toLowerCase();
  } catch {
    return false;
  }
}

/**
 * The signed-in person sending a submission through a public door, from the
 * session on `request` as the server reads it, never from anything the request
 * body or query says. `undefined` for a visitor, and whenever the session
 * can't be read: telling someone of their own submission is the smaller harm
 * than refusing it.
 *
 * Read only for a request this site's own page sent. A form posted from
 * another site, or with no `Origin`, is a visitor's: core would refuse its
 * session as a forged write and record the attempt, and an ordinary embedded
 * form is no attempt to record.
 */
export async function signedInSubmitter(
  ctx: Pick<PluginContext, "auth">,
  request: Request
): Promise<string | undefined> {
  if (!sentFromThisSite(request)) return undefined;
  try {
    const viewer = await ctx.auth.currentUser(request);
    return viewer?.id || undefined;
  } catch {
    return undefined;
  }
}

/** The submitting person's id, when someone signed in submitted it. */
function submitterOf(user: CreatedSubmission["user"]): string | null {
  const id = user?.id;
  if (typeof id === "string" && id !== "") return id;
  if (typeof id === "number") return String(id);
  return null;
}

/** What recording, and judging who may be shown an item, need from the plugin's context. */
type InboxContext = Pick<PluginContext, "hooks" | "logger" | "services"> & {
  notices?: PluginContext["notices"];
};

/**
 * Record one item for each person the submission's form names. Read from the
 * stored rows once the submission has committed: a submission stored as spam,
 * or a form naming no one, records nothing. Never throws: the item tells
 * people about the submission and is no part of it, so a failure is logged,
 * without anything the visitor sent, and the submission stands.
 */
export async function tellNamedPeople(
  ctx: InboxContext,
  kind: NewSubmissionsKind,
  slugs: { forms: string; submissions: string },
  submissionId: string,
  actor: string | null
): Promise<void> {
  let formId: string | undefined;
  try {
    const notices = ctx.notices;
    if (notices === undefined) return;
    const submission = (await ctx.services.ownCollections.findEntryById(
      slugs.submissions,
      submissionId
    )) as unknown as Record<string, unknown> | null;
    if (!submission || submission.status === "spam") return;
    formId = formIdOf(submission.form);
    if (formId === undefined) return;
    const form = (await ctx.services.ownCollections.findEntryById(
      slugs.forms,
      formId
    )) as unknown as Record<string, unknown> | null;
    if (!form) return;
    const to = normalizeFormSettings(form.settings).inboxRecipients ?? [];
    if (to.length === 0) return;
    await notices.record(kind, {
      to,
      subjectId: formId,
      occurrence: submissionId,
      data: {
        formId,
        formName: typeof form.name === "string" ? form.name : "",
        submissionId,
      },
      // Nobody is told of a submission they made themselves.
      actor,
    });
  } catch (error) {
    ctx.logger.error("A new submission could not be added to the Inbox", {
      kind: "form-submission-inbox-not-recorded",
      submissionId,
      formId,
      error: error instanceof Error ? error.message : String(error),
    });
  }
}

/**
 * The ids among `ids` whose form is still stored, read in one query through
 * the plugin's reads of its own collections. `null` when the read fails: it is
 * logged, and the Inbox still lists the items.
 */
async function formsThatExist(
  ctx: InboxContext,
  formsSlug: string,
  ids: readonly string[]
): Promise<ReadonlySet<string> | null> {
  if (ids.length === 0) return new Set();
  try {
    const answer = await ctx.services.ownCollections.listEntries(formsSlug, {
      where: { id: { in: [...ids] } },
      pagination: { limit: ids.length },
      depth: 0,
    });
    const rows = answer.data as Array<Record<string, unknown>>;
    const found = new Set<string>();
    for (const row of rows) {
      const id = formIdOf(row.id);
      if (id !== undefined) found.add(id);
    }
    return found;
  } catch (error) {
    ctx.logger.error("Could not read which forms still exist for the Inbox", {
      kind: "form-submission-inbox-forms-not-read",
      error: error instanceof Error ? error.message : String(error),
    });
    return null;
  }
}

/**
 * Whether an account, as the users service reads it, is a signed-in person the
 * access gate can judge: an id and an email, as a session's user carries.
 */
function isAuthUser(user: unknown): user is AuthUser {
  if (!user || typeof user !== "object") return false;
  const { id, email } = user as Record<string, unknown>;
  return typeof id === "string" && typeof email === "string";
}

/** Whether an account, as the users service reads it, has been deactivated. */
function isDeactivated(user: unknown): boolean {
  return (
    typeof user === "object" &&
    user !== null &&
    "isActive" in user &&
    user.isActive === false
  );
}

/** The codes core refuses a read with when the answer is simply "no". */
const REFUSED = new Set(["FORBIDDEN", "NOT_FOUND"]);

/**
 * What `userId` may read of the submissions collection now: one checked read,
 * made as that person, so the collection's access rules answer exactly as
 * they answer the person's own request, a rule that narrows them to some
 * submissions included. Of `ids`, the ones that read finds; asked of no ids,
 * one row is read and an empty set means they may read the collection. Their
 * account is read as the plugin, since a rule may read who they are. A
 * refusal, or an account no longer found, is `null`; a read that fails is
 * `null` too, logged, so an item is never shown that the rules were not
 * asked about.
 *
 * Asked from the person's own request, from work that serves no request, or,
 * while recording, detached from the request that recorded it: so the read is
 * judged as them, never as someone else's API key.
 */
async function submissionsReadableBy(
  ctx: InboxContext,
  submissionsSlug: string,
  userId: string,
  ids?: readonly string[]
): Promise<ReadonlySet<string> | null> {
  try {
    const user = await readerAccount(ctx, userId);
    if (user === null) return null;
    const answer = await ctx.services.collections.listEntries(
      submissionsSlug,
      ids === undefined
        ? { pagination: { limit: 1 }, depth: 0 }
        : {
            where: { id: { in: [...ids] } },
            pagination: { limit: ids.length },
            depth: 0,
          },
      { as: "user", user }
    );
    return ids === undefined ? new Set() : rowIds(answer.data);
  } catch (error) {
    logUnjudged(ctx, error);
    return null;
  }
}

/**
 * The person `userId` names, as a session names them, or `null` for an account
 * that is deactivated or isn't a signed-in person. Read as the plugin. A
 * deactivated account can't sign in to read its Inbox, and is told nothing
 * new: the same as core's emails, which go to active accounts only. Only id,
 * email and name: the account row's other columns are no claim a token of
 * theirs carries, and a rule must not read them.
 */
async function readerAccount(
  ctx: InboxContext,
  userId: string
): Promise<AuthUser | null> {
  const user: unknown = await ctx.services.users.findById(userId, {
    as: "system",
  });
  if (isDeactivated(user) || !isAuthUser(user)) return null;
  return { id: user.id, email: user.email, name: user.name ?? null };
}

/** The ids of rows a list answered, each as text. */
function rowIds(rows: readonly unknown[]): ReadonlySet<string> {
  return new Set(
    rows.flatMap(row => {
      const id = formIdOf((row as Record<string, unknown>).id);
      return id === undefined ? [] : [id];
    })
  );
}

/**
 * Log a read of who may see an item that failed for a reason other than a
 * plain refusal or an account no longer found.
 */
function logUnjudged(ctx: InboxContext, error: unknown): void {
  const code = (error as { code?: unknown } | null)?.code;
  if (typeof code === "string" && REFUSED.has(code)) return;
  ctx.logger.warn(
    "Could not tell whether a person may read submissions for the Inbox",
    {
      kind: "form-submission-inbox-reader-not-judged",
      error: error instanceof Error ? error.message : String(error),
    }
  );
}

/**
 * Record each new submission in the Inbox of the people its form names, once
 * the write that stored it has committed. An after-create hook covers every
 * way a submission arrives (the public route, `nextly.forms.submit`, the page
 * builder's form block, an editor's own create), and core refuses a record
 * made inside the write's transaction, so it waits for the commit and a
 * submission that rolls back records nothing.
 */
export function registerSubmissionInbox(
  ctx: InboxContext,
  config: ResolvedFormBuilderConfig,
  slugs: { forms: string; submissions: string }
): void {
  const kind = newSubmissionsKind(config, slugs.submissions);
  installedFormReader.set(kind, ids => formsThatExist(ctx, slugs.forms, ids));
  installedReaderCheck.set(kind, (userId, ids) =>
    submissionsReadableBy(ctx, slugs.submissions, userId, ids)
  );
  ctx.hooks.on("afterCreate", slugs.submissions, (context: unknown) => {
    const hook = context as CreatedSubmission;
    // `formIdOf` reads any stored id, a number or a string, as text.
    const id = formIdOf(hook.data?.id);
    if (id === undefined || !hook.afterCommit) return undefined;
    // A write made as a visitor carries no user; a public door then names
    // the signed-in sender in the hook's context.
    const actor =
      submitterOf(hook.user) ??
      submitterOf({ id: hook.context?.[SUBMITTED_BY_CONTEXT] });
    return hook.afterCommit(() => tellNamedPeople(ctx, kind, slugs, id, actor));
  });
}
