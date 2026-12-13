/**
 * Who the command line acts as, from what was read: the person chosen for this project and
 * database, else the earliest-created active administrator; no one before an administrator
 * exists; and never anyone else when the chosen person can no longer act.
 *
 * The reads themselves (which accounts count as an active administrator, in which order) are
 * proved against each database in `read-users.integration.test.ts`.
 */
import { describe, expect, it } from "vitest";

import { resolveLocalOwner, type LocalPersonRow } from "../resolve";

const ada: LocalPersonRow = {
  id: "u-ada",
  email: "ada@example.com",
  name: "Ada",
  isActive: true,
  deactivatedAt: null,
};
const ed: LocalPersonRow = {
  id: "u-ed",
  email: "ed@example.com",
  name: "Ed",
  isActive: true,
  deactivatedAt: null,
};
const edChoice = { userId: "u-ed", email: "ed@example.com" };

describe("resolveLocalOwner", () => {
  it("acts as the earliest active administrator when nobody was chosen", () => {
    expect(
      resolveLocalOwner({
        choice: undefined,
        chosenPerson: undefined,
        earliestAdmin: ada,
      })
    ).toEqual({ kind: "person", person: ada, chosen: false });
  });

  it("acts as the chosen person, an administrator or not", () => {
    expect(
      resolveLocalOwner({
        choice: edChoice,
        chosenPerson: ed,
        earliestAdmin: ada,
      })
    ).toEqual({ kind: "person", person: ed, chosen: true });
  });

  it("acts as no one before an administrator exists, a choice or not", () => {
    expect(
      resolveLocalOwner({
        choice: undefined,
        chosenPerson: undefined,
        earliestAdmin: undefined,
      })
    ).toEqual({ kind: "no-admin" });
    expect(
      resolveLocalOwner({
        choice: edChoice,
        chosenPerson: ed,
        earliestAdmin: undefined,
      })
    ).toEqual({ kind: "no-admin" });
  });

  it("refuses a chosen person who is deactivated, never falling back to the administrator", () => {
    expect(
      resolveLocalOwner({
        choice: edChoice,
        chosenPerson: { ...ed, isActive: false, deactivatedAt: new Date() },
        earliestAdmin: ada,
      })
    ).toEqual({
      kind: "owner-gone",
      email: "ed@example.com",
      why: "deactivated",
    });
  });

  it("refuses a chosen person who was invited and never finished signing up", () => {
    expect(
      resolveLocalOwner({
        choice: edChoice,
        chosenPerson: { ...ed, isActive: false, deactivatedAt: null },
        earliestAdmin: ada,
      })
    ).toEqual({
      kind: "owner-gone",
      email: "ed@example.com",
      why: "not-finished-sign-up",
    });
  });

  it("refuses a chosen person who was deleted, naming them by the email kept with the choice", () => {
    expect(
      resolveLocalOwner({
        choice: edChoice,
        chosenPerson: undefined,
        earliestAdmin: ada,
      })
    ).toEqual({ kind: "owner-gone", email: "ed@example.com", why: "deleted" });
  });
});
