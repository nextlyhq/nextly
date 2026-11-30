/**
 * Who acted, in words, with who stood behind them: the one wording the
 * Team activity card and the entry history both say.
 */
import { describe, expect, it } from "vitest";

import {
  actorPhraseParts,
  actorSubject,
  attributedActorName,
  leadSubject,
} from "../history-story-attribution";

describe("who acted, with who stood behind them", () => {
  it("names the person alone when nothing stood behind them", () => {
    expect(attributedActorName("Sara Malik", {})).toBe("Sara Malik");
    expect(
      attributedActorName("Sara Malik", {
        agentName: null,
        door: null,
        approvedVia: null,
      })
    ).toBe("Sara Malik");
  });

  it("names the agent, for the person it acted for", () => {
    expect(
      attributedActorName("Sara Malik", {
        agentName: "Claude Code",
        door: "command",
      })
    ).toBe("Claude Code, for Sara Malik");
  });

  it("says where an approval was given, beside who acted", () => {
    expect(
      attributedActorName("Sara Malik", {
        agentName: "Claude Code",
        door: "command",
        approvedVia: "phone",
      })
    ).toBe("Claude Code, for Sara Malik, approved on phone");
    expect(
      attributedActorName("Sara Malik", {
        agentName: "Claude Code",
        approvedVia: "browser",
      })
    ).toBe("Claude Code, for Sara Malik, approved in the browser");
    expect(attributedActorName("Sara Malik", { approvedVia: "admin" })).toBe(
      "Sara Malik, approved in the admin"
    );
  });

  it("says the person worked from the command line, with any agent named", () => {
    expect(attributedActorName("Sara Malik", { door: "local" })).toBe(
      "Sara Malik, from the command line"
    );
    expect(
      attributedActorName("Sara Malik", {
        agentName: "Claude Code",
        door: "local",
      })
    ).toBe("Claude Code, for Sara Malik, from the command line");
  });

  it("names a deployment by its host and short commit, in place of the actor", () => {
    expect(
      attributedActorName("System", {
        door: "deploy",
        deploymentHost: "Vercel build",
        deploymentCommit: "3f2a1c9d8e7b6a5f4e3d2c1b0a9f8e7d6c5b4a39",
      })
    ).toBe("Deployment (Vercel build, commit 3f2a1c9)");
    expect(
      attributedActorName("System", {
        door: "deploy",
        deploymentHost: "GitHub Actions",
        deploymentCommit: null,
      })
    ).toBe("Deployment (GitHub Actions, commit unknown)");
  });

  it("says where a deployment's approval was given, beside the deployment", () => {
    expect(
      attributedActorName("System", {
        door: "deploy",
        deploymentHost: "Vercel build",
        deploymentCommit: "3f2a1c9",
        approvedVia: "admin",
      })
    ).toBe("Deployment (Vercel build, commit 3f2a1c9), approved in the admin");
  });

  it("names a deployment from a person's machine by the machine", () => {
    expect(
      attributedActorName("System", {
        door: "local",
        deploymentHost: "studio-mac",
      })
    ).toBe("Deployment (this machine, studio-mac)");
  });

  it("says a request was refused, and where, beside who asked", () => {
    expect(
      attributedActorName("Sara Malik", {
        agentName: "Claude Code",
        approvedVia: "phone",
        approvalDecision: "refused",
      })
    ).toBe("Claude Code, for Sara Malik, refused on phone");
    expect(
      attributedActorName("Sara Malik", {
        agentName: "Claude Code",
        approvedVia: "browser",
        approvalDecision: "approved",
      })
    ).toBe("Claude Code, for Sara Malik, approved in the browser");
  });

  it("reads a decision a row does not record as approved, as every row before it did", () => {
    for (const approvalDecision of [undefined, null]) {
      expect(
        attributedActorName("Sara Malik", {
          agentName: "Claude Code",
          approvedVia: "phone",
          approvalDecision,
        })
      ).toBe("Claude Code, for Sara Malik, approved on phone");
    }
  });

  it("says nothing of a decision it has no word for, rather than calling it approved", () => {
    expect(
      attributedActorName("Sara Malik", {
        agentName: "Claude Code",
        approvedVia: "phone",
        approvalDecision: "pending",
      })
    ).toBe("Claude Code, for Sara Malik");
  });

  it("says an agent acted with a key, not for it", () => {
    // A key is not a person an agent acts on behalf of: the agent used it.
    expect(
      attributedActorName("API key · 1a2b3c4d", {
        agentName: "Cursor",
        door: "rest-key",
        actorIsKey: true,
      })
    ).toBe("Cursor, with API key · 1a2b3c4d");
  });

  it("ignores a door or a place it has no words for, rather than printing it", () => {
    expect(
      attributedActorName("Sara Malik", {
        agentName: "Claude Code",
        door: "fax",
        approvedVia: "pager",
      })
    ).toBe("Claude Code, for Sara Malik");
  });
});

describe("an actor as a sentence's subject", () => {
  it("closes the clauses it added with a comma, before the verb", () => {
    expect(
      actorSubject("Ana", {
        agentName: "Claude Code",
        approvedVia: "phone",
      })
    ).toBe("Claude Code, for Ana, approved on phone,");
    expect(actorSubject("Ana", { door: "local" })).toBe(
      "Ana, from the command line,"
    );
  });

  it("leaves a name it added nothing to as it was, its own commas included", () => {
    expect(actorSubject("Ana", {})).toBe("Ana");
    expect(actorSubject("Malik, Sara", {})).toBe("Malik, Sara");
    expect(
      actorSubject("System", {
        door: "deploy",
        deploymentHost: "Vercel build",
        deploymentCommit: "3f2a1c9",
      })
    ).toBe("Deployment (Vercel build, commit 3f2a1c9)");
  });
});

describe("the phrase in parts, for a row that shows them apart", () => {
  const agentOnPhone = {
    agentName: "Claude Code",
    door: "local",
    approvedVia: "phone",
  };
  const deploymentInAdmin = {
    door: "deploy",
    deploymentHost: "Vercel build",
    deploymentCommit: "3f2a1c9d8e7b",
    approvedVia: "admin",
    approvalDecision: "refused",
  };

  it("leads with the agent for the person, then where it ran and the approval", () => {
    expect(actorPhraseParts("Ana", agentOnPhone)).toEqual({
      lead: "Claude Code, for Ana",
      leadHasClause: true,
      clauses: ["from the command line", "approved on phone"],
    });
  });

  it("leads with a deployment in the actor's place, then the decision", () => {
    expect(actorPhraseParts("Ana", deploymentInAdmin)).toEqual({
      lead: "Deployment (Vercel build, commit 3f2a1c9)",
      leadHasClause: false,
      clauses: ["refused in the admin"],
    });
  });

  it("closes a lead with a clause of its own before the verb, and leaves a bare name as it was", () => {
    expect(leadSubject(actorPhraseParts("Ana", agentOnPhone))).toBe(
      "Claude Code, for Ana,"
    );
    expect(
      leadSubject(actorPhraseParts("Malik, Sara", { door: "local" }))
    ).toBe("Malik, Sara");
    expect(leadSubject(actorPhraseParts("Ana", deploymentInAdmin))).toBe(
      "Deployment (Vercel build, commit 3f2a1c9)"
    );
  });
});
