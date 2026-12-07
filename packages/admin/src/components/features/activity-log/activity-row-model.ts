/**
 * One Activity log row as the list and the details panel draw it: who led
 * it and what stood behind them, its sentence, the quiet line under it, its
 * avatar, and the details panel's "Who" lines.
 *
 * Who acted is split by the one phrase builder the dashboard's card and the
 * entry history use (`actorPhraseParts`), so the three never say one row
 * three ways. Agent-first: an agent's row leads with the agent, and the
 * person it acted for goes on the line under it.
 *
 * Pure.
 *
 * @module components/features/activity-log/activity-row-model
 */

import {
  actorPhraseParts,
  agentDoorWord,
} from "@admin/components/features/versions/history-story-attribution";

import { browserWords, runSummaryOf, type FactTone } from "./activity-facts";
import {
  clockTime,
  dayHeading,
  dayKeyOf,
  type DayKey,
  type SiteClock,
} from "./activity-log-time";
import type {
  ActivityLogActorKind,
  ActivityLogItem,
  ActivityLogPerson,
} from "./activity-log-types";
import {
  sentenceOf,
  sentenceText,
  type Sentence,
  type SentenceNames,
} from "./activity-sentences";

/** What a failed sign-in by nobody identified reads as, in the read's words. */
const ANONYMOUS_WORDS = "Someone (not signed in)";
/** What a row that recorded no actor reads as, in the read's words. */
const UNRECORDED_WORDS = "Unknown (not recorded)";

/** Where an approval was given, as the read's words end with it. */
const APPROVAL_SUFFIX =
  /, (?:approved|refused) (?:on phone|in the browser|in the admin)$/;

/** The avatar a row leads with. */
export type AvatarKind =
  | "person"
  | "agent"
  | "api-key"
  | "automation"
  | "release"
  | "plugin"
  | "deployment"
  | "system"
  | "anonymous"
  | "unrecorded";

/** Who acted, split for the list. */
export interface ActorView {
  /** Who led the row: the person, the agent, the key, the job. */
  lead: string;
  /** What stood behind the lead, in order: "for Sara Malik", "approved on phone". */
  clauses: string[];
  avatar: AvatarKind;
  /** A person's initials, for their avatar. */
  initials?: string;
}

/**
 * The person a row is by or for, by name and, where the read says it, id.
 *
 * Read from `actor.person` where the read sends it. Until it does, the name
 * is taken from the read's own words for the row, which name the person
 * after "for" ("Claude Code, for Sara Malik, approved on phone"), and there
 * is no id, so nothing that needs one ("Their activity") is offered.
 */
export function personOf(item: ActivityLogItem): ActivityLogPerson | undefined {
  if (item.actor.person) return item.actor.person;
  const { kind, words } = item.actor;
  if (kind === "person") {
    return words === ANONYMOUS_WORDS || words === UNRECORDED_WORDS
      ? undefined
      : { id: null, name: words };
  }
  if (kind === "agent") {
    const lead = `${item.actor.agent?.name ?? "Agent"}, for `;
    if (!words.startsWith(lead)) return undefined;
    return {
      id: null,
      name: words.slice(lead.length).replace(APPROVAL_SUFFIX, ""),
    };
  }
  if (kind === "automation") {
    const at = words.indexOf(", for ");
    return at < 0 ? undefined : { id: null, name: words.slice(at + 6) };
  }
  return undefined;
}

/** "SM" for Sara Malik. */
function initialsOf(name: string): string {
  const letters = name
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 2)
    .map(part => part[0]?.toUpperCase() ?? "");
  return letters.join("") || "?";
}

/** Who acted in `item`, split into its lead and the clauses under it. */
/** Who leads a row of one kind of actor, and what stood behind them. */
type ActorViewer = (
  item: ActivityLogItem,
  person: ActivityLogPerson | undefined
) => ActorView;

/** An actor named by the read's words alone, with nothing behind them. */
function wordsAlone(avatar: AvatarKind): ActorViewer {
  return item => ({ lead: item.actor.words, clauses: [], avatar });
}

/** "for Sara Malik", when the row names whom it stood for. */
function forClause(person: ActivityLogPerson | undefined): string[] {
  return person ? [`for ${person.name}`] : [];
}

/** A person's row, or a failed sign-in's, or a row that recorded no actor. */
const personView: ActorViewer = (item, person) => {
  const { words } = item.actor;
  if (words === ANONYMOUS_WORDS) return wordsAlone("anonymous")(item, person);
  if (words === UNRECORDED_WORDS) return wordsAlone("unrecorded")(item, person);
  const name = person?.name ?? words;
  return {
    lead: name,
    clauses: [],
    avatar: "person",
    initials: initialsOf(name),
  };
};

/** An agent's row: led by the agent, split by the one phrase builder. */
const agentView: ActorViewer = (item, person) => {
  const agent = item.actor.agent;
  const parts = actorPhraseParts(person?.name ?? "Deleted user", {
    agentName: agent?.name ?? "Agent",
    door: agent?.door ?? null,
    approvedVia: agent?.approvedVia ?? null,
    approvalDecision: agent?.decision ?? null,
    actorIsKey: item.actor.key !== undefined && person === undefined,
  });
  return { lead: parts.lead, clauses: parts.clauses, avatar: "agent" };
};

/** A deployment, led by the word and named by its host and short commit. */
const deploymentView: ActorViewer = item => {
  const host = item.actor.deployment?.host;
  const commit = item.actor.deployment?.commit;
  const where = host && commit ? `${host}, commit ${commit.slice(0, 7)}` : host;
  return {
    lead: "Deployment",
    clauses: where ? [where] : [],
    avatar: "deployment",
  };
};

/** How each kind of actor leads its row. */
const ACTOR_VIEWS: Readonly<Record<ActivityLogActorKind, ActorViewer>> = {
  person: personView,
  agent: agentView,
  automation: (item, person) => {
    const at = item.actor.words.indexOf(", for ");
    return {
      lead: at < 0 ? item.actor.words : item.actor.words.slice(0, at),
      clauses: forClause(person),
      avatar: "automation",
    };
  },
  release: item => ({
    ...wordsAlone("release")(item, undefined),
    clauses: forClause(item.actor.person),
  }),
  deployment: deploymentView,
  "api-key": wordsAlone("api-key"),
  plugin: wordsAlone("plugin"),
  system: wordsAlone("system"),
};

/** Who acted in `item`, split into its lead and the clauses under it. */
function actorViewOf(item: ActivityLogItem): ActorView {
  return ACTOR_VIEWS[item.actor.kind](item, personOf(item));
}

/** One part of a row's quiet line. */
export interface MetaPart {
  key: string;
  text: string;
  tone?: FactTone;
  /** An IP address: drawn in a monospace face. */
  mono?: boolean;
}

/** What a row view needs beyond the row. */
export interface RowContext {
  names: SentenceNames;
  clock: SiteClock;
  /** Today in the site's zone, for the day headings. */
  today: DayKey;
}

/** One row as the list draws it. */
export interface RowView {
  item: ActivityLogItem;
  actor: ActorView;
  sentence: Sentence;
  /** The whole sentence as plain words: the details' title, and the button's name. */
  plain: string;
  day: DayKey;
  dayHeading: string;
  time: string;
  /** The quiet line's parts before the Type tag. */
  meta: MetaPart[];
  /** The session an agent's row was part of, for "This session". */
  session?: string;
}

/** A failed sign-in's status word. */
function statusOf(item: ActivityLogItem): MetaPart | undefined {
  if (item.record === "security" && item.kind.id === "login-failed") {
    return { key: "status", text: "Sign-in failed", tone: "danger" };
  }
  return undefined;
}

/** Where the target lives: its collection, "Single". */
function placeOf(
  item: ActivityLogItem,
  names: SentenceNames
): string | undefined {
  const target = item.target;
  if (!target?.slug) return undefined;
  if (target.kind === "entry") return names.collection(target.slug);
  if (target.kind === "single") return "Single";
  return undefined;
}

/**
 * The quiet line, in order: what stood behind the actor, the door, a run's
 * counts, time and result, a status word, the place, and an owner's IP
 * address and browser.
 */
function metaPartsOf(
  item: ActivityLogItem,
  actor: ActorView,
  names: SentenceNames
): MetaPart[] {
  const parts: MetaPart[] = actor.clauses.map((text, index) => ({
    key: `clause-${index}`,
    text,
  }));
  const door =
    item.actor.kind === "agent"
      ? agentDoorWord(item.actor.agent?.door)
      : undefined;
  if (door) parts.push({ key: "door", text: door });
  const run = runSummaryOf(item.facts);
  if (run?.counts) parts.push({ key: "counts", text: run.counts });
  if (run?.took) parts.push({ key: "took", text: run.took });
  if (run?.outcome) {
    parts.push({
      key: "outcome",
      text: run.outcome.text,
      tone: run.outcome.tone,
    });
  }
  const status = statusOf(item);
  if (status) parts.push(status);
  const place = placeOf(item, names);
  if (place) parts.push({ key: "place", text: place });
  // An owner's alone: the read sends neither to anyone else.
  if (item.ipAddress)
    parts.push({ key: "ip", text: item.ipAddress, mono: true });
  if (item.userAgent) {
    parts.push({
      key: "browser",
      text: browserWords(item.userAgent) ?? item.userAgent,
    });
  }
  return parts;
}

/**
 * The whole sentence in plain words: "Claude Code published “Spring menu”",
 * or "Sara Malik · Roles changed" for a kind with no phrase.
 */
function plainSentence(actor: ActorView, sentence: Sentence): string {
  return `${actor.lead} ${sentenceText(sentence)}`;
}

/** `item` as the list draws it. */
export function rowViewOf(item: ActivityLogItem, context: RowContext): RowView {
  const at = new Date(item.at);
  const actor = actorViewOf(item);
  const sentence = sentenceOf(item, context.names);
  const day = dayKeyOf(at, context.clock.timeZone);
  const session =
    item.actor.kind === "agent"
      ? (item.actor.agent?.session ?? undefined)
      : undefined;
  return {
    item,
    actor,
    sentence,
    plain: plainSentence(actor, sentence),
    day,
    dayHeading: dayHeading(day, context.today),
    time: clockTime(at, context.clock),
    meta: metaPartsOf(item, actor, context.names),
    ...(session ? { session } : {}),
  };
}

/** A day's rows, under its heading. */
export interface DayGroup {
  day: DayKey;
  heading: string;
  rows: RowView[];
}

/** Rows grouped by the day they fall on in the site's zone, in list order. */
export function dayGroupsOf(rows: readonly RowView[]): DayGroup[] {
  const groups: DayGroup[] = [];
  for (const row of rows) {
    const last = groups.at(-1);
    if (last && last.day === row.day) last.rows.push(row);
    else groups.push({ day: row.day, heading: row.dayHeading, rows: [row] });
  }
  return groups;
}

/**
 * The details button's name: the sentence and when, "Details: Sara Malik
 * signed in, today at 09:31".
 */
export function detailsLabel(row: RowView): string {
  const heading = row.dayHeading;
  const day = heading.startsWith("Today")
    ? "today"
    : heading.startsWith("Yesterday")
      ? "yesterday"
      : heading;
  return `Details: ${row.plain}, ${day} at ${row.time}`;
}

/** "One agent session" chip's words for a session: "Claude Code for Sara Malik". */
export function sessionWords(row: RowView): string {
  const person = personOf(row.item);
  return person ? `${row.actor.lead} for ${person.name}` : row.actor.lead;
}
