/**
 * Who can move a part on, as "Ready to publish?" says it: the person it waits
 * for by name, or the roles that may take its next step, each said as a role,
 * listed with commas and a final "or". The plausible broken sentence names a
 * role as though it were a group of people ("Anyone in Super Admin"), or runs
 * three roles together with "or" between each.
 */
import { describe, expect, it } from "vitest";

import type { PartReview } from "@admin/types/workflows";

import { whoCanMoveOn } from "../review-words";

const APPROVE: PartReview["steps"][number] = {
  name: "approve",
  label: "Approve",
  kind: "approve",
  to: "approved",
  mayTake: false,
  primary: true,
  commentRequired: false,
};

const roles = (...names: string[]): PartReview["waitingFor"] => ({
  kind: "roles",
  roles: names.map((name, index) => ({ id: `r${index}`, name })),
});

describe("who can move a part on", () => {
  it("names the one role that may approve it, as a role", () => {
    expect(
      whoCanMoveOn({ waitingFor: roles("Editors"), steps: [APPROVE] })
    ).toBe("Anyone with the Editors role can approve it.");
  });

  it("names two roles with or", () => {
    expect(
      whoCanMoveOn({
        waitingFor: roles("Editors", "Publishers"),
        steps: [APPROVE],
      })
    ).toBe("Anyone with the Editors or Publishers role can approve it.");
  });

  it("lists three roles or more with commas and a final or", () => {
    expect(
      whoCanMoveOn({
        waitingFor: roles("Editors", "Publishers", "Legal"),
        steps: [APPROVE],
      })
    ).toBe("Anyone with the Editors, Publishers or Legal role can approve it.");
  });

  it("names the one person it waits for", () => {
    expect(
      whoCanMoveOn({
        waitingFor: { kind: "user", id: "u1", name: "Sam Okafor" },
        steps: [APPROVE],
      })
    ).toBe("Sam Okafor can approve it.");
  });

  it("says what the stage's step does where it is a submission", () => {
    expect(
      whoCanMoveOn({
        waitingFor: roles("Writers"),
        steps: [{ ...APPROVE, name: "submit", kind: "submit" }],
      })
    ).toBe("Anyone with the Writers role can submit it for review.");
  });

  it("leaves a role removed since out of the list", () => {
    const waitingFor: PartReview["waitingFor"] = {
      kind: "roles",
      roles: [
        { id: "r0", name: "Editors" },
        { id: "r1", name: null },
      ],
    };
    expect(whoCanMoveOn({ waitingFor, steps: [APPROVE] })).toBe(
      "Anyone with the Editors role can approve it."
    );
  });

  it("says no sentence where every role it waits for was removed", () => {
    const waitingFor: PartReview["waitingFor"] = {
      kind: "roles",
      roles: [{ id: "r1", name: null }],
    };
    expect(whoCanMoveOn({ waitingFor, steps: [APPROVE] })).toBeNull();
  });

  it("names no one where the part waits for no one", () => {
    expect(whoCanMoveOn({ waitingFor: null, steps: [APPROVE] })).toBeNull();
  });
});
