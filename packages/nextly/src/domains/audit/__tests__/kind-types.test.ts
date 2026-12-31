/**
 * Every kind of row core writes has a Type and a label, declared where the
 * kind is declared, and every reader places a row by that declaration.
 *
 * Walks the declarations themselves (the security kinds, the settings
 * namespaces and the content rows), so a kind added to one of them is held
 * to this without being listed here, and checks that the lists read from
 * them (the security kinds' union, the dotted kinds, the namespaces) hold
 * exactly what they declare.
 */
import { describe, expect, it } from "vitest";

import { OPERATION_RUN_ACTIVITY_COLLECTION } from "../../../operations/run/activity";
import { AI_ACCESS_ACTIVITY_COLLECTION } from "../../command-door/ai-access-activity";
import { EMAIL_DELIVERY_ACTIVITY_COLLECTION } from "../../email/address-search-activity";
import { PLUGIN_SUPER_ADMIN_EMAIL_ACTIVITY_COLLECTION } from "../../email/plugin-super-admin-email";
import { EMAIL_PROVIDER_ACTIVITY_COLLECTION } from "../../email/provider-activity";
import { EMAIL_TEMPLATE_ACTIVITY_COLLECTION } from "../../email/template-activity";
import { PLUGIN_SETTINGS_ACTIVITY_COLLECTION } from "../../plugins/settings-activity";
import { RELEASE_ACTIVITY_COLLECTION } from "../../releases/release-activity";
import { SCHEMA_ACTIVITY_COLLECTION } from "../../schema/builder-save/schema-activity";
import { WEBHOOK_ACTIVITY_COLLECTION } from "../../webhooks/webhook-activity";
import { WORKFLOW_SETTINGS_ACTIVITY_COLLECTION } from "../../workflows/workflow-settings-api";
import {
  ACTIVITY_TYPE_LABELS,
  ACTIVITY_TYPES,
  isActivityType,
  type ActivityKindDeclaration,
} from "../activity-types";
import { securityKindReadRule } from "../activity-log-access";
import { CORE_DOTTED_AUDIT_KINDS } from "../core-dotted-kinds";
import { activityRowKindReading, auditKindReading } from "../kind-readings";
import { CONTENT_ACTIVITY_KINDS } from "../record-activity";
import { SECURITY_KINDS } from "../security-kinds";
import {
  SETTINGS_ACTIVITY_KINDS,
  SETTINGS_ACTIVITY_NAMESPACES,
} from "../settings-activity-namespaces";
import {
  BACKGROUND_JOB_ACTIVITY_COLLECTION,
  SYSTEM_RUN_ACTIVITY_COLLECTION,
} from "../system-run";

/** Every core kind with the declaration it was given, by where it lives. */
const CORE_KINDS: Array<[string, ActivityKindDeclaration]> = [
  ...Object.entries(SECURITY_KINDS).map(
    ([kind, d]) => [`audit:${kind}`, d] as [string, ActivityKindDeclaration]
  ),
  ...Object.entries(SETTINGS_ACTIVITY_KINDS).map(
    ([kind, d]) => [`settings:${kind}`, d] as [string, ActivityKindDeclaration]
  ),
  ...Object.entries(CONTENT_ACTIVITY_KINDS).map(
    ([kind, d]) => [`content:${kind}`, d] as [string, ActivityKindDeclaration]
  ),
];

describe("the six Types", () => {
  it("are the six, in the order a reader is shown them, with their names", () => {
    expect(ACTIVITY_TYPES.map(type => ACTIVITY_TYPE_LABELS[type])).toEqual([
      "Content",
      "Settings",
      "People and access",
      "Sign-ins and security",
      "Agents and AI access",
      "Data and system",
    ]);
  });
});

describe("every core kind declares its Type and label", () => {
  it("walks a kind of every kind of row", () => {
    // The instrument's own control: a walk that found nothing would pass
    // every case below. Counted from the merged lists rather than written
    // down, so a namespace added on another branch needs no edit here; the
    // floor keeps an empty list from passing.
    const namespaces = SETTINGS_ACTIVITY_NAMESPACES.length;
    expect(namespaces).toBeGreaterThanOrEqual(10);
    expect(CORE_KINDS.length).toBe(
      Object.keys(SECURITY_KINDS).length +
        namespaces +
        Object.keys(CONTENT_ACTIVITY_KINDS).length
    );
  });

  it.each(CORE_KINDS)("%s has one of the six Types and a label", (_, d) => {
    expect(isActivityType(d.type)).toBe(true);
    expect(d.label.trim()).toBe(d.label);
    expect(d.label.length).toBeGreaterThan(0);
    expect(d.label.length).toBeLessThanOrEqual(80);
  });

  it.each(CORE_KINDS)("%s declares its facts as plain names", (_, d) => {
    for (const fact of d.facts) expect(fact).toMatch(/^[a-zA-Z][a-zA-Z0-9]*$/);
    expect(new Set(d.facts).size).toBe(d.facts.length);
  });

  it("gives no two core kinds the same label, so a reader can tell them apart", () => {
    const labels = CORE_KINDS.map(([, d]) => d.label);
    expect(new Set(labels).size).toBe(labels.length);
  });

  it("files the kinds readers rely on finding in a given Type there", () => {
    // Placements a reader relies on; a declaration moving one of these is a
    // change of meaning, not of wording.
    expect(SECURITY_KINDS["login-failed"].type).toBe("security");
    expect(SECURITY_KINDS["csrf-failed"].type).toBe("security");
    expect(SECURITY_KINDS["preview-link-minted"].type).toBe("security");
    expect(SECURITY_KINDS["file.downloaded"].type).toBe("security");
    expect(SECURITY_KINDS["collection-super-admin-access-changed"].type).toBe(
      "people"
    );
    expect(SECURITY_KINDS["role-assigned"].type).toBe("people");
    expect(SECURITY_KINDS["role-revoked"].type).toBe("people");
    expect(SECURITY_KINDS["user-deleted"].type).toBe("people");
    expect(SECURITY_KINDS["api-key-created"].type).toBe("people");
    expect(SECURITY_KINDS["user-created"].type).toBe("people");
    expect(SECURITY_KINDS["role-permissions-changed"].type).toBe("people");
    expect(SECURITY_KINDS["permission-created"].type).toBe("people");
    expect(SECURITY_KINDS["permission-updated"].type).toBe("people");
    expect(SECURITY_KINDS["permission-deleted"].type).toBe("people");
    expect(SECURITY_KINDS["identity-unlinked"].type).toBe("people");
    expect(SETTINGS_ACTIVITY_KINDS.webhooks.type).toBe("settings");
    expect(SETTINGS_ACTIVITY_KINDS["email-providers"].type).toBe("settings");
    expect(SETTINGS_ACTIVITY_KINDS["email-deliveries"].type).toBe("data");
    expect(SETTINGS_ACTIVITY_KINDS["content-releases"].type).toBe("content");
    expect(CONTENT_ACTIVITY_KINDS.collection.type).toBe("content");
    expect(CONTENT_ACTIVITY_KINDS.single.type).toBe("content");
  });
});

describe("the lists read from the declarations", () => {
  it("names every namespace a settings writer files under, and nothing else", () => {
    const writers = new Set([
      EMAIL_PROVIDER_ACTIVITY_COLLECTION,
      EMAIL_TEMPLATE_ACTIVITY_COLLECTION,
      PLUGIN_SETTINGS_ACTIVITY_COLLECTION,
      WORKFLOW_SETTINGS_ACTIVITY_COLLECTION,
      RELEASE_ACTIVITY_COLLECTION,
      EMAIL_DELIVERY_ACTIVITY_COLLECTION,
      WEBHOOK_ACTIVITY_COLLECTION,
      SCHEMA_ACTIVITY_COLLECTION,
      SYSTEM_RUN_ACTIVITY_COLLECTION,
      BACKGROUND_JOB_ACTIVITY_COLLECTION,
      OPERATION_RUN_ACTIVITY_COLLECTION,
      AI_ACCESS_ACTIVITY_COLLECTION,
      PLUGIN_SUPER_ADMIN_EMAIL_ACTIVITY_COLLECTION,
    ]);
    expect([...SETTINGS_ACTIVITY_NAMESPACES].sort()).toEqual(
      [...writers].sort()
    );
    expect([...SETTINGS_ACTIVITY_NAMESPACES].sort()).toEqual(
      Object.keys(SETTINGS_ACTIVITY_KINDS).sort()
    );
  });

  it("reserves exactly the declared security kinds that hold a dot", () => {
    expect([...CORE_DOTTED_AUDIT_KINDS]).toEqual([
      "file.downloaded",
      "file.uploaded",
    ]);
  });
});

/** A person's update, naming no agent: the columns an agent's read is told by. */
const BY_A_PERSON = {
  action: "update",
  agentName: null,
  agentSessionId: null,
} as const;

describe("a stored row is placed by its kind's declaration", () => {
  it.each(Object.entries(SECURITY_KINDS))("a security row of %s", (kind, d) => {
    expect(auditKindReading(kind)).toEqual({ type: d.type, label: d.label });
  });

  it.each(Object.entries(SETTINGS_ACTIVITY_KINDS))(
    "a settings row of %s, and one written before subject_kind existed",
    (namespace, d) => {
      const reading = { type: d.type, label: d.label };
      expect(
        activityRowKindReading({
          ...BY_A_PERSON,
          subjectKind: "settings",
          collection: namespace,
        })
      ).toEqual(reading);
      expect(
        activityRowKindReading({
          ...BY_A_PERSON,
          subjectKind: null,
          collection: namespace,
        })
      ).toEqual(reading);
    }
  );

  it("an entry's row, a Single's, and an older entry row with no subject_kind", () => {
    expect(
      activityRowKindReading({
        ...BY_A_PERSON,
        subjectKind: "collection",
        collection: "posts",
      })
    ).toEqual({ type: "content", label: "Entries" });
    expect(
      activityRowKindReading({
        ...BY_A_PERSON,
        subjectKind: "single",
        collection: "footer",
      })
    ).toEqual({ type: "content", label: "Singles" });
    expect(
      activityRowKindReading({
        ...BY_A_PERSON,
        subjectKind: null,
        collection: "posts",
      })
    ).toEqual({ type: "content", label: "Entries" });
  });

  it("a kind nothing declares is Data and system, under its raw name", () => {
    expect(auditKindReading("acme.thing-happened")).toEqual({
      type: "data",
      label: "acme.thing-happened",
    });
    expect(
      activityRowKindReading({
        ...BY_A_PERSON,
        subjectKind: "settings",
        collection: "not-declared",
      })
    ).toEqual({ type: "data", label: "not-declared" });
    expect(
      activityRowKindReading({
        ...BY_A_PERSON,
        subjectKind: "media",
        collection: "uploads",
      })
    ).toEqual({ type: "data", label: "media" });
  });
});

describe("an agent's read is filed under Agents and AI access", () => {
  it("whatever it read, named by the agent or, without a name, by its session", () => {
    const agents = { type: "agents", label: "Agent reads" };
    expect(
      activityRowKindReading({
        action: "read",
        agentName: "Claude Code",
        agentSessionId: null,
        subjectKind: "collection",
        collection: "posts",
      })
    ).toEqual(agents);
    expect(
      activityRowKindReading({
        action: "read",
        agentName: null,
        agentSessionId: "0b1c2d3e-4f50-4617-8899-aabbccddeeff",
        subjectKind: "settings",
        collection: "email-deliveries",
      })
    ).toEqual(agents);
  });

  it("but a person's recorded read keeps its namespace's Type, and an agent's change keeps its own", () => {
    expect(
      activityRowKindReading({
        action: "read",
        agentName: null,
        agentSessionId: null,
        subjectKind: "settings",
        collection: "email-deliveries",
      })
    ).toEqual({
      type: SETTINGS_ACTIVITY_KINDS["email-deliveries"].type,
      label: SETTINGS_ACTIVITY_KINDS["email-deliveries"].label,
    });
    expect(
      activityRowKindReading({
        action: "update",
        agentName: "Claude Code",
        agentSessionId: null,
        subjectKind: "collection",
        collection: "posts",
      })
    ).toEqual({ type: "content", label: "Entries" });
  });
});

describe("who reads each security kind", () => {
  it.each(Object.keys(SECURITY_KINDS))(
    "%s is read by a rule of its own, not by the fall-through",
    kind => {
      // A kind added to the declarations without a read rule would be shown
      // to owners alone by default, without anyone having decided so.
      expect(securityKindReadRule(kind)).toBeDefined();
    }
  );

  it("names no rule for a kind nothing declares", () => {
    // The control: a lookup that answered for every string would pass above.
    expect(securityKindReadRule("not-a-kind")).toBeUndefined();
  });
});
