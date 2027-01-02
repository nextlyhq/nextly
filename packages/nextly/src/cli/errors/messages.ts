/**
 * Reading a thrown value's own words, for the Why line of an error.
 *
 * @module cli/errors/messages
 */

import { homedir } from "node:os";

import { immediateMessage } from "../../errors/describe-error";
import {
  messageWithoutQueryValues,
  withoutQueryValues,
} from "../../errors/failure-text";
import { NextlyError } from "../../errors/nextly-error";
import { redactCredentialsInText } from "../../observability/mask-emails";

/** How far a cause chain is followed: the database path alone nests four deep. */
const MAX_DEPTH = 5;

/** A thrown value's own message as a terminal may show it: a failed statement's without its values. */
function ownWords(error: unknown): string {
  return error instanceof Error
    ? messageWithoutQueryValues(error)
    : withoutQueryValues(immediateMessage(error));
}

/**
 * The deepest message in `cause`'s chain, or undefined when it has none.
 *
 * The deepest link names the fault: a driver says "no such column: localized" where every wrapper
 * above it says "Failed query". A wrapper that only repeats it adds nothing.
 */
export function deepestMessage(cause: unknown): string | undefined {
  let found: string | undefined;
  let current: unknown = cause;
  for (let depth = 0; depth < MAX_DEPTH && current != null; depth += 1) {
    const message = ownWords(current).trim();
    if (message.length > 0) found = message;
    current = current instanceof Error ? current.cause : undefined;
  }
  return found;
}

/**
 * `error`'s own message with the deepest cause after it, each said once.
 *
 * For an error no code anticipated: the message says where it failed and the cause what failed,
 * and a cause that repeats the message, or is part of it, is dropped.
 */
function messageWithCause(message: string, cause: unknown): string {
  const deepest = deepestMessage(cause);
  if (deepest === undefined || message.includes(deepest)) return message;
  if (deepest.includes(message)) return deepest;
  // "Failed query: no such column" — a colon where the message has no stop of its own.
  return /[.!?:]$/.test(message)
    ? `${message} ${deepest}`
    : `${message}: ${deepest}`;
}

/**
 * A message's sentences, each trimmed. A stop splits only before a capital, a quote, a backtick or
 * a bracket, so "e.g. a field" and "version 1.2 of" stay whole.
 */
export function sentences(message: string): string[] {
  return message
    .split(/(?<=[.!?])\s+(?=[A-Z"`(])/)
    .map(sentence => sentence.trim())
    .filter(Boolean);
}

/** `text` as a sentence: capitalised, and ending in a stop. */
export function asSentence(text: string): string {
  const trimmed = text.trim();
  if (trimmed === "") return trimmed;
  const capital = trimmed[0].toUpperCase() + trimmed.slice(1);
  return /[.!?]$/.test(capital) ? capital : `${capital}.`;
}

/** A `logContext` value as a string, or undefined when it is not one. */
export function contextString(
  error: NextlyError,
  key: string
): string | undefined {
  const value = error.logContext?.[key];
  return typeof value === "string" ? value : undefined;
}

/** A `logContext` value as a number, or undefined when it is not one. */
export function contextNumber(
  error: NextlyError,
  key: string
): number | undefined {
  const value = error.logContext?.[key];
  return typeof value === "number" ? value : undefined;
}

/** A `logContext` list of names, or none. */
export function contextNames(error: NextlyError, key: string): string[] {
  const value = error.logContext?.[key];
  return Array.isArray(value)
    ? value.filter((item): item is string => typeof item === "string")
    : [];
}

/**
 * The three parts an error was built from, where its context carries them (`parts`), or undefined
 * where it does not hold all three.
 */
export function contextParts(
  error: NextlyError
): { what: string; why: string; next: string } | undefined {
  const { what, why, next } =
    (error.logContext?.parts as
      | Partial<Record<"what" | "why" | "next", unknown>>
      | undefined) ?? {};
  return typeof what === "string" &&
    typeof why === "string" &&
    typeof next === "string"
    ? { what, why, next }
    : undefined;
}

/**
 * The codes whose public message is generic on purpose ("Server configuration error.", "An
 * unexpected error occurred."): what to change is in their `logMessage`, which the person running
 * a command is the one to read.
 */
const OPERATOR_WORDED_CODES: ReadonlySet<string> = new Set([
  "INTERNAL_ERROR",
  "CONFIGURATION_ERROR",
]);

/**
 * The headline a terminal gives `error`: an internal or configuration error's `logMessage`, and
 * any other error's own message, which for every other code is the sentence written for its
 * reader.
 */
function operatorHeadline(error: unknown): string {
  if (
    NextlyError.is(error) &&
    OPERATOR_WORDED_CODES.has(error.code) &&
    error.logMessage
  ) {
    return error.logMessage;
  }
  return ownWords(error);
}

/**
 * `text` as a terminal may print it: every credential redacted as a log line's are
 * (`redactCredentialsInText`), and the home folder shortened to `~`, so a path keeps its meaning
 * without naming the account.
 */
export function forTerminal(text: string, home: string = homedir()): string {
  const redacted = redactCredentialsInText(text);
  if (home === "" || home === "/") return redacted;
  const folder = home.replace(/[/\\]+$/, "");
  // The folder itself, not the start of a longer name: `/Users/adam` is not under `/Users/ada`.
  return redacted.replace(
    new RegExp(`${escapeForRegExp(folder)}(?![\\w.-])`, "g"),
    "~"
  );
}

/** `text` with every character a regular expression reads specially escaped. */
function escapeForRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/**
 * What a terminal says a failure was: its operator headline (`operatorHeadline`) with the deepest
 * cause after it, through {@link forTerminal}. A thrown value's `message` alone is a
 * `NextlyError`'s public message, which for a configuration error is only "Server configuration
 * error.", so a hook stopped by a Next.js outside its range said nothing of what to install.
 */
export function operatorMessage(
  error: unknown,
  options: { home?: string } = {}
): string {
  return forTerminal(
    messageWithCause(
      operatorHeadline(error),
      error instanceof Error ? error.cause : undefined
    ),
    options.home
  );
}
