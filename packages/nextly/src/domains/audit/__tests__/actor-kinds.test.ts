/**
 * Every row is read as one of eight actor kinds, from the columns it already
 * stores, with its Source and the words it is shown in.
 *
 * Each case is a row as one of the two trails stores it; the names the read
 * would resolve are handed in. A row that names nobody is never blank.
 */
import { describe, expect, expectTypeOf, it } from "vitest";

import {
  ACTIVITY_SOURCE_LABELS,
  ACTIVITY_SOURCES,
  ACTOR_KIND_LABELS,
  ACTOR_KIND_SOURCES,
  ACTOR_KINDS,
  actorWording,
  rowActor,
  type ActorKind,
  type ActorNames,
  type MachineActorType,
  type StoredActorColumns,
} from "../actor-kinds";

const PERSON_ID = "5a1c7e0e-0b7a-4c55-9d3e-6f1e2a3b4c5d";

/** One row per kind, as stored, the names the read gives it, and its words. */
const ROWS: Array<{
  name: string;
  stored: StoredActorColumns;
  names: ActorNames;
  kind: ActorKind;
  source: string;
  words: string;
}> = [
  {
    name: "a person in the admin (activity)",
    stored: { actorType: "user", actorId: PERSON_ID },
    names: { name: "Sara Malik" },
    kind: "person",
    source: "people",
    words: "Sara Malik",
  },
  {
    name: "a staff user's sign-in (audit)",
    stored: { actorType: "staff", actorId: PERSON_ID },
    names: { name: "Sara Malik" },
    kind: "person",
    source: "people",
    words: "Sara Malik",
  },
  {
    name: "an agent for a person, approved on phone",
    stored: {
      actorType: "user",
      actorId: PERSON_ID,
      agentName: "Claude Code",
      approvedVia: "phone",
    },
    names: { name: "Sara Malik" },
    kind: "agent",
    source: "agents",
    words: "Claude Code, for Sara Malik, approved on phone",
  },
  {
    name: "an API key",
    stored: { actorType: "apiKey", actorId: "0123456789abcdef01234567" },
    names: { name: "Website build" },
    kind: "api-key",
    source: "keys",
    words: "API key Website build",
  },
  {
    name: "an automation, for whoever set it up",
    stored: { actorType: "automation", actorId: "nightly-import" },
    names: { name: "Nightly import", forPerson: "Sara Malik" },
    kind: "automation",
    source: "automations",
    words: "Nightly import, for Sara Malik",
  },
  {
    name: "a plugin acting for itself",
    stored: { actorType: "plugin", actorId: "SEO" },
    names: {},
    kind: "plugin",
    source: "system",
    words: "Plugin SEO",
  },
  {
    name: "a scheduled release",
    stored: { actorType: "release", actorId: "rel-1" },
    names: { name: "Spring launch" },
    kind: "release",
    source: "automations",
    words: "Release Spring launch",
  },
  {
    name: "a deployment, by host and commit",
    stored: {
      actorType: "system",
      actorId: "deployment",
      deploymentHost: "Vercel build",
      deploymentCommit: "3f2a1c9d0e",
    },
    names: {},
    kind: "deployment",
    source: "system",
    words: "Deployment (Vercel build, commit 3f2a1c9)",
  },
  {
    name: "core's own work (audit)",
    stored: { actorType: "core", actorId: null },
    names: {},
    kind: "system",
    source: "system",
    words: "System",
  },
];

describe("the eight actor kinds", () => {
  it("covers all eight in the rows below", () => {
    // The table's own control: a kind missing from it would go unchecked.
    expect(new Set(ROWS.map(row => row.kind))).toEqual(new Set(ACTOR_KINDS));
  });

  it.each(ROWS)("$name", ({ stored, names, kind, source, words }) => {
    const actor = rowActor(stored);
    expect(actor.kind).toBe(kind);
    expect(actor.source).toBe(source);
    expect(actorWording(actor, names)).toBe(words);
  });

  it("names the eight kinds and the five Sources as a reader is shown them", () => {
    expect(ACTOR_KINDS.map(kind => ACTOR_KIND_LABELS[kind])).toEqual([
      "Person",
      "Agent",
      "API key",
      "Automation",
      "Plugin",
      "Release",
      "Deployment",
      "System",
    ]);
    expect(
      ACTIVITY_SOURCES.map(source => ACTIVITY_SOURCE_LABELS[source])
    ).toEqual(["People", "Agents", "Keys", "Automations", "System"]);
    // Every Source holds at least one kind, so none is a filter that can
    // never match.
    expect(new Set(Object.values(ACTOR_KIND_SOURCES))).toEqual(
      new Set(ACTIVITY_SOURCES)
    );
  });

  it("puts each kind in its Source: a release with the automations, a plugin and a deployment with the system", () => {
    expect(ACTOR_KIND_SOURCES).toEqual({
      person: "people",
      agent: "agents",
      "api-key": "keys",
      automation: "automations",
      release: "automations",
      plugin: "system",
      deployment: "system",
      system: "system",
    });
  });
});

describe("rows that name nobody", () => {
  it("an old security row with no actor recorded reads Unknown (not recorded), under System", () => {
    const actor = rowActor({ actorType: null, actorId: null });
    expect(actor.kind).toBe("system");
    expect(actor.source).toBe("system");
    expect(actorWording(actor)).toBe("Unknown (not recorded)");
  });

  it("an old activity row with no actor type is a person, as only people were recorded then", () => {
    const actor = rowActor({ actorType: null, actorId: PERSON_ID });
    expect(actor.kind).toBe("person");
    expect(actorWording(actor, { name: "Sara Malik" })).toBe("Sara Malik");
  });

  it("a failed sign-in reads Someone (not signed in), under People", () => {
    const actor = rowActor({
      trail: "security",
      actorType: "anonymous",
      actorId: null,
      kind: "login-failed",
    });
    expect(actor.kind).toBe("person");
    expect(actor.source).toBe("people");
    expect(actorWording(actor)).toBe("Someone (not signed in)");
  });

  it("a request refused by the cross-site check, naming nobody, reads Unknown (not recorded), under System", () => {
    // It may well come from a signed-in browser, so "not signed in" would
    // claim what the row cannot know.
    const actor = rowActor({
      trail: "security",
      actorType: "anonymous",
      actorId: null,
      kind: "csrf-failed",
    });
    expect(actor.kind).toBe("system");
    expect(actor.source).toBe("system");
    expect(actorWording(actor)).toBe("Unknown (not recorded)");
  });

  it("a value this version does not know is never guessed, and never blank", () => {
    const actor = rowActor({ actorType: "robot", actorId: "r" });
    expect(actorWording(actor)).toBe("Unknown (not recorded)");
  });

  it("a plugin-defined person's kind is a person", () => {
    const actor = rowActor({
      actorType: "shop:customer",
      actorId: null,
      actorPrincipalKind: "shop:customer",
    });
    expect(actor.kind).toBe("person");
  });
});

describe("a person who no longer exists", () => {
  it("reads Deleted user", () => {
    expect(
      actorWording(rowActor({ actorType: "user", actorId: PERSON_ID }), {
        name: null,
      })
    ).toBe("Deleted user");
  });

  it("keeps the agent's name, and its kind, beside Deleted user", () => {
    const actor = rowActor({
      actorType: "user",
      actorId: PERSON_ID,
      agentName: "Claude Code",
    });
    expect(actor.kind).toBe("agent");
    expect(actorWording(actor, { name: null })).toBe(
      "Claude Code, for Deleted user"
    );
  });
});

describe("a plugin-defined person", () => {
  const principal = {
    actorType: "shop:customer",
    actorId: null,
    actorPrincipalKind: "shop:customer",
    actorPrincipalId: "ana@example.com",
  };

  it("reads as their kind and plugin with the read's mark, never their id, and never Deleted user", () => {
    const actor = rowActor(principal);
    expect(actor.kind).toBe("person");
    expect(actor.source).toBe("people");
    expect(actorWording(actor, { principalMark: "3f2a1c" })).toBe(
      "Customer 3f2a1c (shop)"
    );
    // With no mark given, still their kind, never an account that is gone.
    expect(actorWording(actor)).toBe("Customer (shop)");
  });

  it("an agent acting for one names them the same way", () => {
    const actor = rowActor({ ...principal, agentName: "Claude Code" });
    expect(actor.kind).toBe("agent");
    expect(actorWording(actor, { principalMark: "3f2a1c" })).toBe(
      "Claude Code, for Customer 3f2a1c (shop)"
    );
  });

  it("reads Deleted user once erased, whatever mark is given", () => {
    const actor = rowActor({
      ...principal,
      actorPrincipalId: "digest-of-the-erased",
      identityErased: true,
    });
    expect(actorWording(actor, { principalMark: "3f2a1c" })).toBe(
      "Deleted user"
    );
  });

  it("leaves a person's row as it was", () => {
    const actor = rowActor({ actorType: "staff", actorId: PERSON_ID });
    expect(actor.principal).toBeNull();
    expect(actorWording(actor, { name: "Sara Malik" })).toBe("Sara Malik");
    expect(actorWording(actor, { name: null })).toBe("Deleted user");
  });
});

describe("the rest of the wording", () => {
  it("says where an approval was given, and a refusal as a refusal", () => {
    const base = { actorType: "user", actorId: PERSON_ID, agentName: "Cursor" };
    const names = { name: "Sara Malik" };
    expect(
      actorWording(rowActor({ ...base, approvedVia: "browser" }), names)
    ).toBe("Cursor, for Sara Malik, approved in the browser");
    expect(
      actorWording(
        rowActor({
          ...base,
          approvedVia: "admin",
          approvalDecision: "refused",
        }),
        names
      )
    ).toBe("Cursor, for Sara Malik, refused in the admin");
    expect(actorWording(rowActor(base), names)).toBe("Cursor, for Sara Malik");
  });

  it("says nothing of an approval whose decision or place it has no word for", () => {
    const base = { actorType: "user", actorId: PERSON_ID, agentName: "Cursor" };
    const names = { name: "Sara Malik" };
    // An unknown decision is not called an approval.
    expect(
      actorWording(
        rowActor({
          ...base,
          approvedVia: "phone",
          approvalDecision: "expired",
        }),
        names
      )
    ).toBe("Cursor, for Sara Malik");
    // A place read from the table's own entries only, not its prototype.
    expect(
      actorWording(rowActor({ ...base, approvedVia: "toString" }), names)
    ).toBe("Cursor, for Sara Malik");
  });

  it("names an agent through a key for the key's maker", () => {
    const actor = rowActor({
      actorType: "apiKey",
      actorId: "0123456789abcdef01234567",
      agentName: "Cursor",
    });
    expect(actor.kind).toBe("agent");
    expect(
      actorWording(actor, { name: "Website build", forPerson: "Sara Malik" })
    ).toBe("Cursor, for Sara Malik");
    expect(actorWording(actor, { name: "Website build" })).toBe(
      "Cursor, for API key Website build"
    );
  });

  it("names an agent through a key whose maker and key are both gone for a deleted API key", () => {
    const actor = rowActor({
      actorType: "apiKey",
      actorId: "0123456789abcdef01234567",
      agentName: "Cursor",
    });
    // Neither a maker nor a key name is left: the key is what is gone, not a
    // person, so the row does not say a user was deleted.
    expect(actorWording(actor, {})).toBe("Cursor, for a deleted API key");
    expect(actorWording(actor, { name: null, forPerson: null })).toBe(
      "Cursor, for a deleted API key"
    );
    // The control: while the key stands, it is named.
    expect(actorWording(actor, { name: "Website build" })).toBe(
      "Cursor, for API key Website build"
    );
  });

  it("words a deployment with no commit, and a machine", () => {
    expect(
      actorWording(
        rowActor({
          actorType: "core",
          actorId: null,
          deploymentHost: "sara-laptop",
        })
      )
    ).toBe("Deployment (sara-laptop)");
  });

  it("never reads a person's row as a deployment, whatever its columns hold", () => {
    expect(
      rowActor({
        actorType: "user",
        actorId: PERSON_ID,
        deploymentHost: "Vercel build",
      }).kind
    ).toBe("person");
  });

  it("words what no longer exists without a blank", () => {
    expect(
      actorWording(rowActor({ actorType: "apiKey", actorId: "k" }), {})
    ).toBe("Deleted API key");
    expect(
      actorWording(rowActor({ actorType: "release", actorId: "r" }), {})
    ).toBe("Deleted release");
    expect(
      actorWording(rowActor({ actorType: "automation", actorId: "j" }), {
        name: "Nightly import",
      })
    ).toBe("Nightly import, for Deleted user");
  });
});

describe("the machinery's stored actor values", () => {
  it("are the four actor kinds stored under their own id, read from the kinds", () => {
    expectTypeOf<MachineActorType>().toEqualTypeOf<
      "automation" | "release" | "plugin" | "deployment"
    >();
    // Each is read back as the kind of its own name.
    for (const value of [
      "automation",
      "release",
      "plugin",
      "deployment",
    ] satisfies MachineActorType[]) {
      expect(rowActor({ actorType: value, actorId: "x" }).kind).toBe(value);
    }
  });
});
