/**
 * Who acted, in words, with who stood behind them: "Claude Code, for Sara
 * Malik, approved on phone", "Sara Malik, on their own machine",
 * "Deployment (Vercel build, commit 3f2a1c9)".
 *
 * The one wording for it. The Team activity card and the entry history both
 * name an actor through this, so the two never say the same row two ways.
 * Pure, so every phrasing is tested once.
 *
 * @module components/features/versions/history-story-attribution
 */

/**
 * What a row says stood behind its actor, as the server sends it. Every part
 * is optional: an older server sends none, and a row nothing stood behind
 * sends nulls.
 */
export interface ActorAttributionWords {
  /** The agent that acted for the actor ("Claude Code"). */
  agentName?: string | null;
  /** How the call arrived: `local`, `command`, `chat-app`, `rest-key` or `deploy`. */
  door?: string | null;
  /** Where an approval request was decided: `phone`, `browser` or `admin`. */
  approvedVia?: string | null;
  /**
   * What was decided there: `approved` or `refused`. Absent or null on a row
   * that does not record it, which every row written before it did not: such
   * a row reads as approved, as it always has.
   */
  approvalDecision?: string | null;
  /** The deployment's host, or the machine it ran from. */
  deploymentHost?: string | null;
  /** The commit a pipeline deployment built. */
  deploymentCommit?: string | null;
  /**
   * Whether the actor is an API key rather than a person. An agent acts FOR a
   * person but WITH a key, so the phrase joins them differently.
   */
  actorIsKey?: boolean;
}

/** Where an approval request was decided, as the sentence says it. */
const APPROVAL_PLACE_WORDS: Readonly<Record<string, string>> = {
  phone: "on phone",
  browser: "in the browser",
  admin: "in the admin",
};

/** What was decided, as the sentence says it; no decision recorded reads as approved. */
const APPROVAL_DECISION_WORDS: Readonly<Record<string, string>> = {
  approved: "approved",
  refused: "refused",
};

/** The word for `key` in `words`, by the table's own keys only. */
function wordFor(
  words: Readonly<Record<string, string>>,
  key: string | null | undefined
): string | undefined {
  return key && Object.hasOwn(words, key) ? words[key] : undefined;
}

/**
 * The approval clause: "approved on phone", "refused in the admin", or nothing
 * when the row names no place, or a place or decision this build has no word
 * for, rather than calling an unknown decision an approval.
 */
export function approvalClause(
  attribution: ActorAttributionWords
): string | undefined {
  const place = wordFor(APPROVAL_PLACE_WORDS, attribution.approvedVia);
  const decision = wordFor(
    APPROVAL_DECISION_WORDS,
    attribution.approvalDecision ?? "approved"
  );
  return place && decision ? `${decision} ${place}` : undefined;
}

/**
 * The door an agent came through, as a row's quiet line names it. `local`
 * has none here: the phrase already says "on their own machine" for it, as
 * the Door filter names it, and a `deploy` row is a deployment's, not an
 * agent's.
 */
const AGENT_DOOR_WORDS: Readonly<Record<string, string>> = {
  command: "Command line",
  "chat-app": "AI app",
  "rest-key": "API key",
};

/**
 * The door an agent's row came through, in words ("Command line", "AI app",
 * "API key"), or nothing for a door that has none, or one this build has no
 * word for, rather than printing its code. Not part of the phrase: a row that
 * shows the phrase's parts apart says it beside them, so the history's
 * sentence stays as it is.
 */
export function agentDoorWord(
  door: string | null | undefined
): string | undefined {
  return wordFor(AGENT_DOOR_WORDS, door);
}

/** How many characters of a commit are shown, as hosts and git show one. */
const SHORT_COMMIT_LENGTH = 7;

/**
 * A deployment, named in place of its actor: from a pipeline, by host and
 * short commit; from a person's machine against a live site, by the machine.
 */
function deploymentName(attribution: ActorAttributionWords): string | null {
  const host = attribution.deploymentHost;
  if (!host) return null;
  if (attribution.door === "local") return `Deployment (this machine, ${host})`;
  const commit = attribution.deploymentCommit
    ? attribution.deploymentCommit.slice(0, SHORT_COMMIT_LENGTH)
    : "unknown";
  return `Deployment (${host}, commit ${commit})`;
}

/**
 * Who acted, in parts: the lead, and the clauses that follow it. The one
 * place the phrase is built; the whole phrase joins the parts with commas,
 * and a narrow row shows the lead in its sentence and the clauses beneath.
 */
export interface ActorPhraseParts {
  /**
   * Who acted: the agent, the actor, or a deployment named in the actor's
   * place.
   */
  lead: string;
  /**
   * What stood behind the lead, in order: "for <person>" (or "with <person>"
   * for a key), "on their own machine" when it ran there, then the approval
   * clause.
   */
  clauses: string[];
}

/**
 * The phrase's parts. A deployment is named in place of the actor, with the
 * approval clause when one was given (its own commas are inside its
 * parentheses); otherwise the agent, or the actor, then who the agent acted
 * for, where it ran and the approval clause.
 */
export function actorPhraseParts(
  actor: string,
  attribution: ActorAttributionWords
): ActorPhraseParts {
  const approval = approvalClause(attribution);
  const deployment = deploymentName(attribution);
  if (deployment) {
    return { lead: deployment, clauses: approval ? [approval] : [] };
  }
  const clauses: string[] = [];
  if (attribution.agentName) {
    clauses.push(`${attribution.actorIsKey ? "with" : "for"} ${actor}`);
  }
  // The words the Door filter offers this door with, so a reader who sees
  // them on a row finds the row by choosing them.
  if (attribution.door === "local") clauses.push("on their own machine");
  if (approval) clauses.push(approval);
  return { lead: attribution.agentName || actor, clauses };
}

/** The phrase, and whether it added clauses to the actor's own name. */
function phraseOf(
  actor: string,
  attribution: ActorAttributionWords
): { text: string; clauses: boolean } {
  const parts = actorPhraseParts(actor, attribution);
  return {
    text: [parts.lead, ...parts.clauses].join(", "),
    clauses: parts.clauses.length > 0,
  };
}

/**
 * Who acted, as one phrase: the actor, or the agent for the person (with the
 * key), then "on their own machine" when it ran there, then where an
 * approval was given. A deployment is named in place of the actor. A door or
 * a place this build has no words for says nothing rather than printing its
 * code.
 *
 * @param actor - The actor's name as the reader already shows it, a deleted
 *   person's label included.
 */
export function attributedActorName(
  actor: string,
  attribution: ActorAttributionWords
): string {
  return phraseOf(actor, attribution).text;
}

/**
 * The same phrase as the subject of a sentence: closed with a comma when it
 * added clauses ("Claude Code, for Ana, approved on phone, saved Doc 1"), so
 * the verb reads as the actor's and not the last clause's. A name the phrase
 * left as it was is left alone, its own commas included ("Malik, Sara saved
 * Doc 1").
 */
export function actorSubject(
  actor: string,
  attribution: ActorAttributionWords
): string {
  const { text, clauses } = phraseOf(actor, attribution);
  return clauses ? `${text},` : text;
}
