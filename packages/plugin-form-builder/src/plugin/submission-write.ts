/**
 * Preparing a submission for its write (`prepareSubmissionForWrite`): the
 * parent form it is checked against, the bot, spam and rate-limit judgement,
 * consent and one-response rules, the asked-fields record, its starting status
 * and the request address it keeps or withholds.
 */

import { type AuthUser, NextlyError } from "@nextlyhq/plugin-sdk";

import { botTokensOf, judgeBotCheck } from "../handlers/bot-check";
import { respondedRefusal } from "../handlers/form-closing-hold";
import {
  browserTokenOf,
  responseKeyAfterUpdate,
  responseKeyOf,
  touchesResponseKey,
} from "../handlers/one-response";
import {
  sameSubmittedPayload,
  submissionMarks,
  type SubmissionOriginMarks,
  prepareSubmission,
} from "../handlers/prepare-submission";
import { checkSpam, type SpamCheckResult } from "../handlers/spam-detection";
import { markUploadClaims } from "../handlers/upload-claims";
import type { AnyFormField } from "../types";
import {
  askedAfterEdit,
  askedSnapshotOf,
  readAskedSnapshot,
} from "../utils/asked-fields";
import {
  CONSENT_EDIT_REFUSED,
  editedConsents,
  isConsentAnswer,
  storedConsentNames,
} from "../utils/consent";
import { normalizeFormSettings } from "../utils/form-settings";
import { submissionTitleOf } from "../utils/submission-title";

import { fetchParentForm } from "./form-reads";
import { getFormBuilderConfig } from "./instance";
import type { NextlyInstance } from "./instance";

/**
 * Send email notifications after a form submission is created.
 */
/**
 * Bring an incoming submission to the shape its form declares.
 *
 * Runs on `beforeCreate` for the submissions collection, so it sees every write
 * rather than every caller. The cost is one read of the parent form per
 * submission: the HTTP handler has already loaded it and cannot hand it over,
 * because a hook receives the row and not the request. Submissions are written
 * one visitor at a time and the read is by primary key, which is the cheaper
 * side of the trade against a rule two callers have to remember.
 *
 * Refuses rather than storing when it cannot judge. A form it cannot read, or
 * one whose `fields` is not a list, leaves nothing to transform against, and
 * transforming against an empty list would project the submission down to `{}`
 * and store a row that says the visitor sent nothing. Silently emptying someone's
 * submission is worse than declining it.
 *
 * A row that names no form is passed through untouched. `form` is `required` on
 * the collection, so it is already refused a step later, and rejecting it here
 * would answer a question this hook was not asked.
 */
/**
 * The parent form's id, however the row spells the relationship.
 *
 * A relationship arrives as an id string from a write and as a populated object
 * from a read, and both hooks on this collection have to cope with either.
 * Stated once so they cannot come to disagree about what counts as a reference.
 */
export function parentFormId(
  submission: Record<string, unknown>
): string | null {
  const raw = submission.form;
  if (typeof raw === "string") return raw;
  if (raw && typeof raw === "object") {
    const maybeId = (raw as { id?: unknown }).id;
    if (typeof maybeId === "string") return maybeId;
  }
  return null;
}

/**
 * The submitted payload, as an object, or a refusal.
 *
 * `data` arrives as an object from every caller in this repository. A string is
 * read as the JSON a dialect stores rather than assumed to be one field's
 * value, and anything else is refused: that column is `required`, so an omitted
 * payload is meant to be refused, and substituting `{}` satisfied the check on
 * the way past. A form whose fields are all optional then accepted the empty
 * object and the row was stored.
 */
function submittedPayload(raw: unknown): Record<string, unknown> {
  if (typeof raw === "string") {
    try {
      const parsed: unknown = JSON.parse(raw);
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
        return parsed as Record<string, unknown>;
      }
    } catch {
      // Falls through to the refusal below.
    }
  } else if (raw && typeof raw === "object" && !Array.isArray(raw)) {
    return raw as Record<string, unknown>;
  }
  throw NextlyError.validation({
    errors: [
      {
        path: "data",
        code: "INVALID",
        message: "Submission data must be an object.",
      },
    ],
  });
}

/**
 * Whether an update has to be brought back to the form's shape.
 *
 * Two kinds of update do, and one does not.
 *
 * A patch that replaces `data` is replacing what the visitor sent, so it is
 * checked exactly as the create was. Exempting every update meant a caller who
 * may edit a submission could put undeclared keys, values the form's schema
 * rejects and markup into the row a moment after the create had refused to
 * accept them.
 *
 * A patch that touches `form` moves the row under a different schema, and the
 * payload it already holds is what has to satisfy that one. Such a patch
 * carries no `data` of its own, so a rule keyed on `data` alone let a caller
 * move a submission onto any form and leave behind a payload the form it now
 * belongs to rejects.
 *
 * A patch that takes the row out of spam is the third. An evidence row was
 * stored WITHOUT being validated, deliberately, so that a false positive stays
 * reviewable. The admin's "Not spam" action sends only a status, and letting it
 * through unchecked turned a payload the form rejects into an ordinary counted
 * submission. Leaving spam is the moment that payload has to satisfy the form,
 * and a row that cannot has to be corrected in the same update.
 *
 * An update that does none of these leaves nothing to check: an admin changing
 * a status between two non-spam values sends only that, and preparing an absent
 * payload would store an empty submission over a real one. The last two are
 * left alone for the same reason when the stored row did not reach this hook,
 * since there is then no payload to judge.
 */
function updateNeedsChecking(
  submission: Record<string, unknown>,
  stored: Record<string, unknown> | undefined
): boolean {
  if (submission.data !== undefined) return true;
  // Everything below judges the STORED payload, so there has to be one.
  if (stored?.data === undefined) return false;
  if (submission.form !== undefined) return true;
  return (
    stored.status === "spam" &&
    submission.status !== undefined &&
    submission.status !== "spam"
  );
}

/**
 * Whether a form has few enough non-spam submissions for a change of its
 * one-response setting to give them keys inside the save.
 */
export async function keysFitInSave(
  nextly: NextlyInstance,
  submissionsSlug: string,
  formId: string,
  limit: number
): Promise<boolean> {
  const count = await nextly.services.collections.count(
    submissionsSlug,
    { where: { form: { equals: formId }, status: { not_equals: "spam" } } },
    // Elevated: every submission counts, whoever is saving the form.
    { as: "system" }
  );
  return count <= limit;
}

/**
 * On a form that keeps no addresses, compare a keyed submission's address
 * with the earlier submissions' before it is dropped: the hold compares
 * stored addresses, and this one will have none. An earlier submission with
 * the address but without a key for the current version (one stored before
 * the form stopped keeping addresses, while its keys are made) would
 * otherwise let the network respond again. Read outside the form's lock,
 * which is enough: the earlier submissions it guards against are not being
 * written, and new ones race on their keys, which the unique index decides.
 */
async function refuseEarlierAddress(
  settings: { oneResponse?: string; storeIpAndBrowser?: boolean },
  ctx: { collection?: string; data?: Record<string, unknown> },
  formId: string,
  nextly: NextlyInstance
): Promise<void> {
  const row = ctx.data;
  if (settings.storeIpAndBrowser !== false || settings.oneResponse !== "ip") {
    return;
  }
  if (typeof row?.ipAddress !== "string" || !row.responseKey) return;
  const earlier = await nextly.services.collections.count(
    ctx.collection ?? "form-submissions",
    {
      where: {
        form: { equals: formId },
        ipAddress: { equals: row.ipAddress },
        status: { not_equals: "spam" },
      },
    },
    // Elevated: the earlier submission counts whoever may read it.
    { as: "system" }
  );
  if (earlier > 0) throw respondedRefusal(formId);
}

/**
 * A form that keeps no IP address or browser (Settings › Privacy) stores
 * neither with a new submission. Cleared after the one-response key is made,
 * so one per network still compares the address, by its keyed digest only.
 */
function withholdAddress(
  settings: { storeIpAndBrowser?: boolean },
  row: Record<string, unknown>
): void {
  if (settings.storeIpAndBrowser !== false) return;
  row.ipAddress = null;
  row.userAgent = null;
}

/**
 * A request's address as the server judged it, never one the caller posted:
 * the collection grants public create, and a posted address would choose the
 * network one response per person compares. A create no request produced
 * (an import) keeps the address it was given.
 */
function stampRequestAddress(
  ctx: { operation?: string; req?: { http?: { ip: string | null } } },
  row: Record<string, unknown>
): void {
  if (ctx.operation === "create" && ctx.req?.http) {
    row.ipAddress = ctx.req.http.ip ?? null;
  }
}

/**
 * The plugin's own write of a one-response key it made (`setKey`): the
 * key is written and nothing else is done to the patch. Whether `row` was one.
 */
function pluginKeyWrite(
  operation: string | undefined,
  row: Record<string, unknown>,
  stored: Record<string, unknown> | undefined
): boolean {
  const key = submissionMarks(row)?.setKey;
  if (operation !== "update" || key === undefined) return false;
  // Spam holds no key, whatever was decided before it was marked.
  row.responseKey = stored?.status === "spam" ? null : key;
  return true;
}

export async function prepareSubmissionForWrite(
  context: unknown,
  formsSlug: string,
  nextly: NextlyInstance
): Promise<Record<string, unknown> | undefined> {
  const ctx = context as {
    data?: Record<string, unknown>;
    operation?: string;
    originalData?: Record<string, unknown>;
    collection?: string;
    user?: { id?: string };
    req?: { http?: { ip: string | null; method: string } };
    context?: Record<string, unknown>;
  };
  const submission = ctx.data;
  if (!submission || typeof submission !== "object") return ctx.data;
  // Whether a request produced this write, for the transaction that claims
  // the uploads its file answers name (`upload-claims`).
  const submitted =
    ctx.operation === "create" && submissionMarks(submission) !== undefined;
  markUploadClaims(ctx, submitted);
  if (pluginKeyWrite(ctx.operation, submission, ctx.originalData)) {
    return submission;
  }
  // A visitor's file moved into private storage: the stored answers, one
  // id replaced, written as they are (`handlers/visitor-file-move`).
  if (
    ctx.operation === "update" &&
    submissionMarks(submission)?.fileMove === true
  ) {
    return submission;
  }
  // A submission's one-response key is the plugin's to write, never a
  // caller's: one posting a key could take a value's place before its owner.
  delete submission.responseKey;
  // What it was asked is the plugin's to record, from the form, never a
  // caller's to set.
  delete submission.asked;
  delete submission.title;
  const stored = ctx.originalData;

  // A patch need not repeat the relationship, so the stored row is what says
  // which form this payload has to match.
  // A submission belongs to the form it was sent to: one created without it,
  // or a patch emptying it, is refused here, since the column itself stays
  // nullable (see the `form` field). Checked on the payload before the
  // stored row's form is used, so a patch naming no form cannot fall back to
  // it. A patch that leaves `form` out on a row an earlier release stored
  // without one is let through, so that row can still be handled.
  // An empty id names no form either.
  if (
    !parentFormId(submission) &&
    (ctx.operation === "create" || "form" in submission)
  ) {
    throw NextlyError.validation({
      errors: [
        {
          path: "form",
          code: "REQUIRED",
          message: "A submission needs the form it was sent to.",
        },
      ],
    });
  }
  const formId =
    parentFormId(submission) ?? (stored ? parentFormId(stored) : null);
  if (!formId) return ctx.data;

  if (ctx.operation !== "create" && !updateNeedsChecking(submission, stored)) {
    // A status change still moves the key: spam gives it back.
    await rekeyAfterUpdate(ctx, formsSlug, formId, nextly);
    return ctx.data;
  }

  const incoming = submittedPayload(
    submission.data !== undefined ? submission.data : stored?.data
  );

  // Read off the row itself, so it describes this write and no other.
  const marks = submissionMarks(submission);

  const form = await formToCheckAgainst(marks, formsSlug, formId, nextly);
  // And which of the form's fields hold files.
  markUploadClaims(ctx, submitted, form);
  // What the visitor sent, as stored, which an update's consents are held to.
  const storedAnswers =
    ctx.operation === "create" || stored?.data === undefined
      ? undefined
      : submittedPayload(stored.data);
  const fields = consentsKept(
    form.fields as AnyFormField[],
    storedAnswers,
    incoming
  );

  // Spam is judged HERE, at the seam every door passes through, rather than in
  // the route: the submissions collection grants public create, so the generic
  // collection create is a second public door and the Direct API a third. A
  // rule that lives in one of them guards one of them.
  //
  // Only when a request produced this write. `ctx.req.http` is absent for a
  // seed, an import or a job, and a rule aimed at a visitor must not judge a
  // server that is importing ten thousand rows as one.
  const spam =
    ctx.operation === "create" && ctx.req?.http
      ? await judgeSubmission(incoming, form, ctx.req.http, nextly, marks)
      : undefined;

  if (spam?.reason === "rate_limit") {
    // Refused, not stored: a limiter that wrote a row per refusal would turn
    // volume into a database it fills for the attacker. The plugin's own route
    // answers its visitor with a success anyway, so a bot learns nothing from
    // it; the other doors are machine-facing and get the honest 429.
    throw NextlyError.rateLimited();
  }

  // Content spam keeps its evidence. The handler stores a honeypot or reCAPTCHA
  // hit flagged rather than dropping it, so a false positive stays recoverable,
  // and requiring it to be valid would throw away the thing being reviewed. It
  // is still transformed and sanitized.
  // Leniency is a fact about the CALL, not about the row. Reading it off
  // `status` made it caller-controlled: the collection grants public create and
  // nothing restricts that field, so anyone could post `status: "spam"` and
  // switch validation off for their own row.
  const prepared = prepareSubmission({
    data: incoming,
    fields,
    // A new submission's consents are checked against the text shown; an
    // update's are held to what is stored (`consentsKept`).
    fresh: ctx.operation === "create",
    validate: marks?.keepAsEvidence !== true && spam === undefined,
  });

  if (prepared.validationErrors) {
    throw NextlyError.validation({
      errors: Object.entries(prepared.validationErrors).map(
        ([path, message]) => ({ path, code: "INVALID", message })
      ),
    });
  }

  ctx.data = {
    ...submission,
    data: { ...prepared.data, ...storedConsents(form, storedAnswers) },
    ...startingStatus(ctx, marks),
  };
  if (spam) {
    // Flagged, never dropped: a false positive stays reviewable in the Spam
    // view and recoverable through "Not spam". Written here rather than trusted
    // from the payload, because the collection grants public create and nothing
    // restricts these fields, so a caller could otherwise mark its own row.
    ctx.data.status = "spam";
    ctx.data.spamReason = spam.reason ?? null;
  }
  if (ctx.operation !== "create" && submission.data === undefined) {
    // Judged on what is stored, consents carried over: a consent read again
    // with the form's current text is not an edit.
    stampDerivedEdit(
      ctx.data,
      ctx.user,
      incoming,
      ctx.data.data as Record<string, unknown>
    );
  }
  recordAsked(ctx, form.fields as AnyFormField[], formId);
  stampRequestAddress(ctx, ctx.data);
  if (ctx.operation === "create") {
    // Made from what is stored, after the spam verdict: spam takes no key.
    // The browser token is the one answer the row does not keep, so it comes
    // from the handler that read it, or the payload at every other door.
    const settings = normalizeFormSettings(form.settings);
    const browserToken = marks?.browserToken ?? browserTokenOf(incoming);
    ctx.data.responseKey = await responseKeyOf(
      () => nextly.security.digests,
      settings,
      { ...ctx.data, browserToken }
    );
    warnTokenless(settings, browserToken, ctx, formId, nextly);
    await refuseEarlierAddress(settings, ctx, formId, nextly);
    withholdAddress(settings, ctx.data);
  } else {
    await rekeyAfterUpdate(ctx, formsSlug, formId, nextly, form);
  }
  return ctx.data;
}

/**
 * Keep with the submission what it was asked (`asked-fields`): the form's
 * fields as the visitor saw them on create, or as staff edited an answer to
 * on update. A submission moved to another form is read with that form's
 * fields from then on; one stored before submissions kept this keeps none.
 */
function recordAsked(
  ctx: {
    operation?: string;
    data?: Record<string, unknown>;
    originalData?: Record<string, unknown>;
  },
  fields: AnyFormField[],
  formId: string
): void {
  const row = ctx.data;
  if (!row) return;
  const data = submittedPayload(row.data);
  const stored = ctx.originalData;
  const movedFrom = stored ? parentFormId(stored) : null;
  if (
    ctx.operation === "create" ||
    (movedFrom !== null && movedFrom !== formId)
  ) {
    row.asked = askedSnapshotOf(fields, data);
    titleFrom(row, fields, data);
    return;
  }
  const after = askedAfterEdit(
    readAskedSnapshot(stored?.asked),
    fields,
    stored?.data === undefined ? {} : submittedPayload(stored.data),
    data
  );
  if (after !== undefined) row.asked = after;
  titleFrom(row, fields, data);
}

/** The submission's title: who sent it, from its answers as asked. */
function titleFrom(
  row: Record<string, unknown>,
  fields: AnyFormField[],
  data: Record<string, unknown>
): void {
  const asked = readAskedSnapshot(row.asked);
  row.title = submissionTitleOf(asked?.fields ?? fields, data) ?? null;
}

/**
 * The fields an update of a submission is checked against, refusing one that
 * would change a consent. A consent keeps what the visitor agreed to and the
 * text they were shown, so no edit, by staff or through the API, may change
 * it. Refused rather than quietly kept, so the editor learns their change did
 * not happen. A consent with no stored consent (the field was added after this
 * submission, or was another kind of field when it was made) is left out of
 * the checks: nobody but the visitor can give one, and they were not asked.
 */
function consentsKept(
  fields: AnyFormField[],
  stored: Record<string, unknown> | undefined,
  incoming: Record<string, unknown>
): AnyFormField[] {
  if (stored === undefined) return fields;
  const edited = editedConsents(fields, stored, incoming);
  if (edited.length > 0) {
    throw NextlyError.validation({
      errors: edited.map(path => ({
        path,
        code: "INVALID",
        message: CONSENT_EDIT_REFUSED,
      })),
    });
  }
  return fields.filter(
    // Checked only where the field and the stored answer agree on being a
    // consent: a consent stored under a field that is now something else, or
    // an earlier answer under a field now a consent, is carried over as it is.
    field => (field.type === "consent") === isConsentAnswer(stored[field.name])
  );
}

/**
 * The stored consent answers an update carries over as they were. Checking an
 * update re-reads a consent with the form's current text, and drops one whose
 * field the form no longer has; this puts back what the visitor agreed to.
 */
function storedConsents(
  form: { fields?: unknown },
  stored: Record<string, unknown> | undefined
): Record<string, unknown> {
  if (stored === undefined) return {};
  const kept: Record<string, unknown> = {};
  for (const name of storedConsentNames(
    form.fields as AnyFormField[],
    stored
  )) {
    if (stored[name] !== undefined) kept[name] = stored[name];
  }
  return kept;
}

/**
 * Say so when a visitor's submission reaches a form taking one response per
 * browser without the browser's token: it is accepted, as a browser that
 * cleared its data is, and nothing stops that visitor sending another. Left
 * silent, a site whose form script does not send the token would never learn
 * the setting has no effect.
 */
function warnTokenless(
  settings: { oneResponse?: string },
  browserToken: string | undefined,
  ctx: { req?: { http?: unknown }; data?: Record<string, unknown> },
  formId: string,
  nextly: NextlyInstance
): void {
  if (settings.oneResponse !== "browser" || browserToken !== undefined) return;
  if (!ctx.req?.http || ctx.data?.status === "spam") return;
  nextly.logger.warn?.(
    "A submission to a form taking one response per browser came without the browser's token, so it is accepted without a check. The form's script sends it as the `nextly-browser-token` answer.",
    { formId }
  );
}

/**
 * Move an updated submission's one-response key with what the update changes
 * (`responseKeyAfterUpdate`): spam gives it back, a restored or edited
 * submission takes the key of what it now holds. An update that touches none
 * of status, answers or address leaves it as stored.
 */
async function rekeyAfterUpdate(
  ctx: {
    data?: Record<string, unknown>;
    originalData?: Record<string, unknown>;
    collection?: string;
    user?: { id?: string };
  },
  formsSlug: string,
  formId: string,
  nextly: NextlyInstance,
  form?: Record<string, unknown>
): Promise<void> {
  const row = ctx.data;
  if (!row || !touchesResponseKey(row)) return;
  const parent =
    form ?? (await formToCheckAgainst(undefined, formsSlug, formId, nextly));
  const stored = ctx.originalData;
  const movedFrom = stored ? parentFormId(stored) : null;
  row.responseKey = await responseKeyAfterUpdate({
    moved: movedFrom !== null && movedFrom !== formId,
    digests: () => nextly.security.digests,
    settings: normalizeFormSettings(parent.settings),
    patch: row,
    stored,
    heldElsewhere: async key =>
      (await nextly.services.collections.count(
        ctx.collection ?? "form-submissions",
        {
          where: {
            form: { equals: formId },
            responseKey: { equals: key },
            ...(stored?.id ? { id: { not_equals: stored.id } } : {}),
          },
        },
        // Elevated: the value is held whoever may read the holder.
        { as: "system" }
      )) > 0,
  });
  await refuseTakenAddress(ctx, formId, nextly, parent);
}

/**
 * Refuse an edit that moves a submission onto an email address another
 * submission of the form already holds, saying which one only to a person who
 * may read it. The holder is found as the system, since the address is taken
 * whoever may see it; whether to name it is the editor's own read, judged by
 * the access gate. Anyone else is told only that the address is used, so the
 * refusal never shows a submission they could not open. The unique index
 * still refuses a holder that commits after this look, without the name.
 */
async function refuseTakenAddress(
  ctx: {
    data?: Record<string, unknown>;
    originalData?: Record<string, unknown>;
    collection?: string;
    user?: { id?: string };
  },
  formId: string,
  nextly: NextlyInstance,
  form: Record<string, unknown>
): Promise<void> {
  const key = ctx.data?.responseKey;
  const stored = ctx.originalData;
  if (typeof key !== "string" || key === stored?.responseKey) return;
  if (normalizeFormSettings(form.settings).oneResponse !== "email") return;
  const collection = ctx.collection ?? "form-submissions";
  const { data: holders } = await nextly.services.collections.listEntries(
    collection,
    {
      where: {
        form: { equals: formId },
        responseKey: { equals: key },
        ...(stored?.id ? { id: { not_equals: stored.id } } : {}),
      },
      pagination: { limit: 1 },
    },
    { as: "system" }
  );
  const id = (holders?.[0] as { id?: unknown } | undefined)?.id;
  if (typeof id !== "string" && typeof id !== "number") return;
  const holderId = String(id);
  const named = await mayRead(nextly, collection, holderId, ctx.user);
  throw NextlyError.duplicate({
    message: named
      ? `This email address is already used by submission ${holderId} of this form.`
      : "This email address is already used by another submission of this form.",
    logContext: { formId, holderId },
  });
}

/** Whether a hook's user is a signed-in person the access gate can judge. */
function isAuthUser(user: unknown): user is AuthUser {
  if (!user || typeof user !== "object") return false;
  const { id, email } = user as Record<string, unknown>;
  return typeof id === "string" && typeof email === "string";
}

/** Whether `user` may read the submission `id`, asked of the access gate. */
async function mayRead(
  nextly: NextlyInstance,
  collection: string,
  id: string,
  user: unknown
): Promise<boolean> {
  if (!isAuthUser(user)) return false;
  try {
    const count = await nextly.services.collections.count(
      collection,
      { where: { id: { equals: id } } },
      { as: "user", user }
    );
    return count > 0;
  } catch {
    // Refused by the gate: this person may not read it.
    return false;
  }
}

/**
 * The status a submission a request created starts with: `new`, whatever the
 * request named, before the spam verdict may make it `spam`. The collection
 * grants public create and nothing restricts `status`, so a visitor posting
 * `read` or `archived` would otherwise file their submission where nobody
 * looks for one that was never opened.
 *
 * A create no request produced (an import, a seed, a job) keeps the status it
 * names, and so does this plugin's own handler storing content spam as
 * evidence (`keepAsEvidence`), which chose that status itself. An update is
 * left as it is.
 */
function startingStatus(
  ctx: { operation?: string; req?: { http?: unknown } },
  marks: SubmissionOriginMarks | undefined
): { status?: "new" } {
  const requestCreate = ctx.operation === "create" && ctx.req?.http;
  return requestCreate && marks?.keepAsEvidence !== true
    ? { status: "new" }
    : {};
}

/**
 * The fields a submission has to satisfy.
 *
 * The handler that already read this form hands it over rather than have the
 * write read it a second time. That read is not free: `findEntryById` runs the
 * forms collection's `afterRead` hooks, and this plugin registers one that
 * COUNTs the form's submissions, so a write was paying for a count of every
 * write before it. Only ever the form this row names, because the id has to
 * match.
 */
async function formToCheckAgainst(
  marks: SubmissionOriginMarks | undefined,
  formsSlug: string,
  formId: string,
  nextly: NextlyInstance
): Promise<Record<string, unknown>> {
  const handedOver = marks?.form?.id === formId ? marks.form : null;
  const form = handedOver ?? (await fetchParentForm(formsSlug, formId, nextly));
  if (!form || !Array.isArray(form.fields)) {
    throw NextlyError.validation({
      errors: [
        {
          path: "form",
          code: "INVALID",
          message:
            "The form this submission belongs to could not be read, so the submission could not be checked against it.",
        },
      ],
    });
  }
  return form;
}

/**
 * The part of a rate-limit key that names the form.
 *
 * The ID, never the slug. A door that hands the seam the form it already read
 * carries `{ id, fields }`, and a door that makes the seam fetch it carries the
 * whole row: keyed on whatever each happens to have, one form gets one window
 * per door and a caller alternating between two doors spends two budgets.
 *
 * Only a string identifies a form. A row whose id is unusable is limited as its
 * own bucket rather than silently joining a neighbour's.
 */
function rateLimitKeyFor(form: Record<string, unknown>): string {
  const { id } = form;
  return typeof id === "string" && id.length > 0 ? id : "unidentified-form";
}

/** How a log line names `form`: its slug, else its id, else not at all. */
function formNamed(form: Record<string, unknown>): { form?: string } {
  const name = typeof form.slug === "string" ? form.slug : form.id;
  return typeof name === "string" ? { form: name } : {};
}

/**
 * Whether this submission looks like a bot's, and why.
 *
 * `undefined` means nothing was detected, which is not the same as "no rule
 * ran": a form that disables the honeypot and a deployment that configures no
 * rate limit both answer that way, and both mean the submission is stored as an
 * ordinary one.
 *
 * The address comes from the core, resolved under the deployment's proxy-trust
 * settings, so it is the closest untrusted hop rather than whatever the sender
 * put in `x-forwarded-for`. `null` means no address could be trusted, and the
 * rate limit does not run: keying it on a placeholder would put every
 * unidentifiable client in one window, where the first bot to fill it locks out
 * every visitor behind an untrusted proxy. The honeypot still applies, because
 * it reads the payload rather than the caller.
 */
async function judgeSubmission(
  payload: Record<string, unknown>,
  form: Record<string, unknown>,
  http: { ip: string | null; method: string },
  nextly: NextlyInstance,
  marks: SubmissionOriginMarks | undefined
): Promise<SpamCheckResult | undefined> {
  const config = getFormBuilderConfig(nextly);
  if (!config) return undefined;

  // The trap is set among the keys the form does NOT declare. Several honeypot
  // names are ones a real form might use -- `website`, `url_field` -- so
  // probing the whole payload would flag every submission to a form that
  // declares one, and flag it as bot traffic.
  const declared = new Set(
    (Array.isArray(form.fields) ? form.fields : [])
      .map(field => (field as { name?: unknown }).name)
      .filter((name): name is string => typeof name === "string")
  );
  const undeclared = Object.fromEntries(
    Object.entries(payload).filter(([key]) => !declared.has(key))
  );

  const settings = (form.settings ?? {}) as { honeypotEnabled?: boolean };
  const verdict = await checkSpam({
    data: undeclared,
    ipAddress: http.ip ?? undefined,
    formSlug: rateLimitKeyFor(form),
    config: {
      honeypot: settings.honeypotEnabled ?? config.spamProtection.honeypot,
      // Counted once: not again when the handler counted it already.
      rateLimit:
        marks?.rateCounted === true
          ? undefined
          : config.spamProtection.rateLimit,
    },
  });
  if (verdict.isSpam) return verdict;
  // A submission the handler already flagged is not checked again: it is
  // spam whatever its token says, and a token is spent once verified.
  if (marks?.keepAsEvidence === true) return undefined;
  return judgeBotCheck({
    settings: normalizeFormSettings(form.settings),
    spam: config.spamProtection,
    // Named in the warning when its check is missing a key: by its slug, or
    // its id where the form in hand carries no slug.
    ...formNamed(form),
    // Handed over by the plugin's own handler, which keeps only the form's
    // fields in the row; read off the payload at every other door.
    tokens: marks?.botTokens ?? botTokensOf(payload),
    ip: http.ip ?? undefined,
    fetch: nextly.fetch,
    warn: (message, context) => nextly.logger.warn?.(message, context),
  });
}

/**
 * Record a payload change this hook derived, since nothing else will.
 *
 * A patch that did not carry a payload but changed one is still an edit of what
 * the visitor sent: moving a submission to another form re-projects its answers
 * onto that form's fields and can drop one it does not declare. The stamp on
 * `beforeUpdate` has already run by then and only marks a patch that arrived
 * with `data`, so without this the stored answers change with nothing in the
 * row saying who changed them.
 */
function stampDerivedEdit(
  row: Record<string, unknown>,
  user: { id?: string } | undefined,
  before: Record<string, unknown>,
  after: Record<string, unknown>
): void {
  if (sameSubmittedPayload(before, after)) return;
  row.editedAt = new Date();
  row.editedBy = user?.id ?? null;
}
