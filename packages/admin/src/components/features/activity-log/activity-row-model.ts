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
  approvalClause,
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
  targetSlugOf,
  type SentenceNames,
} from "./activity-sentences";

/** What the read's words say for a person who is gone, as the agents' phrase builder says it. */
const DELETED_USER = "Deleted user";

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
}

/** Who leads a row of one kind of actor, and what stood behind them. */
type ActorViewer = (item: ActivityLogItem) => ActorView;

/** An actor named by the read's words alone, with nothing behind them. */
function wordsAlone(avatar: AvatarKind): ActorViewer {
  return item => ({ lead: item.actor.words, clauses: [], avatar });
}

/** "for Sara Malik", when the row names whom it stood for. */
function forClause(person: ActivityLogPerson | undefined): string[] {
  return person ? [`for ${person.name}`] : [];
}

/** A person's row: by the name the read gives them, else its words. */
const personView: ActorViewer = item => ({
  lead: item.actor.person?.name ?? item.actor.words,
  clauses: [],
  avatar: "person",
});

/** Whom an agent's row stood for, and whether that is the key it acted with. */
interface AgentPrincipal {
  name: string;
  isKey: boolean;
}

/**
 * The part of an agent's words after "for": "<agent>, for <whom>" and the
 * approval, as the read words it. Undefined where the words aren't in that
 * form, so nothing is guessed from them.
 */
function forPartOfWords(item: ActivityLogItem): string | undefined {
  const { words, agent } = item.actor;
  const head = `${agent?.name ?? "Agent"}, for `;
  const approval = approvalClause({
    approvedVia: agent?.approvedVia ?? null,
    approvalDecision: agent?.decision ?? null,
  });
  const tail = approval ? `, ${approval}` : "";
  if (!words.startsWith(head) || !words.endsWith(tail)) return undefined;
  const whom = words.slice(head.length, words.length - tail.length);
  return whom === "" ? undefined : whom;
}

/**
 * Whom an agent's row stood for: the person the read names; else the API key
 * it acted with, where the read sends it; else what the read's own words say
 * after "for" (a key whose maker has no name reads "API key <name>" there).
 * An absent person is never taken for a deleted one: only the words say so.
 */
export function agentPrincipalOf(
  item: ActivityLogItem
): AgentPrincipal | undefined {
  const { person, key } = item.actor;
  if (person) return { name: person.name, isKey: false };
  if (key) {
    const name = key.name === null ? "Deleted API key" : `API key ${key.name}`;
    return { name, isKey: true };
  }
  const said = forPartOfWords(item);
  return said === undefined ? undefined : { name: said, isKey: false };
}

/**
 * An agent's row: led by the agent, split by the one phrase builder. Where
 * the row names no one it stood for, its words are drawn whole.
 */
const agentView: ActorViewer = item => {
  const { agent } = item.actor;
  const principal = agentPrincipalOf(item);
  if (!principal) return wordsAlone("agent")(item);
  const parts = actorPhraseParts(principal.name, {
    agentName: agent?.name ?? "Agent",
    door: agent?.door ?? null,
    approvedVia: agent?.approvedVia ?? null,
    approvalDecision: agent?.decision ?? null,
    actorIsKey: principal.isKey,
  });
  return { lead: parts.lead, clauses: parts.clauses, avatar: "agent" };
};

/**
 * An automation's row: led by the automation, and the person it runs as on
 * the line under it. The read's words end with ", for <that person>", the
 * name it sends as `person`, or "Deleted user" once they are gone; the lead
 * is what comes before that ending, so a name holding ", for " is kept whole.
 */
const automationView: ActorViewer = item => {
  const { words, person } = item.actor;
  const name = person?.name ?? DELETED_USER;
  const ending = `, for ${name}`;
  return words.endsWith(ending)
    ? {
        lead: words.slice(0, -ending.length),
        clauses: [`for ${name}`],
        avatar: "automation",
      }
    : { lead: words, clauses: [], avatar: "automation" };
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
  automation: automationView,
  release: item => ({
    ...wordsAlone("release")(item),
    clauses: forClause(item.actor.person),
  }),
  deployment: deploymentView,
  "api-key": wordsAlone("api-key"),
  plugin: wordsAlone("plugin"),
  system: wordsAlone("system"),
};

/**
 * Who acted in `item`, split into its lead and the clauses under it. A row
 * that names nobody, a failed sign-in by someone not signed in or a row that
 * recorded no actor, says so in the read's words, by its variant.
 */
function actorViewOf(item: ActivityLogItem): ActorView {
  const { variant } = item.actor;
  if (variant !== "named") return wordsAlone(variant)(item);
  return ACTOR_VIEWS[item.actor.kind](item);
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
  const slug = targetSlugOf(target);
  if (!target || !slug) return undefined;
  if (target.kind === "entry") return names.collection(slug);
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
 * The whole sentence in plain words: "Docs Agent published “Spring menu”",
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

/** "One agent session" chip's words for a session: "Docs Agent for Sara Malik". */
export function sessionWords(row: RowView): string {
  const person = row.item.actor.person;
  return person ? `${row.actor.lead} for ${person.name}` : row.actor.lead;
}
