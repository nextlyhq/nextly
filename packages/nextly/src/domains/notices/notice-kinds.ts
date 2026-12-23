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
import type { WidgetScope } from "../widgets/widget-scope";

/**
 * How long one check of an alert kind answers for, in ms: the Inbox asks a
 * kind's `check` again only once this has passed since its last check ended.
 * The problems a check finds are minutes in the making (scheduled work is
 * late after 15, a failing webhook is switched off after hours), so half a
 * minute changes when an alert opens by little, and spares each screen of
 * the admin the checks' reads on most loads.
 */
export const ALERT_CHECK_FRESH_MS: number = 30_000;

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
 * When a kind's email goes: at once (`immediate`, only where nobody can turn
 * it off: a critical alert's, or one whose email always goes), an hour after
 * the item if it is still unread (`ifUnread`), or in an `hourly` or `daily`
 * summary.
 *
 * @experimental
 */
export type NoticeEmailTiming = "immediate" | "ifUnread" | "hourly" | "daily";

/** Every timing, as the declaration check reads them. */
const NOTICE_EMAIL_TIMINGS: readonly NoticeEmailTiming[] = [
  "immediate",
  "ifUnread",
  "hourly",
  "daily",
];

/** The timings of an email a person can turn off and that is not critical: every one that waits. */
type WaitingEmailTiming = Exclude<NoticeEmailTiming, "immediate">;

/**
 * When a kind's email goes: its declared timing, "if unread after 1 hour"
 * where it declares none, or `null` for a kind that is never emailed. The one
 * answer a person's settings show and the email follows.
 *
 * @experimental
 */
export function noticeEmailTiming(kind: {
  channels?: { email?: unknown; emailTiming?: NoticeEmailTiming };
}): NoticeEmailTiming | null {
  if (kind.channels?.email === "never") return null;
  return kind.channels?.emailTiming ?? "ifUnread";
}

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
   * such as a disabled webhook's, whose missed events can expire: nobody
   * can turn its email off.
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
 * The channels of a kind that is not critical: its email goes at once only
 * when it always goes, since one a person can turn off waits to be read or
 * summed up rather than interrupting them.
 */
type WaitingNoticeChannels =
  | (Omit<NoticeChannels, "email" | "emailTiming"> & {
      email: "always";
      emailTiming?: NoticeEmailTiming;
    })
  | (Omit<NoticeChannels, "email" | "emailTiming"> & {
      email?: boolean | "never";
      emailTiming?: WaitingEmailTiming;
    });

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
   *
   * @experimental While a notice is being recorded it is also handed that
   * notice (`recording`): its subject and snapshot, so a kind whose readers
   * may see only some of its subjects can decide about the one being
   * recorded, and records nothing for a person who may not see it. Asked
   * for a list, a count, a mark or an email, it is handed none.
   */
  visible?: (
    userId: string,
    recording?: { subjectId: string; data: TData }
  ) => Promise<boolean>;
  /**
   * The permission a person must hold to receive this kind and go on seeing
   * it ({@link NoticeAudience}). Omitted, the kind reaches only the people its
   * area names.
   *
   * @experimental
   */
  audience?: NoticeAudience;
  /**
   * A second permission a person must hold, beside {@link audience}, to
   * receive the kind and go on seeing it, such as the one that opens the
   * screen its link goes to, so nobody is sent a link they can't open. Asked
   * wherever the audience is, and like it narrows, never widens. Holders are
   * found for both at once, a walk of the roles for each permission, never a
   * question per person. Only with an audience.
   *
   * @experimental
   */
  alsoHolding?: NoticeAudience;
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
   * site has turned it off. Where it reads `off`, no email of the kind goes
   * to anyone (`NoticesService.emailWanted`); an area may also hold its
   * email back where it queues it. Omitted, the kind has none. A critical
   * kind may have one: while it reads `off`, the person's In the app is held
   * on, as it is on a site that sends no email, so it still reaches them.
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
  /** Never critical, so its email goes at once only when it always goes. */
  channels?: WaitingNoticeChannels;
  /** Only alerts are fixed. */
  resolve?: never;
  /** Only alerts are critical, repeat quietly, or are checked on read. */
  criticalWhen?: never;
  quietRepeat?: never;
  check?: never;
}

/**
 * What every alert declares, critical or not: an alert is open until fixed.
 */
interface OperationalNoticeKindFields<TData> extends NoticeKindFields<TData> {
  intent: "operational";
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
   *
   * The Inbox asks a kind's check at most once per {@link ALERT_CHECK_FRESH_MS}
   * on each install, and reads in between take the alerts as the last check
   * left them: a problem found only by reading is seen within that time,
   * rather than costing every screen of the admin its reads. `read` is the
   * kind's own view of the work one read of the Inbox shares, handed to its
   * `resolve` too, so the two can read their store once between them; no
   * other kind sees it.
   */
  check?: (read?: WidgetScope) => Promise<void>;
  /**
   * Of these subjects with open alerts, the ones whose problem is over now,
   * a subject that no longer exists included: asked when a person's open
   * alerts are read, so an alert closes when its subject was fixed by a path
   * that did not say so. When it cannot tell (its store is not reachable),
   * it reports none, and the alerts stay open. Omitted, an alert closes when
   * its area resolves it, or when its `link` finds the subject gone.
   *
   * `read` is the kind's own view of the same read's shared work, the one its
   * `check` was handed. The open
   * alerts' write times are read after the check and before this, so an
   * answer the check found is only safe to reuse when it keeps alerts open:
   * one saying "fixed" may be older than an alert written since.
   */
  resolve?: (
    subjectIds: readonly string[],
    read?: WidgetScope
  ) => Promise<ReadonlySet<string>>;
}

/**
 * A critical alert, core's kinds only: the Inbox button is marked while one
 * is open, a person cannot turn off both its channels, and its email may go
 * at once.
 *
 * @experimental
 */
export interface CriticalOperationalNoticeKind<TData = unknown>
  extends OperationalNoticeKindFields<TData> {
  critical: true;
  channels?: NoticeChannels;
}

/**
 * An alert that is not critical: its email goes at once only when it always
 * goes, since a person can turn it off.
 *
 * @experimental
 */
export interface WarningOperationalNoticeKind<TData = unknown>
  extends OperationalNoticeKindFields<TData> {
  critical?: false;
  channels?: WaitingNoticeChannels;
}

/**
 * A kind that reports a site problem: an alert, open until fixed, critical
 * or not.
 *
 * @experimental
 */
export type OperationalNoticeKind<TData = unknown> =
  | CriticalOperationalNoticeKind<TData>
  | WarningOperationalNoticeKind<TData>;

/**
 * A kind of notice.
 *
 * @typeParam TData - The snapshot each notice of this kind stores.
 */
export type NoticeKind<TData = unknown> =
  | ActivityNoticeKind<TData>
  | OperationalNoticeKind<TData>;

/** What a plugin's kind declares, whatever its intent. */
interface PluginNoticeKindFields<TData>
  extends Omit<
    NoticeKindFields<TData>,
    "audience" | "alsoHolding" | "channels" | "siteEmail"
  > {
  /**
   * The permission a person must hold to receive the kind. Required of a
   * plugin's kind, so no item of a plugin's reaches someone without it.
   */
  audience: NoticeAudience;
  /** One permission is all a plugin's kind names. */
  alsoHolding?: never;
  /** Only core's alerts can be critical: one can't be turned off. */
  critical?: never;
  /**
   * As core's kinds' ({@link NoticeChannels}), with one email timing: core
   * sends a plugin's item an hour after it if it is still unread.
   */
  channels?: PluginNoticeChannels;
  /**
   * Core's areas report a site switch they apply where they send. Core sends
   * a plugin's item itself, and keeps no such switch for a plugin, so a
   * plugin's kind has none to report.
   */
  siteEmail?: never;
  /**
   * Core's alerts alone run a check before a person's alerts are read, rewrite
   * a repeat in place, or say which items are critical: each acts on what
   * every person sees, so a plugin's kind has none of them.
   */
  check?: never;
  quietRepeat?: never;
  criticalWhen?: never;
}

/** How a plugin's kind reaches people by default. @experimental */
interface PluginNoticeChannels
  extends Omit<NoticeChannels, "email" | "emailAlwaysReason" | "emailTiming"> {
  /**
   * Whether its email goes by default, or `"never"`. Never `"always"`: an
   * email nobody can turn off is core's alone, like a critical alert, so a
   * person can always turn a plugin's email off.
   */
  email?: boolean | "never";
  emailAlwaysReason?: never;
  emailTiming?: "ifUnread";
}

/**
 * A plugin's kind that reports what a person did, addressed to the people
 * the plugin names who hold its audience: listed in "For you".
 *
 * @experimental
 */
export interface PluginActivityNoticeKind<TData = unknown>
  extends PluginNoticeKindFields<TData> {
  intent: "activity";
  /** Only alerts are fixed. */
  resolve?: never;
}

/**
 * A plugin's kind that reports a problem: an alert, addressed to everyone who
 * holds its audience and open until fixed.
 *
 * @experimental
 */
export interface PluginOperationalNoticeKind<TData = unknown>
  extends PluginNoticeKindFields<TData> {
  intent: "operational";
  /** As an alert of core's ({@link OperationalNoticeKind}). */
  resolve?: OperationalNoticeKind<TData>["resolve"];
}

/**
 * A kind a plugin declares in `contributes.notices`: the declaration core's
 * kinds use, with an audience always and never critical.
 *
 * @experimental
 */
export type PluginNoticeKindDeclaration<TData = unknown> =
  | PluginActivityNoticeKind<TData>
  | PluginOperationalNoticeKind<TData>;

/**
 * Any plugin's kind, whatever its snapshot, as `contributes.notices` lists
 * them. Its `render` is a method, which TypeScript compares both ways, so a
 * kind typed for its own snapshot fits the list without a cast; only core
 * renders a listed kind, with the snapshot its schema read.
 *
 * @experimental
 */
export interface AnyPluginNoticeKind {
  key: string;
  intent: NoticeIntent;
  label: string;
  subjectType: string;
  audience: NoticeAudience;
  alsoHolding?: never;
  critical?: never;
  channels?: PluginNoticeChannels;
  siteEmail?: never;
  check?: never;
  quietRepeat?: never;
  criticalWhen?: never;
  data: z.ZodType<unknown>;
  render(data: unknown, context: NoticeRenderContext): NoticeText;
}

/**
 * Declare a plugin's kind: the same checks as {@link defineNoticeKind}, typed
 * for what a plugin may declare. The plugin SDK exports it as
 * `defineNoticeKind`.
 *
 * @experimental
 */
export function definePluginNoticeKind<TData>(
  kind: PluginActivityNoticeKind<TData>
): PluginActivityNoticeKind<TData>;
export function definePluginNoticeKind<TData>(
  kind: PluginOperationalNoticeKind<TData>
): PluginOperationalNoticeKind<TData>;
export function definePluginNoticeKind<TData>(
  kind: PluginNoticeKindDeclaration<TData>
): PluginNoticeKindDeclaration<TData> {
  defineNoticeKind<TData>(kind);
  return kind;
}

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
// A critical alert keeps its own type, so a copy of it may still send at once.
export function defineNoticeKind<TData>(
  kind: CriticalOperationalNoticeKind<TData>
): CriticalOperationalNoticeKind<TData>;
export function defineNoticeKind<TData>(
  kind: OperationalNoticeKind<TData>
): OperationalNoticeKind<TData>;
export function defineNoticeKind<TData>(
  kind: NoticeKind<TData>
): NoticeKind<TData>;
export function defineNoticeKind<TData>(
  kind: NoticeKind<TData>
): NoticeKind<TData> {
  const problem = noticeKindProblem(kind);
  if (problem !== null) {
    throw NextlyError.internal({
      logContext: {
        detail: `Notice kind "${String(kind.key)}": ${problem.detail}`,
        reason: problem.reason,
        key: kind.key,
      },
    });
  }
  return kind;
}

/**
 * A declaration as its checks read it: each field as a value, since one can
 * be cast past its type. Every kind, core's or a plugin's, is one.
 */
interface DeclaredShape {
  key: unknown;
  subjectType: unknown;
  intent: unknown;
  label: unknown;
  critical?: unknown;
  siteEmail?: unknown;
  resolve?: unknown;
  channels?: {
    email?: unknown;
    emailAlwaysReason?: unknown;
    emailTiming?: unknown;
  };
  criticalWhen?: unknown;
  quietRepeat?: unknown;
  check?: unknown;
}

/** What is wrong with a kind's declaration, and the reason it is logged under. */
interface NoticeKindProblem {
  reason: "invalid-notice-kind-key" | "invalid-notice-kind";
  detail: string;
}

/**
 * What is wrong with a kind's declaration, or `null`: the one answer
 * `defineNoticeKind` throws on and a plugin's startup check names the plugin
 * with. Read off the value rather than the type, since a value can be cast
 * past the type.
 */
export function noticeKindProblem(
  kind: DeclaredShape
): NoticeKindProblem | null {
  // Bounded as well as shaped: the key and subject type are stored in columns
  // of NOTICE_NAME_MAX characters on MySQL, and are refused here on every
  // dialect so one cannot store what another truncates.
  const key: unknown = kind.key;
  const subjectType: unknown = kind.subjectType;
  if (
    typeof key !== "string" ||
    typeof subjectType !== "string" ||
    !KIND_KEY.test(key) ||
    key.length > NOTICE_NAME_MAX ||
    subjectType.length > NOTICE_NAME_MAX
  ) {
    return {
      reason: "invalid-notice-kind-key",
      detail: `its key must be "<feature>.<name>" in lowercase, such as "releases.stopped", and it and its subject type at most ${NOTICE_NAME_MAX} characters.`,
    };
  }
  const problem = declarationProblem(kind);
  return problem === null
    ? null
    : { reason: "invalid-notice-kind", detail: problem };
}

/**
 * What is wrong with a kind's declaration beyond its key, or `null`. Read off
 * the value rather than the type, since a value can be cast past the type.
 */
function declarationProblem(kind: DeclaredShape): string | null {
  const intent: unknown = kind.intent;
  const critical: unknown = kind.critical;
  return (
    basicsProblem(kind, intent, critical) ??
    emailRuleProblem(kind) ??
    emailTimingProblem(kind, critical) ??
    alertOnlyProblem(kind, intent, critical)
  );
}

/**
 * What is wrong with a kind's intent, label, `critical` or site email switch,
 * or `null`.
 */
function basicsProblem(
  kind: DeclaredShape,
  intent: unknown,
  critical: unknown
): string | null {
  if (!NOTICE_INTENTS.some(each => each === intent)) {
    return `its intent must be one of ${NOTICE_INTENTS.join(", ")}.`;
  }
  if (typeof kind.label !== "string" || kind.label.trim() === "") {
    return "it must have a label, the name people choose it by.";
  }
  if (critical !== undefined && typeof critical !== "boolean") {
    return "critical must be true or false.";
  }
  // A critical kind may have a site switch over its email: a person's
  // settings hold its In the app on while the switch is off, as they do on a
  // site that sends no email, so it always reaches them one way.
  return null;
}

/**
 * What is wrong with a kind's email timing, or `null`: one of the four, and
 * at once only where nobody can turn the email off, a critical alert's or
 * one that always goes. Any other email waits to be read or summed up.
 */
function emailTimingProblem(
  kind: DeclaredShape,
  critical: unknown
): string | null {
  const timing: unknown = kind.channels?.emailTiming;
  if (timing === undefined) return null;
  if (!NOTICE_EMAIL_TIMINGS.some(each => each === timing)) {
    return `its email timing must be one of ${NOTICE_EMAIL_TIMINGS.join(", ")}.`;
  }
  if (
    timing === "immediate" &&
    critical !== true &&
    kind.channels?.email !== "always"
  ) {
    return "only a critical alert, or a kind whose email always goes, sends its email at once.";
  }
  return null;
}

/** What is wrong with a kind's email that always goes, or `null`. */
function emailRuleProblem(kind: DeclaredShape): string | null {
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
function alertOnlyProblem(
  kind: DeclaredShape,
  intent: unknown,
  critical: unknown
): string | null {
  if (intent !== "operational") {
    if (critical === true) return "only an alert can be critical.";
    if (kind.resolve !== undefined) {
      return "only an alert is fixed, so only an operational kind has resolve.";
    }
    const field = (["criticalWhen", "quietRepeat", "check"] as const).find(
      each => kind[each] !== undefined
    );
    if (field !== undefined) return `only an alert has ${field}.`;
  }
  if (kind.criticalWhen !== undefined && critical !== true) {
    return "criticalWhen says which items of a critical kind are critical, so the kind must be critical.";
  }
  return null;
}

/**
 * The namespaces core's own kinds are declared in: the part of a key before
 * its first dot. A plugin's kind may never use one, whatever the plugin is
 * called, so a plugin named `releases` cannot record what reads as core's
 * release alert. Listed rather than read from the registry, because plugins'
 * kinds are checked before core's areas have registered theirs; a test holds
 * every core kind to this list. The areas still to declare kinds are
 * reserved with them.
 *
 * @experimental
 */
export const CORE_NOTICE_NAMESPACES: readonly string[] = [
  "api-keys",
  // A command waiting for a person's approval (`approvals.waiting`), so a
  // plugin named `approvals` cannot record what reads as one.
  "approvals",
  "auth",
  "core",
  "document-lock",
  "email",
  "i18n",
  "jobs",
  "nextly",
  "notices",
  "plugin-events",
  "releases",
  "schema",
  "webhooks",
  "workflows",
];

/** The namespace of a kind's key: everything before its first dot. */
export function noticeNamespaceOf(key: string): string {
  const dot = key.indexOf(".");
  return dot < 0 ? key : key.slice(0, dot);
}

const kinds = new Map<string, NoticeKind<unknown>>();

/**
 * A kind a plugin declared, with the plugin that declared it, by the name it
 * booted under.
 *
 * @experimental
 */
export interface PluginNoticeKind {
  plugin: string;
  kind: AnyPluginNoticeKind;
}

/**
 * Plugins' kinds, kept apart from core's: replaced whole each time the
 * plugins are resolved, so a plugin removed or turned off takes its kinds
 * with it, and each kind keeps the plugin it belongs to.
 */
let pluginKinds = new Map<
  string,
  { plugin: string; kind: NoticeKind<unknown> }
>();

/**
 * Make the plugins' kinds known, replacing those made known before. Called
 * once the plugins' declarations are checked (`validate-notice-kinds`): there
 * is no other way for a plugin to register a kind.
 *
 * @experimental
 */
export function publishPluginNoticeKinds(
  declared: readonly PluginNoticeKind[]
): void {
  const next = new Map<string, { plugin: string; kind: NoticeKind<unknown> }>();
  for (const { plugin, kind } of declared) {
    // Checked already, so this refuses nothing a start let through; it is
    // what lets the registry hold the kind as core's own without a cast.
    if (!isNoticeKind(kind)) {
      throw NextlyError.internal({
        logContext: {
          detail: `Plugin "${plugin}" declares the Inbox kind "${kind.key}", which was published without passing its checks.`,
          reason: "plugin-notice-kind-unchecked",
          plugin,
          key: kind.key,
        },
      });
    }
    // A key is permanent once notices of it exist, and so is what they are
    // about: stored notices keep the subject type they were written with, and
    // fixing and reconciling them asks it. A reload that keeps the key and
    // changes the subject type is refused, as `registerNoticeKind` refuses it,
    // so the reload is abandoned and the kind stays as it was.
    const existing = kinds.get(kind.key) ?? pluginKinds.get(kind.key)?.kind;
    if (existing !== undefined && existing.subjectType !== kind.subjectType) {
      throw NextlyError.internal({
        logContext: {
          detail: `Plugin "${plugin}" declares the Inbox kind "${kind.key}" about "${kind.subjectType}", but it is registered about "${existing.subjectType}". Give the new subject a new key.`,
          reason: "notice-kind-key-taken",
          plugin,
          key: kind.key,
        },
      });
    }
    next.set(kind.key, { plugin, kind });
  }
  // Held while a dev reload runs (`stagePluginNoticeKinds`): installed only
  // when it commits, so a reload that is refused leaves the kinds as they were.
  if (pluginKindsStage !== null) {
    pluginKindsStage.next = next;
    return;
  }
  pluginKinds = next;
}

/** The plugins' kinds a running dev reload has read, held until it commits. */
let pluginKindsStage: {
  next?: Map<string, { plugin: string; kind: NoticeKind<unknown> }>;
} | null = null;

/**
 * Hold publication for the length of a dev reload, as webhook event types
 * and kinds of signed-in person are held.
 *
 * Reading the reloaded config publishes its plugins' kinds long before the
 * reload is accepted, and items are recorded and read while it runs. Without
 * the hold, a reload that is then refused would have removed a kind the
 * running plugins still record, or added one no plugin running has. Each
 * settles once; whichever comes second does nothing.
 *
 * @experimental
 */
export function stagePluginNoticeKinds(): {
  commit: () => void;
  abandon: () => void;
} {
  const held: {
    next?: Map<string, { plugin: string; kind: NoticeKind<unknown> }>;
  } = {};
  pluginKindsStage = held;
  let settled = false;
  const settle = (install: boolean): void => {
    if (settled) return;
    settled = true;
    if (pluginKindsStage === held) pluginKindsStage = null;
    if (install && held.next !== undefined) pluginKinds = held.next;
  };
  return { commit: () => settle(true), abandon: () => settle(false) };
}

/**
 * Where a kind comes from, as a person is shown it: the plugin that declared
 * it, by its name and the label the admin's sidebar gives it.
 *
 * @experimental
 */
export interface NoticeSource {
  plugin: string;
  label: string;
}

/**
 * The plugin a kind comes from, as the admin names it, or `null` for one of
 * core's. The label is the one the alert for a plugin's abandoned events
 * names it by (`pluginLabelOf`), loaded only for a plugin's kind: that module
 * reads the booted plugins and the route's config.
 *
 * @experimental
 */
export async function noticeKindSource(
  key: string
): Promise<NoticeSource | null> {
  const plugin = noticeKindPlugin(key);
  if (plugin === undefined) return null;
  const { pluginLabelOf } = await import(
    "../plugin-events/delivery-abandoned-notice"
  );
  return { plugin, label: pluginLabelOf(plugin) };
}

/** Whether a declaration passes every kind's checks. */
function isNoticeKind(
  kind: AnyPluginNoticeKind
): kind is AnyPluginNoticeKind & NoticeKind<unknown> {
  return noticeKindProblem(kind) === null;
}

/**
 * The plugin a registered kind belongs to, or `undefined` for one of core's
 * or a key nothing registered.
 *
 * @experimental
 */
export function noticeKindPlugin(key: string): string | undefined {
  return pluginKinds.get(key)?.plugin;
}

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
  const existing = kinds.get(kind.key) ?? pluginKinds.get(kind.key)?.kind;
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
  return kinds.get(key) ?? pluginKinds.get(key)?.kind;
}

/** Every registered kind: core's, then the plugins'. */
export function registeredNoticeKinds(): NoticeKind<unknown>[] {
  return [
    ...kinds.values(),
    ...[...pluginKinds.values()].map(entry => entry.kind),
  ];
}

/** Forget every kind, core's and the plugins'. For tests only. */
export function clearNoticeKindsForTests(): void {
  kinds.clear();
  pluginKinds = new Map();
  pluginKindsStage = null;
}
