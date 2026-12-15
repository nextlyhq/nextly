/**
 * The words the history list says, each phrased once.
 */
import { describe, expect, it } from "vitest";

import type { DocumentEvent } from "@admin/services/versionApi";

import { SHARED_PART } from "../history-story";
import {
  changeSummary,
  dayHeading,
  eventActor,
  versionActor,
  eventSentence,
  fieldLabels,
  partsText,
  removedCount,
  retentionLine,
  timeOfDay,
  versionName,
  versionTime,
} from "../history-story-text";

const names: Record<string, string> = { en: "English", es: "Spanish" };
const languageName = (code: string) => names[code] ?? code;
const partsLabel = (parts: readonly string[]) => partsText(parts, languageName);

function event(overrides: Partial<DocumentEvent>): DocumentEvent {
  return {
    id: "e1",
    kind: "published",
    actorKind: "person",
    actorId: "u1",
    actorName: "Ana",
    occurredAt: "2026-10-14T09:00:00.000Z",
    fromState: null,
    toState: null,
    note: null,
    versionNo: null,
    payload: null,
    parts: [],
    ...overrides,
  };
}

describe("partsText", () => {
  it("names languages, then the shared fields, joined as a sentence", () => {
    expect(partsText(["es"], languageName)).toBe("Spanish");
    expect(partsText(["en", "es"], languageName)).toBe("English and Spanish");
    expect(partsText([SHARED_PART, "en", "es"], languageName)).toBe(
      "English, Spanish and shared fields"
    );
    expect(partsText([SHARED_PART], languageName)).toBe("Shared fields");
  });
});

describe("changeSummary", () => {
  it("names up to three fields, then two and a count", () => {
    expect(changeSummary([])).toBe("No fields changed");
    expect(changeSummary(["Title"])).toBe("Title");
    expect(changeSummary(["Title", "Body"])).toBe("Title and Body");
    expect(changeSummary(["Title", "Body", "Slug"])).toBe(
      "Title, Body and Slug"
    );
    expect(changeSummary(["Title", "Body", "Slug", "Hero"])).toBe(
      "Title, Body and 2 more"
    );
  });
});

describe("eventSentence", () => {
  it("says what a field rewrite changed, and names a plugin acting for a person", () => {
    const rewrite = (payload: Record<string, unknown>) =>
      eventSentence(event({ kind: "field-rewritten", payload }), partsLabel);
    expect(rewrite({ field: "layout", copies: ["live"] })).toBe(
      "Rewrote layout on the live copy"
    );
    expect(rewrite({ field: "layout", copies: ["live", "draft"] })).toBe(
      "Rewrote layout on the live copy and its draft"
    );
    expect(
      rewrite({
        field: "layout",
        copies: ["live", "draft:en", "draft:es"],
        plugin: "page-builder",
      })
    ).toBe("Rewrote layout on the live copy and 2 drafts via page-builder");
    expect(rewrite({ field: "layout", copies: ["draft"] })).toBe(
      "Rewrote layout in its draft only"
    );
  });

  it("names a plugin acting on its own behalf as the rewrite's actor", () => {
    expect(
      eventActor(
        event({
          kind: "field-rewritten",
          actorKind: "plugin",
          actorId: "page-builder",
          actorName: "page-builder",
        })
      )
    ).toEqual({ kind: "plugin", name: "page-builder" });
  });

  it("says what each kind of event did, and to what", () => {
    expect(
      eventSentence(event({ kind: "unpublished", parts: ["en"] }), partsLabel)
    ).toBe("Unpublished English");
    expect(
      eventSentence(
        event({ kind: "published", parts: ["en", "es"] }),
        partsLabel
      )
    ).toBe("Published English and Spanish");
    expect(eventSentence(event({ kind: "draft-discarded" }), partsLabel)).toBe(
      "Discarded the draft"
    );
    expect(
      eventSentence(
        event({ kind: "sent-for-review", parts: ["es"] }),
        partsLabel
      )
    ).toBe("Sent for review · Spanish");
  });
});

describe("eventActor", () => {
  it("names the system, and says when no one was recorded", () => {
    expect(eventActor(event({ actorKind: "system", actorName: null }))).toEqual(
      { kind: "system", name: "System" }
    );
    expect(eventActor(event({ actorName: null }))).toEqual({
      kind: "person",
      name: "Not recorded",
    });
  });

  it("names the agent that acted for the person, and keeps it once the person is erased", () => {
    expect(
      eventActor(
        event({ actorName: "Sara Malik", actorAgentName: "Claude Code" })
      )
    ).toEqual({ kind: "person", name: "Claude Code, for Sara Malik" });
    // The person's name is erased with them (or was never recorded); the
    // agent's, which names software, stays, so the event still says an agent
    // did it, and claims nothing about why the person is not named.
    expect(
      eventActor(event({ actorName: null, actorAgentName: "Claude Code" }))
    ).toEqual({
      kind: "person",
      name: "Claude Code, for someone not recorded",
    });
    // An agent uses a key; it does not act on the key's behalf.
    expect(
      eventActor(
        event({
          actorKind: "apiKey",
          actorName: "Deploy key",
          actorAgentName: "Cursor",
        })
      )
    ).toEqual({ kind: "apiKey", name: "Cursor, with Deploy key" });
    // An event from a server that does not record agents reads as before.
    expect(eventActor(event({ actorName: "Sara Malik" }))).toEqual({
      kind: "person",
      name: "Sara Malik",
    });
  });
});

describe("versionActor", () => {
  it("names a person's own version by the person alone", () => {
    expect(
      versionActor({
        createdBy: "u1",
        author: { kind: "person", id: "u1", name: "Sara Malik" },
      })
    ).toEqual({ kind: "person", name: "Sara Malik" });
  });

  it("names the agent that wrote a version for the person", () => {
    expect(
      versionActor({
        createdBy: "u1",
        author: {
          kind: "person",
          id: "u1",
          name: "Sara Malik",
          agentName: "Claude Code",
        },
      })
    ).toEqual({ kind: "person", name: "Claude Code, for Sara Malik" });
    // The agent's name outlives the person's.
    expect(
      versionActor({
        createdBy: "u1",
        author: {
          kind: "person",
          id: "u1",
          name: null,
          agentName: "Claude Code",
        },
      })
    ).toEqual({
      kind: "person",
      name: "Claude Code, for someone not recorded",
    });
  });
});

describe("removedCount", () => {
  it("reads the count from a removal, and nothing from anything else", () => {
    expect(
      removedCount(event({ kind: "versions-removed", payload: { count: 4 } }))
    ).toBe(4);
    expect(removedCount(event({ kind: "versions-removed" }))).toBeNull();
    expect(removedCount(event({ kind: "published" }))).toBeNull();
  });
});

describe("retentionLine", () => {
  it("states the limit, or that every version is kept", () => {
    expect(retentionLine(false)).toBe("Every version is kept.");
    expect(retentionLine(50)).toMatch(/^The newest 50 versions are kept/);
  });
});

describe("dayHeading", () => {
  const now = new Date(2026, 9, 20, 12, 0);
  it("says today and yesterday, and dates the rest", () => {
    expect(dayHeading("2026-10-20", now)).toBe("Today");
    expect(dayHeading("2026-10-19", now)).toBe("Yesterday");
    expect(dayHeading("2026-10-14", now)).not.toMatch(/Today|Yesterday|2026/);
    expect(dayHeading("2025-10-14", now)).toMatch(/2025/);
  });
});

describe("fieldLabels", () => {
  it("names the fields an editor wrote, by label, and leaves the system's columns out", () => {
    expect(
      fieldLabels([
        { name: "summary", label: "Summary", kind: "text" },
        { name: "firstPublishedAt", kind: "unknown", reason: "system" },
        { name: "oldField", kind: "unknown", reason: "removed" },
      ])
    ).toEqual(["Summary", "oldField"]);
  });
});

describe("versionName", () => {
  const now = new Date("2026-10-20T12:00:00");

  it("names a named version by its name, quoted", () => {
    expect(
      versionName(
        {
          versionNo: 3,
          label: "Launch copy",
          createdAt: "2026-10-02T14:02:00",
        },
        now
      )
    ).toBe("“Launch copy”");
  });

  it("names an unnamed version by its day and time, never its number", () => {
    const name = versionName(
      { versionNo: 3, label: null, createdAt: "2026-10-02T14:02:00" },
      now
    );
    expect(name).toBe(versionTime("2026-10-02T14:02:00", now));
    expect(name).toContain(timeOfDay("2026-10-02T14:02:00"));
    expect(name).not.toMatch(/version|3\b/i);
  });

  it("adds the year only when it is not this one", () => {
    expect(versionTime("2026-10-02T14:02:00", now)).not.toMatch(/2026/);
    expect(versionTime("2025-10-02T14:02:00", now)).toMatch(/2025/);
  });

  it("falls back to the number when nothing else is known", () => {
    expect(versionName({ versionNo: 3 })).toBe("version 3");
  });
});
