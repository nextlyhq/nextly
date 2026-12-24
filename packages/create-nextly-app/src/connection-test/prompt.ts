/**
 * The connection test in a terminal: run when the person continues from the
 * connection-string question, and on a failure, offer to try again, change
 * the string, go back to the database question, or (for a missing database
 * on this machine) create it. The question itself belongs to the flow that
 * asks it; this is the piece it calls.
 */
import * as p from "@clack/prompts";

import { scrubbed } from "../lib/connection-string";

import { createDatabase } from "./create-database";
import { printable } from "./target";
import { connectedLine, testConnection } from "./test-connection";
import type { Connect, Connected, NotConnected, ServerDialect } from "./types";

/** The words under the connection-string question. */
export const TESTED_BEFORE_CREATING =
  "Continue tests the connection before anything is created.";

export type AfterFailure = "create" | "retry" | "change" | "back";

/** What the piece needs from the terminal. Clack's by default; tests give their own. */
export interface ConnectionPromptIO {
  choose(
    message: string,
    options: { value: AfterFailure; label: string }[]
  ): Promise<AfterFailure | undefined>;
  /** A new connection string, masked as it is typed; undefined when cancelled. */
  askString(message: string): Promise<string | undefined>;
  connected(line: string): void;
  warn(line: string): void;
  failed(line: string): void;
}

const LABELS: Record<ServerDialect, string> = {
  postgresql: "PostgreSQL",
  mysql: "MySQL",
};

const clackIO: ConnectionPromptIO = {
  async choose(message, options) {
    const answer = await p.select({ message, options });
    return p.isCancel(answer) ? undefined : answer;
  },
  async askString(message) {
    const answer = await p.password({ message, mask: "*" });
    return p.isCancel(answer) ? undefined : answer;
  },
  connected: line => p.log.success(line),
  warn: line => p.log.warn(line),
  failed: line => p.log.error(line),
};

export type ConnectionOutcome =
  | { outcome: "connected"; url: string; result: Connected }
  | { outcome: "back" }
  | { outcome: "cancel" };

/** The choices after a failed test: create first when it may be made here. */
function choicesAfter(
  result: NotConnected
): { value: AfterFailure; label: string }[] {
  const create =
    result.canCreate && result.database
      ? [
          {
            value: "create" as const,
            label: `Create "${printable(result.database)}" on this machine`,
          },
        ]
      : [];
  return [
    ...create,
    { value: "retry", label: "Try again" },
    { value: "change", label: "Change the connection string" },
    { value: "back", label: "Back to the database question" },
  ];
}

/** Carries out the person's choice: the string to test next, or where the flow ends. */
async function act(
  choice: AfterFailure | undefined,
  dialect: ServerDialect,
  url: string,
  { io, connect }: { io: ConnectionPromptIO; connect?: Connect }
): Promise<{ url: string } | { end: ConnectionOutcome }> {
  if (choice === undefined) return { end: { outcome: "cancel" } };
  if (choice === "back") return { end: { outcome: "back" } };
  if (choice === "create") {
    const problem = await createDatabase(dialect, url, connect);
    if (problem) io.failed(scrubbed(problem, [], url));
    return { url };
  }
  if (choice === "change") {
    const next = await io.askString(
      `${LABELS[dialect]} connection string (hidden)`
    );
    if (next === undefined) return { end: { outcome: "cancel" } };
    return { url: next.trim() || url };
  }
  return { url };
}

/**
 * Tests `url` until it connects, the person goes back to the database
 * question, or cancels. The string is never shown: a changed one is asked
 * for masked, and every message names only the server and the database.
 */
export async function connectInteractively(
  dialect: ServerDialect,
  url: string,
  { io = clackIO, connect }: { io?: ConnectionPromptIO; connect?: Connect } = {}
): Promise<ConnectionOutcome> {
  let current = url;
  for (;;) {
    const result = await testConnection(dialect, current, connect);
    // Every line about the string is masked, should a part of it read as
    // the host or the database name.
    if (result.ok) {
      io.connected(scrubbed(connectedLine(result), [], current));
      // The server's own words: through the same masking as every line here.
      if (result.variantWarning) {
        io.warn(scrubbed(result.variantWarning, [], current));
      }
      return { outcome: "connected", url: current, result };
    }
    io.failed(scrubbed(result.message, [], current));
    const step = await act(
      await io.choose(
        "What now?",
        choicesAfter(result).map(choice => ({
          ...choice,
          label: scrubbed(choice.label, [], current),
        }))
      ),
      dialect,
      current,
      { io, connect }
    );
    if ("end" in step) return step.end;
    current = step.url;
  }
}
