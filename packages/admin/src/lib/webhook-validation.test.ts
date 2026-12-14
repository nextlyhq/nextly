import { describe, expect, it } from "vitest";

import type { WebhookEndpointSummary } from "@admin/types/webhooks";

import {
  toCreateInput,
  toFormValues,
  toUpdateInput,
  webhookFormSchema,
  type WebhookFormValues,
} from "./webhook-validation";

const base: WebhookFormValues = {
  name: "Orders",
  url: "https://example.com/hooks",
  allEvents: false,
  eventTypes: ["entry.created"],
  headers: [],
  clearExistingHeaders: false,
  enabled: true,
  hasSavedUrl: false,
  sendFromStaging: null,
};

/** The edit form of a saved endpoint: its address field starts empty. */
const edited: WebhookFormValues = { ...base, url: "", hasSavedUrl: true };

const endpoint: WebhookEndpointSummary = {
  id: "wh_1",
  name: "Orders",
  urlPrefix: "https://example.com/hooks",
  enabled: true,
  eventTypes: ["entry.created"],
  headers: null,
  secretPrefix: "whsec_ab",
  secrets: [
    {
      prefix: "whsec_ab",
      isPrimary: true,
      createdAt: "2026-07-24T00:00:00.000Z",
      expiresAt: null,
    },
  ],
  createdBy: "u1",
  createdAt: "2026-07-24T00:00:00.000Z",
  updatedAt: "2026-07-24T00:00:00.000Z",
  failing: null,
  switchedOff: null,
};

describe("webhookFormSchema", () => {
  it("accepts a valid form", () => {
    expect(webhookFormSchema.safeParse(base).success).toBe(true);
  });

  it("requires a name and caps its length", () => {
    expect(webhookFormSchema.safeParse({ ...base, name: "" }).success).toBe(
      false
    );
    expect(
      webhookFormSchema.safeParse({ ...base, name: "a".repeat(256) }).success
    ).toBe(false);
  });

  it("requires a valid https url within 2048 chars", () => {
    expect(
      webhookFormSchema.safeParse({ ...base, url: "not a url" }).success
    ).toBe(false);
    expect(
      webhookFormSchema.safeParse({
        ...base,
        url: `https://e.com/${"x".repeat(2048)}`,
      }).success
    ).toBe(false);
    // Only HTTPS — the delivery transport refuses other schemes.
    expect(
      webhookFormSchema.safeParse({ ...base, url: "http://example.com/hook" })
        .success
    ).toBe(false);
  });

  it("requires at least one event type unless allEvents", () => {
    expect(
      webhookFormSchema.safeParse({ ...base, eventTypes: [] }).success
    ).toBe(false);
    expect(
      webhookFormSchema.safeParse({ ...base, allEvents: true, eventTypes: [] })
        .success
    ).toBe(true);
  });

  it("rejects reserved, malformed, redacted, and duplicate headers", () => {
    const withHeader = (name: string, value: string): WebhookFormValues => ({
      ...base,
      headers: [{ name, value }],
    });
    expect(
      webhookFormSchema.safeParse(withHeader("webhook-id", "x")).success
    ).toBe(false);
    expect(
      webhookFormSchema.safeParse(withHeader("Content-Type", "x")).success
    ).toBe(false);
    expect(
      webhookFormSchema.safeParse(withHeader("Bad Name", "x")).success
    ).toBe(false);
    expect(
      webhookFormSchema.safeParse(withHeader("X-Token", "<redacted>")).success
    ).toBe(false);
    expect(
      webhookFormSchema.safeParse({
        ...base,
        headers: [
          { name: "X-Token", value: "a" },
          { name: "x-token", value: "b" },
        ],
      }).success
    ).toBe(false);
  });

  it("accepts an empty header value (the server does too)", () => {
    expect(
      webhookFormSchema.safeParse({
        ...base,
        headers: [{ name: "X-Token", value: "" }],
      }).success
    ).toBe(true);
  });
});

describe("toCreateInput", () => {
  it("maps allEvents to the wildcard and omits empty headers", () => {
    const out = toCreateInput({ ...base, allEvents: true, eventTypes: [] });
    expect(out.eventTypes).toEqual(["*"]);
    expect(out.headers).toBeUndefined();
    expect(out).toMatchObject({ name: "Orders", enabled: true });
  });

  it("builds a header record from named rows", () => {
    const out = toCreateInput({
      ...base,
      headers: [{ name: "X-Token", value: "abc" }],
    });
    expect(out.headers).toEqual({ "X-Token": "abc" });
  });
});

describe("toUpdateInput", () => {
  it("sends only changed fields and never touches untouched headers", () => {
    const out = toUpdateInput(
      { ...edited, name: "Renamed" },
      { original: endpoint }
    );
    expect(out).toEqual({ name: "Renamed" });
    expect("headers" in out).toBe(false);
  });

  it("replaces the header set when rows are entered", () => {
    const out = toUpdateInput(
      { ...edited, headers: [{ name: "X-Token", value: "new" }] },
      { original: endpoint }
    );
    expect(out.headers).toEqual({ "X-Token": "new" });
  });

  it("clears headers when the remove-all flag is set", () => {
    const out = toUpdateInput(
      { ...edited, clearExistingHeaders: true },
      { original: endpoint }
    );
    expect(out.headers).toBeNull();
  });

  it("lets the remove-all flag win over any stale rows", () => {
    const out = toUpdateInput(
      {
        ...edited,
        clearExistingHeaders: true,
        headers: [{ name: "X-Token", value: "stale" }],
      },
      { original: endpoint }
    );
    expect(out.headers).toBeNull();
  });

  it("keeps headers when neither rows nor the clear flag are present", () => {
    const out = toUpdateInput(
      { ...edited, name: "Renamed" },
      {
        original: endpoint,
      }
    );
    expect("headers" in out).toBe(false);
  });
});

describe("the staging switch", () => {
  const staging = { ...endpoint, sendFromStaging: false };

  it("is seeded as the server reads it, and as none where it has none", () => {
    expect(toFormValues(staging).sendFromStaging).toBe(false);
    expect(
      toFormValues({ ...endpoint, sendFromStaging: null }).sendFromStaging
    ).toBeNull();
    // An older server says nothing of it: no switch.
    expect(toFormValues(endpoint).sendFromStaging).toBeNull();
  });

  it("is sent only when it moved", () => {
    const seeded = toFormValues(staging);
    expect(
      toUpdateInput({ ...seeded, sendFromStaging: true }, { original: staging })
    ).toEqual({ sendFromStaging: true });
    expect(
      toUpdateInput({ ...seeded, name: "Renamed" }, { original: staging })
    ).toEqual({ name: "Renamed" });
  });

  it("is never sent from a form that has none", () => {
    expect(
      toUpdateInput(
        { ...edited, sendFromStaging: null },
        { original: { ...endpoint, sendFromStaging: true } }
      )
    ).toEqual({});
  });
});

describe("toFormValues", () => {
  it("starts headers empty and detects the wildcard", () => {
    const values = toFormValues({
      ...endpoint,
      eventTypes: ["*"],
      headers: { "X-Token": "<redacted>" },
    });
    expect(values.allEvents).toBe(true);
    expect(values.eventTypes).toEqual([]);
    // Editable headers start empty; the edit page shows current names read-only.
    expect(values.headers).toEqual([]);
  });
});

describe("the saved address", () => {
  it("is required when there is none, on create", () => {
    const parsed = webhookFormSchema.safeParse({ ...base, url: "" });
    expect(parsed.success).toBe(false);
    expect(parsed.error?.issues.map(issue => issue.message)).toContain(
      "URL is required."
    );
  });

  it("is kept by an empty field on edit, which still checks a typed one", () => {
    expect(webhookFormSchema.safeParse(edited).success).toBe(true);
    expect(
      webhookFormSchema.safeParse({ ...edited, url: "http://example.com/in" })
        .success
    ).toBe(false);
  });

  it("is replaced only by an address typed into the field", () => {
    expect("url" in toUpdateInput(edited, { original: endpoint })).toBe(false);
    expect(
      toUpdateInput(
        { ...edited, url: " https://new.example.com/in " },
        { original: endpoint }
      ).url
    ).toBe("https://new.example.com/in");
  });

  it("is never seeded into the edit form, since the server never sends it", () => {
    const values = toFormValues(endpoint);
    expect(values.url).toBe("");
    expect(values.hasSavedUrl).toBe(true);
  });
});
