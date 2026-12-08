/**
 * The six Types every kind of activity and security row belongs to, what a
 * kind declares about itself, and the rule that keeps a row to the facts its
 * kind declares.
 *
 * A Type is not stored on a row. Each kind declares its Type, a plain-words
 * label and the facts (metadata keys) its rows may carry, once, where the kind
 * is declared: core's security kinds in `security-kinds.ts`, the settings
 * namespaces in `settings-activity-namespaces.ts`, content rows in
 * `record-activity.ts`, and a plugin's kinds in its own `contributes.audit`.
 * A row's Type is worked out when it is read, so a kind moved to another Type
 * moves its old rows with it, and no backfill is ever needed.
 *
 * @module domains/audit/activity-types
 */
import { getNextlyLogger } from "../../observability/logger";

import { holdsKnownCredential } from "./attribution";

/**
 * The six Types, by the id a filter and a plugin's declaration name them by.
 * In the order a reader is shown them.
 */
export const ACTIVITY_TYPES = [
  "content",
  "settings",
  "people",
  "security",
  "agents",
  "data",
] as const;

/** One of the six Types. */
export type ActivityType = (typeof ACTIVITY_TYPES)[number];

/** Each Type as a reader is shown it. */
export const ACTIVITY_TYPE_LABELS: Readonly<Record<ActivityType, string>> =
  Object.freeze({
    content: "Content",
    settings: "Settings",
    people: "People and access",
    security: "Sign-ins and security",
    agents: "Agents and AI access",
    data: "Data and system",
  });

/** Whether `value` is one of the six Types' ids. */
export function isActivityType(value: unknown): value is ActivityType {
  return (ACTIVITY_TYPES as readonly unknown[]).includes(value);
}

/** What a kind of row says about itself, where the kind is declared. */
export interface ActivityKindDeclaration {
  /** The Type its rows are filed under. */
  type: ActivityType;
  /** What the kind is, in plain words: "Role given", "Email providers". */
  label: string;
  /**
   * The metadata keys its rows may carry: names, ids, counts and short facts,
   * never a value, content or a secret. Any other key is dropped when the row
   * is written ({@link keepDeclaredFacts}).
   */
  facts: readonly string[];
}

/** A stored row's kind, as a reader is told it. */
export interface ActivityKindReading {
  type: ActivityType;
  label: string;
}

/**
 * The reading of a kind nothing declares: a plugin that declares its kinds
 * the older way, without a Type, or a value this version does not know.
 * Filed under Data and system, by its own raw name, so it is still listed and
 * still findable rather than hidden.
 */
export function undeclaredKindReading(rawKind: string): ActivityKindReading {
  return { type: "data", label: rawKind };
}

/** Which trail a row is written to, as a dropped fact is reported. */
export type ActivityTrail = "activity" | "audit";

/** Where one projection happens: the trail and the kind of row. */
export interface FactsAt {
  trail: ActivityTrail;
  kind: string;
}

/**
 * Report the facts a row was written without, by NAME and never by value.
 *
 * A key is named only when it has a plain identifier's shape and is not a
 * credential: a key is chosen by the writer, and one built from a value (an
 * address used as a key) would otherwise reach the log the row kept it out
 * of. Every other key is counted instead.
 */
export function reportDroppedFacts(
  at: FactsAt,
  keys: readonly string[],
  reason: "undeclared" | "credential"
): void {
  if (keys.length === 0) return;
  const named = keys.filter(isPlainFactName);
  getNextlyLogger().warn({
    kind: "activity-fact-dropped",
    trail: at.trail,
    activityKind: at.kind,
    reason,
    facts: named,
    ...(named.length < keys.length
      ? { unnamedFacts: keys.length - named.length }
      : {}),
  });
}

/** The shape a fact's name has to have to be named in a log line. */
const PLAIN_FACT_NAME = /^[A-Za-z][A-Za-z0-9_.-]{0,63}$/;

function isPlainFactName(key: string): boolean {
  return PLAIN_FACT_NAME.test(key) && !holdsKnownCredential(key);
}

/** How deep a fact's value is walked for a credential before it is refused. */
const MAX_FACT_DEPTH = 4;

/**
 * Whether a fact's value holds a credential anywhere in it, or is nested too
 * deep to be judged, which refuses it too: a value that cannot be read
 * through cannot be vouched for.
 */
function factHoldsCredential(value: unknown, depth = 0): boolean {
  if (typeof value === "string") return holdsKnownCredential(value);
  if (value === null || typeof value !== "object") return false;
  if (depth >= MAX_FACT_DEPTH) return true;
  const parts = Array.isArray(value) ? value : Object.values(value);
  return parts.some(part => factHoldsCredential(part, depth + 1));
}

/**
 * The part of `metadata` a row of this kind may keep: the declared facts,
 * less any whose value holds a credential.
 *
 * A fact the kind does not declare is dropped and the drop is reported, naming
 * the kind, and the row is still written: the writer is in the middle of the
 * change the row records, and losing the row over a stray key would be worse
 * than losing the key. Declaring the facts with the kind, and dropping the
 * rest here, is what keeps a field's value, a document's content or a token
 * from reaching a row through a key nobody reviewed.
 *
 * Returns `undefined` for `undefined`, so a writer that passed no metadata
 * stores none.
 */
export function keepDeclaredFacts(
  metadata: Record<string, unknown> | undefined,
  facts: readonly string[],
  at: FactsAt
): Record<string, unknown> | undefined {
  if (metadata === undefined) return undefined;
  const { kept, undeclared, credentials } = splitFacts(metadata, facts);
  reportDroppedFacts(at, undeclared, "undeclared");
  reportDroppedFacts(at, credentials, "credential");
  return kept;
}

/**
 * The part of a stored row's `metadata` its kind declares, as
 * {@link keepDeclaredFacts} keeps it when the row is written: for a reader,
 * so a row written before that projection, or by a writer that went around
 * it, is shown no key its kind does not declare. Nothing is reported: the
 * row was written long before this read.
 */
export function declaredFactsOf(
  metadata: Record<string, unknown>,
  facts: readonly string[]
): Record<string, unknown> {
  return splitFacts(metadata, facts).kept;
}

/** `metadata` split into the facts kept and the keys dropped, and why. */
function splitFacts(
  metadata: Record<string, unknown>,
  facts: readonly string[]
): {
  kept: Record<string, unknown>;
  undeclared: string[];
  credentials: string[];
} {
  const kept: Record<string, unknown> = {};
  const undeclared: string[] = [];
  const credentials: string[] = [];
  for (const key of Object.keys(metadata)) {
    if (!facts.includes(key)) {
      undeclared.push(key);
      continue;
    }
    const value = metadata[key];
    if (factHoldsCredential(value)) {
      credentials.push(key);
      continue;
    }
    kept[key] = value;
  }
  return { kept, undeclared, credentials };
}
