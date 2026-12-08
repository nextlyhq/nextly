/**
 * Who acted, in words, with who stood behind them: the one wording the
 * Team activity card and the entry history both say.
 */
import { describe, expect, it } from "vitest";

import {
  actorPhraseParts,
  actorSubject,
  agentDoorWord,
  attributedActorName,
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

  it("leads with the agent, then who it acted for, where it ran and the approval", () => {
    expect(actorPhraseParts("Ana", agentOnPhone)).toEqual({
      lead: "Claude Code",
      clauses: ["for Ana", "from the command line", "approved on phone"],
    });
    expect(
      actorPhraseParts("Ana", { agentName: "Claude Code", actorIsKey: true })
    ).toEqual({ lead: "Claude Code", clauses: ["with Ana"] });
  });

  it("leads with the person alone when no agent acted, their own commas included", () => {
    expect(actorPhraseParts("Malik, Sara", {})).toEqual({
      lead: "Malik, Sara",
      clauses: [],
    });
  });

  it("leads with a deployment in the actor's place, then the decision", () => {
    expect(actorPhraseParts("Ana", deploymentInAdmin)).toEqual({
      lead: "Deployment (Vercel build, commit 3f2a1c9)",
      clauses: ["refused in the admin"],
    });
  });
});

describe("the door an agent came through, in words", () => {
  it("names each door an agent's row records, in the words a row's quiet line says", () => {
    expect(agentDoorWord("command")).toBe("Command line");
    expect(agentDoorWord("chat-app")).toBe("AI app");
    expect(agentDoorWord("rest-key")).toBe("API key");
  });

  it("says nothing for a door the phrase already says, or that is not an agent's", () => {
    // "from the command line" is the phrase's own clause; a deploy row is a deployment's.
    expect(agentDoorWord("local")).toBeUndefined();
    expect(agentDoorWord("deploy")).toBeUndefined();
    expect(agentDoorWord(null)).toBeUndefined();
    expect(agentDoorWord(undefined)).toBeUndefined();
  });

  it("never prints a door's code, nor reads a word off the object's prototype", () => {
    for (const door of ["fax", "toString", "constructor", "__proto__"]) {
      expect(agentDoorWord(door)).toBeUndefined();
    }
  });

  it("leaves the history's phrase as it was: the door word is the card's, beside it", () => {
    // The entry history says the whole phrase; a door with a word adds nothing to it.
    for (const door of ["command", "chat-app", "rest-key"]) {
      const attribution = {
        agentName: "Claude Code",
        door,
        approvedVia: "phone",
      };
      expect(attributedActorName("Sara Malik", attribution)).toBe(
        "Claude Code, for Sara Malik, approved on phone"
      );
      expect(actorPhraseParts("Sara Malik", attribution)).toEqual({
        lead: "Claude Code",
        clauses: ["for Sara Malik", "approved on phone"],
      });
    }
  });
});
