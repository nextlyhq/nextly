/**
 * Kinds of notice: the one way a feature adds something to a person's list.
 *
 * A kind is declared once, by the feature that writes it, and registered at
 * boot from that feature's own DI registration:
 *
 * ```ts
 * export const releaseStopped = defineNoticeKind({
 *   key: "releases.stopped",
 *   intent: "operational",
 *   label: "Release stopped",
 *   subjectType: "release",
 *   data: z.object({ title: z.string() }),
 *   render: (data, { subjectGone }) => ({
 *     title: `“${data.title}” stopped`,
 *     body: subjectGone ? "The release has since been deleted." : undefined,
 *   }),
 *   link: async ids => new Map(ids.map(id => [id, `/releases/${id}`])),
 * });
 * registerNoticeKind(releaseStopped);
 * ```
 *
 * Everything a reader sees comes from the kind, at read time:
 *   - **its text**, rendered from the snapshot stored with the notice, so the
 *     wording can change without rewriting rows;
 *   - **its link**, resolved in one batch per page — a subject that no longer
 *     exists gets none, and the kind is told so it can say "deleted";
 *   - **who may see it**: only the person it is addressed to, always, and a
 *     kind may narrow that further (a person who lost access to releases stops
 *     seeing release notices). It can never widen it;
 *   - **its tab**: its `intent`. `activity` (what a person did) is listed in
 *     "For you"; `operational` (a site problem) is an alert, listed in
 *     "Alerts" and open until it is fixed.
 *
 * The data a notice carries is TYPED by the kind: `record()` takes the kind
 * object, so a feature can only record the data its own kind declares.
 *
 * @module domains/notices/notice-kinds
 */
import type { z } from "zod";

import { NextlyError } from "../../errors";

/** What a reader is shown for one notice. */
export interface NoticeText {
  title: string;
  body?: string;
}

/** What a kind knows about the notice it is rendering. */
export interface NoticeRenderContext {
  /**
   * The subject no longer exists (its `link` returned nothing for it). The
   * notice is kept — it is a record of something that happened — and the kind
   * says so in its own words.
   */
  subjectGone: boolean;
  /**
   * How many items the row stands for: 1 for an item alone, more for a
   * kind's unread or open items of one group shown as one row, so the text
   * can say "3 webhook deliveries failed". The row's snapshot is the newest.
   * Absent, as in an email, which is about one item: 1.
   *
   * @experimental
   */
  grouped?: number;
}

/** One notice as its kind's `readable` is asked about it. */
export interface NoticeToJudge<TData> {
  id: string;
  subjectId: string;
  /** Its snapshot, as the kind's schema reads it. */
  data: TData;
}

/**
 * What a kind is for, which decides its Inbox tab: `activity`, what a person
 * did that involves the reader, is listed in "For you"; `operational`, what on
 * the site needs fixing, is an alert, listed in "Alerts" and open until the
 * area it came from says the problem is over. No other value exists: a kind
 * that would advertise has no intent to declare.
 *
 * @experimental
 */
export type NoticeIntent = "activity" | "operational";

/** Every intent, as the registration check reads them. @experimental */
const NOTICE_INTENTS: readonly NoticeIntent[] = ["activity", "operational"];

/**
 * When a kind's email goes: at once (`immediate`, critical kinds only), an
 * hour after the item if it is still unread (`ifUnread`), or in an `hourly` or
 * `daily` summary.
 *
 * @experimental
 */
export type NoticeEmailTiming = "immediate" | "ifUnread" | "hourly" | "daily";

/**
 * How a kind reaches people by default: in the app, by email, and when the
 * email goes. Each person may change the first two for themselves.
 *
 * @experimental
 */
interface NoticeChannels {
  inApp?: boolean;
  /**
   * Whether its email goes by default, `"never"` for a kind that is never
   * emailed, such as one reporting that email itself is not sending: nobody
   * can turn its email on; or `"always"` for one whose email always goes,
   * such as a disabled webhook's, whose missed events are kept only for a
   * while: nobody can turn its email off.
   */
  email?: boolean | "never" | "always";
  /**
   * Why a kind whose email always goes cannot have it turned off, in a few
   * words shown beside its locked Email switch. Only with `email: "always"`.
   */
  emailAlwaysReason?: string;
  emailTiming?: NoticeEmailTiming;
}

/**
 * Whether a site-wide switch the kind's area keeps lets its email go: on,
 * off, or off for some of what it covers (a trigger's email off in some
 * workflows and not others). A person's own Email setting is asked as well;
 * the email goes only when both let it.
 *
 * @experimental
 */
export type NoticeSiteEmail = "on" | "off" | "partly-off";

/**
 * The permission a person must hold to receive a kind, spelled as stored
 * (`read` on `releases`). An alert goes to every holder; an activity item only
 * to the people its area names who hold it. Either way it narrows, never
 * widens: a person who loses it stops seeing the kind's items, and sees them
 * again if it comes back.
 *
 * @experimental
 */
export interface NoticeAudience {
  action: string;
  resource: string;
}

/** What every kind declares, whatever its intent. */
interface NoticeKindFields<TData> {
  /**
   * Unique, and namespaced by the feature that owns it: `releases.stopped`,
   * `workflows.assigned`. Stored on every notice, so it is permanent once
   * notices of it exist.
   */
  key: string;
  /**
   * The kind's name where a person chooses what reaches them and filters
   * their Inbox, such as "Assigned to you".
   *
   * @experimental
   */
  label: string;
  /** What a notice of this kind is about, such as `release`. */
  subjectType: string;
  /**
   * The snapshot a notice keeps of its subject, validated when it is written.
   * Keep it to what the text needs: it outlives the subject.
   */
  data: z.ZodType<TData>;
  /** The text for one notice, from its snapshot. */
  render: (data: TData, context: NoticeRenderContext) => NoticeText;
  /**
   * Where each subject is in the admin, for a page of notices at once. A
   * subject missing from the answer no longer exists. Omitted, notices of
   * this kind have no link.
   */
  link?: (
    subjectIds: readonly string[]
  ) => Promise<ReadonlyMap<string, string>>;
  /**
   * Whether this person may see notices of this kind now. Narrows, never
   * widens: a notice is only ever shown to the person it was written for.
   * Omitted, they always may.
   */
  visible?: (userId: string) => Promise<boolean>;
  /**
   * The permission a person must hold to receive this kind and go on seeing
   * it ({@link NoticeAudience}). Omitted, the kind reaches only the people its
   * area names.
   *
   * @experimental
   */
  audience?: NoticeAudience;
  /**
   * How the kind reaches people by default. Omitted, in the app and by email,
   * an hour after the item if it is still unread.
   *
   * Each person may change the first two for themselves, in their
   * notification settings: in the app off hides the kind's items from their
   * Inbox and counts (still recorded), and email off stops its email to
   * them. The timing is shown to them in words; when the email goes is still
   * decided by the kind's writer.
   *
   * @experimental
   */
  channels?: NoticeChannels;
  /**
   * The site-wide switch the kind's area keeps over its email, where it has
   * one ({@link NoticeSiteEmail}), so a person's settings can say when the
   * site has turned it off. The area applies its own switch where it sends;
   * this only reports it. Omitted, the kind has none. A critical kind has
   * none: it always reaches the person one way.
   *
   * @experimental
   */
  siteEmail?: () => Promise<NoticeSiteEmail>;
  /**
   * How items of this kind collapse: a key from the snapshot, such as the
   * webhook's address. A person's unread or open items with one key show as
   * one row with their count. Omitted, or `null` for an item, it stands alone.
   *
   * @experimental
   */
  group?: (data: TData) => string | null;
  /**
   * What of these notices this person may be told about now, for a kind whose subject is
   * something the person reads through access rules, such as a document: by id, the snapshot to
   * show them, which may withhold part of the stored one (a title a field rule hides from them,
   * say). Asked per notice, with its snapshot, so a kind can judge what a notice names beyond
   * its subject, such as the language it is about. A notice not among them is listed with none of its snapshot's text and
   * no link, and its email is not sent: what the person may not read, a notice does not tell
   * them. A notice whose subject `link` finds gone is withheld the same way, whoever reads it:
   * there are no rules left to ask, so it fails closed, saying only {@link goneText}. Omitted,
   * every notice may be.
   */
  readable?: (
    userId: string,
    notices: readonly NoticeToJudge<TData>[]
  ) => Promise<ReadonlyMap<string, TData>>;
  /**
   * What a notice of a kind with `readable` says, in place of its snapshot, once its subject is
   * gone, such as "The document has since been deleted.". Omitted, it says only that it can no
   * longer be shown.
   */
  goneText?: string;
}

/**
 * A kind that reports what a person did: listed in "For you", read when
 * opened, and never open or fixed.
 *
 * @experimental
 */
export interface ActivityNoticeKind<TData = unknown>
  extends NoticeKindFields<TData> {
  intent: "activity";
  /** Only alerts can be critical. */
  critical?: false;
  /** Only alerts are fixed. */
  resolve?: never;
  /** Only alerts are critical, repeat quietly, or are checked on read. */
  criticalWhen?: never;
  quietRepeat?: never;
  check?: never;
}

/**
 * A kind that reports a site problem: an alert, open until fixed.
 *
 * @experimental
 */
export interface OperationalNoticeKind<TData = unknown>
  extends NoticeKindFields<TData> {
  intent: "operational";
  /**
   * Core kinds only: the Inbox button is marked while one of these is open,
   * its email goes at once, and a person cannot turn off both its channels.
   */
  critical?: boolean;
  /**
   * For a critical kind whose items are critical only some of the time:
   * whether this item is, from its snapshot, such as scheduled work that is
   * late (a warning) or has missed a release (critical). Omitted, every item
   * of a critical kind is critical. The kind stays critical in a person's
   * settings either way: it can become critical, so it always reaches them.
   */
  criticalWhen?: (data: TData) => boolean;
  /**
   * Whether a changed repeat of an open alert only updates what it says,
   * such as a count that moved while the problem stays the same: the item's
   * text is rewritten in place, and it keeps its read state and its place.
   * Asked with the snapshot standing and the one reported. Omitted, or
   * answering false, a changed repeat reports the problem anew: back on top,
   * unread again.
   */
  quietRepeat?: (standing: TData, next: TData) => boolean;
  /**
   * Work out whether the kind's problem stands now and record or fix its
   * alerts accordingly: asked before a person's alerts are read, for a
   * problem that is only ever found by reading, such as a runner that has
   * stopped and so cannot report itself. It records for the kind's whole
   * audience, never only for the reader, and may answer from a recent check
   * rather than read again. A check that throws is logged, and the read goes
   * on with the alerts as they stand.
   */
  check?: () => Promise<void>;
  /**
   * Of these subjects with open alerts, the ones whose problem is over now,
   * a subject that no longer exists included: asked when a person's open
   * alerts are read, so an alert closes when its subject was fixed by a path
   * that did not say so. When it cannot tell (its store is not reachable),
   * it reports none, and the alerts stay open. Omitted, an alert closes when
   * its area resolves it, or when its `link` finds the subject gone.
   */
  resolve?: (subjectIds: readonly string[]) => Promise<ReadonlySet<string>>;
}

/**
 * A kind of notice.
 *
 * @typeParam TData - The snapshot each notice of this kind stores.
 */
export type NoticeKind<TData = unknown> =
  | ActivityNoticeKind<TData>
  | OperationalNoticeKind<TData>;

/**
 * Whether a kind is critical: an alert its area marks so. The one answer the
 * stored notice's flag and a person's settings rules both read.
 */
export function isCriticalKind<TData>(kind: NoticeKind<TData>): boolean {
  return kind.intent === "operational" && kind.critical === true;
}

/**
 * Whether one item is critical: an item of a critical kind, unless the kind
 * says this one is not ({@link OperationalNoticeKind.criticalWhen}). The one
 * answer the stored notice's flag is written from.
 */
export function isCriticalItem<TData>(
  kind: NoticeKind<TData>,
  data: TData
): boolean {
  if (kind.intent !== "operational" || kind.critical !== true) return false;
  return kind.criticalWhen === undefined || kind.criticalWhen(data);
}

/**
 * A kind's key: the owning feature, a dot, then the kind's own name, in
 * lowercase. The namespace is what keeps two features from claiming one key.
 */
const KIND_KEY = /^[a-z][a-z0-9-]*\.[a-z][a-z0-9-.]*$/;

/** The longest kind key or subject type: the width of their MySQL columns. */
export const NOTICE_NAME_MAX = 64;

/** The longest subject id or occurrence: the width of their MySQL columns. */
export const NOTICE_REFERENCE_MAX = 191;

/**
 * Declare a kind, with its data type inferred from its schema.
 *
 * Returns the kind as given, for the types: `record()` reads `TData` off it,
 * and `resolve()` takes only an alert's kind. What the types say is checked
 * again here, for a declaration cast past them: the key's shape, an intent
 * that exists, and `critical` and `resolve` on alerts alone.
 */
export function defineNoticeKind<TData>(
  kind: ActivityNoticeKind<TData>
): ActivityNoticeKind<TData>;
export function defineNoticeKind<TData>(
  kind: OperationalNoticeKind<TData>
): OperationalNoticeKind<TData>;
export function defineNoticeKind<TData>(
  kind: NoticeKind<TData>
): NoticeKind<TData>;
export function defineNoticeKind<TData>(
  kind: NoticeKind<TData>
): NoticeKind<TData> {
  // Bounded as well as shaped: the key and subject type are stored in columns
  // of NOTICE_NAME_MAX characters on MySQL, and are refused here on every
  // dialect so one cannot store what another truncates.
  if (
    !KIND_KEY.test(kind.key) ||
    kind.key.length > NOTICE_NAME_MAX ||
    kind.subjectType.length > NOTICE_NAME_MAX
  ) {
    throw NextlyError.internal({
      logContext: {
        detail: `Notice kind key "${kind.key}" must be "<feature>.<name>" in lowercase, such as "releases.stopped", and it and its subject type at most ${NOTICE_NAME_MAX} characters.`,
        reason: "invalid-notice-kind-key",
        key: kind.key,
      },
    });
  }
  const problem = declarationProblem(kind);
  if (problem !== null) {
    throw NextlyError.internal({
      logContext: {
        detail: `Notice kind "${kind.key}": ${problem}`,
        reason: "invalid-notice-kind",
        key: kind.key,
      },
    });
  }
  return kind;
}

/**
 * What is wrong with a kind's declaration beyond its key, or `null`. Read off
 * the value rather than the type, since a value can be cast past the type.
 */
function declarationProblem<TData>(kind: NoticeKind<TData>): string | null {
  const intent: unknown = kind.intent;
  if (!NOTICE_INTENTS.some(each => each === intent)) {
    return `its intent must be one of ${NOTICE_INTENTS.join(", ")}.`;
  }
  if (typeof kind.label !== "string" || kind.label.trim() === "") {
    return "it must have a label, the name people choose it by.";
  }
  const critical: unknown = kind.critical;
  if (critical !== undefined && typeof critical !== "boolean") {
    return "critical must be true or false.";
  }
  // A site switch over a critical alert's email could leave it no way to
  // reach a person who turned In the app off, so a critical kind has none.
  if (critical === true && kind.siteEmail !== undefined) {
    return "a critical alert always reaches people, so it has no site email switch.";
  }
  return emailRuleProblem(kind) ?? alertOnlyProblem(kind, intent, critical);
}

/** What is wrong with a kind's email that always goes, or `null`. */
function emailRuleProblem<TData>(kind: NoticeKind<TData>): string | null {
  const always = kind.channels?.email === "always";
  const reason = kind.channels?.emailAlwaysReason;
  if (reason !== undefined && !always) {
    return "only a kind whose email always goes says why it does.";
  }
  if (always && reason === undefined) {
    return "a kind whose email always goes must say why, in emailAlwaysReason.";
  }
  return null;
}

/**
 * What is wrong with the fields only an alert may have, or `null`: being
 * critical, fixed, critical for some items, repeating quietly, or checked.
 */
function alertOnlyProblem<TData>(
  kind: NoticeKind<TData>,
  intent: unknown,
  critical: unknown
): string | null {
  // Read as values: an activity kind's type has none of these.
  const alertOnly: {
    resolve?: unknown;
    criticalWhen?: unknown;
    quietRepeat?: unknown;
    check?: unknown;
  } = kind;
  if (intent !== "operational") {
    if (critical === true) return "only an alert can be critical.";
    if (alertOnly.resolve !== undefined) {
      return "only an alert is fixed, so only an operational kind has resolve.";
    }
    const field = (["criticalWhen", "quietRepeat", "check"] as const).find(
      each => alertOnly[each] !== undefined
    );
    if (field !== undefined) return `only an alert has ${field}.`;
  }
  if (alertOnly.criticalWhen !== undefined && critical !== true) {
    return "criticalWhen says which items of a critical kind are critical, so the kind must be critical.";
  }
  return null;
}

const kinds = new Map<string, NoticeKind<unknown>>();

/**
 * Make a kind known, so notices of it can be written and shown.
 *
 * Registering a key again REPLACES it, so a development reload that re-runs
 * every registration does not fail; two features cannot collide on one key
 * because each key is namespaced by its feature. A kind registered with a
 * different subject under an existing key is refused: that is two features
 * claiming one key, not a reload.
 */
export function registerNoticeKind<TData>(kind: NoticeKind<TData>): void {
  defineNoticeKind(kind);
  const existing = kinds.get(kind.key);
  if (existing !== undefined && existing.subjectType !== kind.subjectType) {
    throw NextlyError.internal({
      logContext: {
        detail: `Notice kind "${kind.key}" is already registered about "${existing.subjectType}", not "${kind.subjectType}".`,
        reason: "notice-kind-key-taken",
        key: kind.key,
      },
    });
  }
  kinds.set(kind.key, kind as NoticeKind<unknown>);
}

/** The registered kind with this key, if any. */
export function registeredNoticeKind(
  key: string
): NoticeKind<unknown> | undefined {
  return kinds.get(key);
}

/** Every registered kind. */
export function registeredNoticeKinds(): NoticeKind<unknown>[] {
  return [...kinds.values()];
}

/** Forget every kind. For tests only. */
export function clearNoticeKindsForTests(): void {
  kinds.clear();
}
