/**
 * The words the history list says: who did something, to which parts, which
 * fields changed, and what retention keeps.
 *
 * Pure, so the phrasing is tested once and every row says it the same way.
 *
 * @module components/features/versions/history-story-text
 */

import {
  displayCalendarDay,
  displayTimezone,
  parseDateInput,
} from "@admin/lib/dates/format";
import type {
  DocumentEvent,
  HistoryActorKind,
  VersionMeta,
} from "@admin/services/versionApi";

import { REMOVAL_EVENT, SHARED_PART } from "./history-story";
import { attributedActorName } from "./history-story-attribution";
import { versionAuthorLabel } from "./version-author";

/** A field as a comparison reports it, as much as its label needs. */
interface ReportedField {
  name: string;
  label?: string;
  kind?: string;
  reason?: string;
}

/**
 * Whether a reported field is one an editor writes. A column the system keeps
 * on every document (when it was first published, say) comes back as an
 * unknown field with the reason `system`, and is nothing an editor changed.
 */
function isAuthoredField(field: ReportedField): boolean {
  return !(field.kind === "unknown" && field.reason === "system");
}

/**
 * The labels of the fields an editor changed, in the order the comparison
 * gives them: the system's own columns left out.
 */
export function fieldLabels(fields: readonly ReportedField[]): string[] {
  return fields.filter(isAuthoredField).map(field => field.label || field.name);
}

/** How many field names a summary lists before counting the rest. */
const NAMED_FIELDS = 2;

/** Who or what made something, and its kind when one was recorded. */
export interface StoryActor {
  kind: HistoryActorKind | null;
  name: string;
}

/** A version's author, as the list names it. */
export function versionActor(
  version: Pick<VersionMeta, "author" | "createdBy">
): StoryActor {
  return {
    kind: version.author?.kind ?? null,
    name: versionAuthorLabel(version),
  };
}

/**
 * An event's actor, as the list names it, with the agent that acted for them
 * when one did: "Claude Code, for Sara Malik", or with a key "Cursor, with
 * Deploy key". The agent's name outlives the person's, so an event whose
 * person is no longer named still says an agent made it.
 */
export function eventActor(event: DocumentEvent): StoryActor {
  if (event.actorAgentName) {
    return {
      kind: event.actorKind,
      name: attributedActorName(event.actorName || "someone not recorded", {
        agentName: event.actorAgentName,
        actorIsKey: event.actorKind === "apiKey",
      }),
    };
  }
  if (event.actorName) return { kind: event.actorKind, name: event.actorName };
  return {
    kind: event.actorKind,
    name: event.actorKind === "system" ? "System" : "Not recorded",
  };
}

/**
 * The release that made an event, as a document's history shows it: its id
 * and the name recorded with the event, whether that name may link to the
 * release, and the line saying who started its run.
 */
export interface EventRelease {
  id: string;
  name: string;
  /** False once the release is deleted, or for a reader who may not read releases. */
  link: boolean;
  /** "Scheduled by Ali Hassan" or "Published now by Dev User"; null when not shown. */
  startedBy: string | null;
}

/** The `release` the history read adds beside a release's event, checked. */
function releaseViewOf(
  event: DocumentEvent
): { link: boolean; startedBy: { how: string; name: unknown } | null } | null {
  const view: unknown = (event as { release?: unknown }).release;
  if (typeof view !== "object" || view === null) return null;
  const { link, startedBy } = view as { link?: unknown; startedBy?: unknown };
  const started =
    typeof startedBy === "object" &&
    startedBy !== null &&
    typeof (startedBy as { how?: unknown }).how === "string"
      ? (startedBy as { how: string; name: unknown })
      : null;
  return { link: link === true, startedBy: started };
}

/** Who started a release's run, in words. */
function startedByText(started: { how: string; name: unknown }): string {
  const lead = started.how === "publish-now" ? "Published now" : "Scheduled";
  return typeof started.name === "string" && started.name.length > 0
    ? `${lead} by ${started.name}`
    : lead;
}

/**
 * The release an event names as its actor, or null when no release made it.
 * A server that sends nothing beside the event gives a name without a link
 * and without the line under it.
 */
export function eventRelease(event: DocumentEvent): EventRelease | null {
  if (event.actorKind !== "release" || event.actorId === null) return null;
  const view = releaseViewOf(event);
  return {
    id: event.actorId,
    name: event.actorName || "Not recorded",
    link: view?.link ?? false,
    startedBy: view?.startedBy ? startedByText(view.startedBy) : null,
  };
}

/**
 * The parts something applied to, in words: "English, Spanish and shared
 * fields". `languageName` names a language code.
 */
export function partsText(
  parts: readonly string[],
  languageName: (code: string) => string
): string {
  const names = [
    ...parts.filter(p => p !== SHARED_PART).map(languageName),
    ...(parts.includes(SHARED_PART) ? ["shared fields"] : []),
  ];
  if (names.length === 0) return "";
  const text =
    names.length === 1
      ? names[0]
      : `${names.slice(0, -1).join(", ")} and ${names[names.length - 1]}`;
  return text.charAt(0).toUpperCase() + text.slice(1);
}

/**
 * The fields a change touched: "Title", "Title and Body", "Title, Body and
 * Slug", and past three "Title, Body and 2 more".
 */
export function changeSummary(labels: readonly string[]): string {
  if (labels.length === 0) return "No fields changed";
  if (labels.length <= NAMED_FIELDS + 1) {
    return labels.length === 1
      ? labels[0]
      : `${labels.slice(0, -1).join(", ")} and ${labels[labels.length - 1]}`;
  }
  const rest = labels.length - NAMED_FIELDS;
  return `${labels.slice(0, NAMED_FIELDS).join(", ")} and ${rest} more`;
}

/**
 * The parts something applied to, in words, or nothing where the document has
 * no languages to tell apart.
 */
export type PartsLabel = (parts: readonly string[]) => string;

/**
 * A takeover, from the editor it displaced: "Took over from Ana". The server
 * names that editor when history is read, by name only; one it cannot name
 * (no name, or no account any more) is said to be unavailable, as an author
 * who cannot be named is, rather than guessed or left blank.
 */
function takeoverSentence(event: DocumentEvent): string {
  const from = event.payload?.fromName;
  return typeof from === "string" && from !== ""
    ? `Took over from ${from}`
    : "Took over (previous editor unavailable)";
}

/** Who or what made the changes an overwrite replaced, as words, when not a person. */
const REPLACED_KIND_WORDS: Readonly<Record<string, string>> = {
  principal: "a member",
  apiKey: "an API key",
  release: "a scheduled release",
  system: "the system",
  plugin: "a plugin",
  agent: "an agent",
};

/**
 * An overwrite, from what it replaced: "Overwrote changes by Ben". The server
 * names a person when history is read, by name only; one it cannot name, or a
 * change whose maker was never recorded, is said to be unavailable, as a
 * takeover's previous editor is. A plugin's signed-in person is a member, by
 * kind alone. An overwrite that gave no version, or the current one, replaced
 * nobody it can name, and says only that it was an overwrite.
 */
function overwriteSentence(event: DocumentEvent): string {
  const payload = event.payload ?? {};
  if (payload.given === "stale") {
    const by = replacedBy(payload);
    return by
      ? `Overwrote changes by ${by}`
      : "Overwrote changes (previous editor unavailable)";
  }
  return payload.given === "none"
    ? "Saved as an overwrite (no version given)"
    : "Saved as an overwrite";
}

/**
 * Who made the changes a stale overwrite replaced, in words: a person by the
 * name the server gave, anything else by its kind. Null when there is nobody
 * to name.
 */
function replacedBy(payload: Record<string, unknown>): string | null {
  const replaced = payload.replaced as { kind?: unknown } | null | undefined;
  const kind = typeof replaced?.kind === "string" ? replaced.kind : null;
  if (kind !== "person") return (kind && REPLACED_KIND_WORDS[kind]) || null;
  const name = payload.replacedName;
  return typeof name === "string" && name !== "" ? name : null;
}

/**
 * A field rewrite, from what it changed: "Rewrote layout on the live copy and
 * its draft". A rewrite a plugin made for a person names the plugin after
 * them ("via page-builder"); one it made on its own behalf is already the
 * plugin's row. The reason is shown as the row's note.
 */
function rewriteSentence(event: DocumentEvent): string {
  const payload = event.payload ?? {};
  const field = textOr(payload.field, "a field");
  const plugin = textOr(payload.plugin, "");
  const via = plugin === "" ? "" : ` via ${plugin}`;
  return `Rewrote ${field} ${rewrittenWhere(payload.copies)}${via}`;
}

/** A payload's text, or `fallback` where it holds none. */
function textOr(value: unknown, fallback: string): string {
  return typeof value === "string" && value !== "" ? value : fallback;
}

/**
 * Where a rewrite wrote, from the copies it names: the live copy and its
 * drafts, or its drafts only, which changed nothing a visitor sees.
 */
function rewrittenWhere(listed: unknown): string {
  const copies = Array.isArray(listed)
    ? listed.filter((copy): copy is string => typeof copy === "string")
    : [];
  const drafts = copies.filter(copy => copy.startsWith("draft")).length;
  const draftWords = drafts === 1 ? "its draft" : `${drafts} drafts`;
  if (!copies.includes("live")) return `in ${draftWords} only`;
  return drafts === 0
    ? "on the live copy"
    : `on the live copy and ${draftWords}`;
}

/** What an event that is a row of its own says happened. */
export function eventSentence(
  event: DocumentEvent,
  partsLabel: PartsLabel
): string {
  const parts = partsLabel(event.parts);
  const to = parts ? ` ${parts}` : "";
  switch (event.kind) {
    case "published":
      return `Published${to}`;
    case "unpublished":
      return `Unpublished${to}`;
    case "draft-discarded":
      return `Discarded the draft${parts ? ` of ${parts}` : ""}`;
    case "taken-over":
      return takeoverSentence(event);
    case "overwritten":
      return overwriteSentence(event);
    case "field-rewritten":
      return rewriteSentence(event);
    default: {
      // A kind a plugin registered: its name, read as words, then what it
      // applied to, set apart since the name is not a verb we can phrase.
      const words = event.kind.replace(/-/g, " ");
      const name = words.charAt(0).toUpperCase() + words.slice(1);
      return parts ? `${name} · ${parts}` : name;
    }
  }
}

/** How many versions a removal took, from its event. */
export function removedCount(event: DocumentEvent): number | null {
  if (event.kind !== REMOVAL_EVENT) return null;
  const count = event.payload?.count;
  return typeof count === "number" ? count : null;
}

/** The one line that says what retention keeps. */
export function retentionLine(maxPerDoc: number | false): string {
  if (maxPerDoc === false) return "Every version is kept.";
  return `The newest ${maxPerDoc} versions are kept, with each language's latest published version, named versions and restores.`;
}

/** A `yyyy-mm-dd` calendar day as its year, month and day numbers. */
function calendarParts(day: string | null): [number, number, number] {
  const [year, month, date] = (day ?? "").split("-").map(Number);
  return [year, month, date];
}

/**
 * A day heading: "Today", "Yesterday", or the weekday and date, with the year
 * only when it is not this one. `day` is keyed in the admin's display zone
 * (`dayOf`), so today is read in that zone too: a day the browser's own zone
 * would call today is yesterday where the panel's times say it is.
 */
export function dayHeading(day: string, now: Date = new Date()): string {
  const [year, month, date] = calendarParts(day);
  const [thisYear, thisMonth, today] = calendarParts(displayCalendarDay(now));
  // Two calendar days compared as UTC midnights, so no zone's clock change
  // makes a day 23 or 25 hours long.
  const days = Math.round(
    (Date.UTC(thisYear, thisMonth - 1, today) -
      Date.UTC(year, month - 1, date)) /
      86_400_000
  );
  if (days === 0) return "Today";
  if (days === 1) return "Yesterday";
  // A calendar date written as itself: made and read in UTC, so no zone
  // moves it to the day before or after.
  return new Date(Date.UTC(year, month - 1, date)).toLocaleDateString(
    undefined,
    {
      timeZone: "UTC",
      weekday: "short",
      day: "numeric",
      month: "short",
      ...(year === thisYear ? {} : { year: "numeric" }),
    }
  );
}

/**
 * The time of day something happened, as a row leads with it: in the admin's
 * display zone, the zone `dayOf` groups the rows by and the zone the pinned
 * "Currently published" row writes its time in.
 */
export function timeOfDay(at: string): string {
  // Read as `dayOf` reads it, so a time with no zone is the same instant in
  // both: UTC, as the server writes it.
  const when = parseDateInput(at) ?? new Date(at);
  return when.toLocaleTimeString(undefined, {
    hour: "2-digit",
    minute: "2-digit",
    timeZone: displayTimezone(),
  });
}

/**
 * When a version was saved, as the list reads it: the day and month, with
 * the year only when it is not this one, then the time ("2 Oct, 14:02"), the
 * day read in the same zone as the time.
 */
export function versionTime(at: string, now: Date = new Date()): string {
  const [year] = calendarParts(displayCalendarDay(at));
  const [thisYear] = calendarParts(displayCalendarDay(now));
  const day = (parseDateInput(at) ?? new Date(at)).toLocaleDateString(
    undefined,
    {
      day: "numeric",
      month: "short",
      timeZone: displayTimezone(),
      ...(year === thisYear ? {} : { year: "numeric" }),
    }
  );
  return `${day}, ${timeOfDay(at)}`;
}

/**
 * A version as a sentence names it, as the list does: its own name, quoted,
 * when it has one, and otherwise when it was saved. Its number only when
 * neither is known, so the number is never what leads.
 */
export function versionName(
  version: {
    versionNo: number;
    label?: string | null;
    createdAt?: string | null;
  },
  now: Date = new Date()
): string {
  if (version.label) return `“${version.label}”`;
  if (version.createdAt) return versionTime(version.createdAt, now);
  return `version ${version.versionNo}`;
}
