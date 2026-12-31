/**
 * What the held banner draws, read from the server's answer
 * (`GET /api/environment/held`) in the words `held-words.ts` keeps.
 *
 * Loaded with the banner's view (`HeldBannerView.tsx`) only once the site is
 * held, not with the shell every page shares: the words are for a state most
 * sites never enter, and `useHeldRoute` asks the server with nothing but a
 * check that the answer says held.
 *
 * @module components/features/environments/held-banner-model
 */

import { isRecord, isText } from "../dashboard/answer-guards";

import {
  askLine,
  HELD_TITLE,
  heldSentence,
  isHeldEnvironment,
  isHeldSource,
  onStampedDatabase,
  MOVED_LINE,
  parseHeldReason,
  sharedDatabaseLine,
  waitingLine,
  type HeldWaiting,
  type HeldWords,
} from "./held-words";

/** What the held banner draws. */
export interface HeldBannerModel {
  title: string;
  /** Why the site is held. */
  sentence: HeldWords;
  /** What waits, by kind. */
  waiting: string;
  /** How many things wait in all: the mark's details count them. */
  waitingTotal: number;
  /**
   * What the banner says of adopting: why this database can't be adopted, or
   * whom to ask, and where the live site moved, what that means.
   */
  notes: string[];
  /** Whether the signed-in person may adopt it: the place adopting is offered. */
  mayAdopt: boolean;
}

/** Each waiting kind the answer lists, read defensively. */
function waitingOf(value: unknown): HeldWaiting[] {
  if (!Array.isArray(value)) return [];
  return value.flatMap(item =>
    isRecord(item) &&
    typeof item.kind === "string" &&
    typeof item.count === "number" &&
    Number.isInteger(item.count) &&
    item.count >= 0
      ? [{ kind: item.kind, count: item.count, ...wordsOf(item.words) }]
      : []
  );
}

/** A declared kind's words, one and many, where the answer gives them as text. */
function wordsOf(value: unknown): { words?: { one: string; other: string } } {
  return isRecord(value) && isText(value.one) && isText(value.other)
    ? { words: { one: value.one, other: value.other } }
    : {};
}

/** How the site was started, where the answer says, read defensively. */
function runModeOf(value: unknown): "next dev" | "next start" | null {
  return value === "next dev" || value === "next start" ? value : null;
}

/** The names the answer gives to ask, read defensively. */
function namesOf(value: unknown): string[] {
  return Array.isArray(value)
    ? value.filter((name): name is string => typeof name === "string")
    : [];
}

/**
 * What the banner draws from the server's answer, or null where the site is
 * not held or the answer can't be read: an answer this admin can't read
 * draws no banner rather than a wrong one.
 */
export function heldBannerModel(answer: unknown): HeldBannerModel | null {
  if (!isRecord(answer) || answer.held !== true) return null;
  const reason = parseHeldReason(answer.reason);
  const { environment, source } = answer;
  if (
    reason === null ||
    !isHeldEnvironment(environment) ||
    !isHeldSource(source)
  ) {
    return null;
  }
  const deploy = {
    environment,
    source,
    sameDatabase: answer.sameDatabase === true,
    runMode: runModeOf(answer.runMode),
  };
  const adopt = isRecord(answer.adopt) ? answer.adopt : {};
  const mayAdopt = adopt.may === true;
  const notes: string[] = [];
  const waiting = waitingOf(answer.waiting);
  const counted = {
    waiting: waitingLine(waiting),
    waitingTotal: waiting.reduce((total, item) => total + item.count, 0),
  };
  const shared = onStampedDatabase(reason, deploy);
  if (shared) {
    // It can't be adopted at all, so nobody is offered it or told to ask.
    notes.push(sharedDatabaseLine(shared, deploy.source));
    return {
      title: HELD_TITLE,
      sentence: heldSentence(reason, deploy),
      ...counted,
      notes,
      mayAdopt: false,
    };
  }
  if (reason.kind === "another-host-project" && reason.sameDatabase) {
    notes.push(MOVED_LINE);
  }
  // A bad setting is fixed by the deploy: there is nobody to ask.
  if (!mayAdopt && reason.kind !== "unknown-environment-value") {
    notes.push(askLine(reason, deploy.environment, namesOf(adopt.ask)));
  }
  return {
    title: HELD_TITLE,
    sentence: heldSentence(reason, deploy),
    ...counted,
    notes,
    mayAdopt,
  };
}
