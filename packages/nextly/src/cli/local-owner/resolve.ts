/**
 * Who the command line acts as on a database on this machine, from what was read: one rule, over
 * values already in hand, so every reader of the answer (the gate, `nextly whoami`) reaches it
 * the same way.
 *
 * - Before any active administrator exists, no one: only setup work runs.
 * - The person chosen with `nextly whoami --set` for this project and database, when one was.
 * - Otherwise the earliest-created active administrator.
 *
 * A chosen person who can no longer act (deactivated, deleted, or invited and never signed up)
 * is refused, and never replaced by anyone else: acting as a different person than the one chosen
 * would do work under a name nobody picked.
 *
 * @module cli/local-owner/resolve
 * @experimental
 */
import type { OwnerGoneReason } from "../errors/areas/local-owner";

/** A person as the local owner rule reads them. */
export interface LocalPersonRow {
  id: string;
  email: string;
  name: string | null;
  /** False for a deactivated account and for an invitation not yet accepted. */
  isActive: boolean;
  /** Set when the account was deactivated; null for one that never was. */
  deactivatedAt: Date | null;
}

/** The choice `nextly whoami --set` records: the person's id, and their email for messages. */
export interface StoredOwnerChoice {
  userId: string;
  email: string;
}

/** Who the command line acts as, or why no one. */
export type OwnerResolution =
  | { kind: "person"; person: LocalPersonRow; chosen: boolean }
  | { kind: "no-admin" }
  | { kind: "owner-gone"; email: string; why: OwnerGoneReason };

/** What the rule reads. */
export interface OwnerFacts {
  /** The choice for this project and database, if one was made. */
  choice: StoredOwnerChoice | undefined;
  /** The account the choice names, read by its id; undefined where it no longer exists. */
  chosenPerson: LocalPersonRow | undefined;
  /** The earliest-created active administrator, or undefined where there is none. */
  earliestAdmin: LocalPersonRow | undefined;
}

/** Who the command line acts as, given `facts`. */
export function resolveLocalOwner(facts: OwnerFacts): OwnerResolution {
  // No administrator, no one to act as: whatever was chosen, only setup work runs until one
  // exists, so a database whose last administrator went is held to the same rule as a new one.
  if (facts.earliestAdmin === undefined) return { kind: "no-admin" };
  const { choice } = facts;
  if (choice === undefined) {
    return { kind: "person", person: facts.earliestAdmin, chosen: false };
  }
  const chosen = facts.chosenPerson;
  if (chosen === undefined) {
    return { kind: "owner-gone", email: choice.email, why: "deleted" };
  }
  if (!chosen.isActive) {
    return {
      kind: "owner-gone",
      email: choice.email,
      // An account is inactive either because it was deactivated, which stamps the time, or
      // because its invitation was never accepted, which leaves the stamp empty.
      why:
        chosen.deactivatedAt !== null ? "deactivated" : "not-finished-sign-up",
    };
  }
  return { kind: "person", person: chosen, chosen: true };
}
