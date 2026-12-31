import { describe, expect, it } from "vitest";

import { withoutPeople } from "../without-people";

/** Review state as the service answers it, naming somebody in every place it can. */
const at = new Date("2026-12-30T10:00:00.000Z");
const part = {
  part: "en",
  stage: "legal",
  enteredAt: at,
  enteredBy: "user-sara",
  assignee: { kind: "user", id: "user-sara" },
  approval: { versionNo: 3, by: "user-omar", at },
  steps: [{ name: "clear", mayTake: false }],
  waitingFor: {
    kind: "roles",
    roles: [{ id: "role-legal", name: "Legal team" }],
  },
  lastMove: {
    kind: "workflow-submit",
    actor: {
      kind: "person",
      id: "user-omar",
      name: "Omar",
      agentName: "Chat Helper",
    },
    at,
    comment: "Sara, please look",
  },
};

describe("what an AI app is told of the people in a review", () => {
  it("says there is one and of what kind, and never which, wherever it stands", () => {
    const told = withoutPeople({
      parts: [part],
      reviewer: { kind: "role", id: "role-legal" },
      skippedReviewer: {
        assignee: { kind: "user", id: "user-sara" },
        reason: "deactivated",
      },
    });
    expect(told).toEqual({
      parts: [
        {
          part: "en",
          stage: "legal",
          enteredAt: at,
          assignee: { kind: "user" },
          approval: { versionNo: 3, at },
          steps: [{ name: "clear", mayTake: false }],
          waitingFor: { kind: "roles" },
          lastMove: {
            kind: "workflow-submit",
            actor: { kind: "person" },
            at,
            // What a person wrote is content, whoever it names.
            comment: "Sara, please look",
          },
        },
      ],
      reviewer: { kind: "role" },
      skippedReviewer: { assignee: { kind: "user" }, reason: "deactivated" },
    });
  });

  it("keeps that there is nobody", () => {
    const nobody = {
      parts: [{ assignee: null, waitingFor: null, enteredBy: null }],
      reviewer: null,
    };
    expect(withoutPeople(nobody)).toEqual(nobody);
  });
});
