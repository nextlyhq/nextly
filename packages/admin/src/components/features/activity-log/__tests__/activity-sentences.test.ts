/**
 * What each row says happened: a phrase for every kind core declares, the
 * kind's own label for any other, and a deleted entry never named or linked.
 *
 * @module components/features/activity-log/__tests__/activity-sentences.test
 */
import { fileURLToPath } from "node:url";

import { beforeAll, describe, expect, it } from "vitest";

import {
  AI_ACCESS_LEVEL_LABELS,
  AI_APP_CONNECTORS_LABELS,
} from "nextly/ai-contract";

import type { ActivityLogTarget } from "../activity-log-types";
import { sentenceOf, sentenceText, type Sentence } from "../activity-sentences";

import { agentRead, item, signIn } from "./fixtures";

/**
 * Core's own declarations, read at run time from its source: the admin may
 * not import core's server modules, and a list copied here would drift.
 */
const CORE_AUDIT = "../../../../../../nextly/src/domains/audit/";
const SECURITY_KINDS_FILE = fileURLToPath(
  new URL(`${CORE_AUDIT}security-kinds.ts`, import.meta.url)
);
const SETTINGS_KINDS_FILE = fileURLToPath(
  new URL(`${CORE_AUDIT}settings-activity-namespaces.ts`, import.meta.url)
);

let securityKinds: string[] = [];
let settingsAreas: string[] = [];
beforeAll(async () => {
  const security = (await import(/* @vite-ignore */ SECURITY_KINDS_FILE)) as {
    SECURITY_KINDS: Record<string, unknown>;
  };
  const settings = (await import(/* @vite-ignore */ SETTINGS_KINDS_FILE)) as {
    SETTINGS_ACTIVITY_KINDS: Record<string, unknown>;
  };
  securityKinds = Object.keys(security.SECURITY_KINDS);
  settingsAreas = Object.keys(settings.SETTINGS_ACTIVITY_KINDS);
}, 60_000);

/**
 * The targets each core security kind's rows carry, as the read words them
 * (`securityTargetOf` in core's activity-log-read): a target user's id, an
 * API key's id, or the Single, collection or entry its declared facts name;
 * none for a kind whose facts name nothing.
 */
const PERSON = {
  kind: "user",
  id: "u-omar",
  label: "Omar Haddad",
  exists: true,
} as const;
const COLLECTION = { kind: "collection", slug: "posts" } as const;
const ENTRY = {
  kind: "entry",
  slug: "posts",
  id: "p-1",
  exists: true,
} as const;
const SINGLE = { kind: "single", slug: "home" } as const;
const KEY = {
  kind: "key",
  id: "k-1",
  label: "Till sync",
  exists: true,
} as const;
const SECURITY_TARGETS: Record<string, readonly (ActivityLogTarget | null)[]> =
  {
    "csrf-failed": [null],
    "login-failed": [PERSON, null],
    "login-succeeded": [PERSON],
    "password-changed": [PERSON],
    "preview-link-minted": [SINGLE, COLLECTION, ENTRY],
    "preview-link-revoked": [SINGLE, COLLECTION, ENTRY],
    "preview-links-revoked": [SINGLE, COLLECTION, ENTRY],
    "role-assigned": [PERSON],
    "role-revoked": [PERSON],
    "api-key-created": [KEY],
    "api-key-updated": [KEY],
    "api-key-revoked": [KEY],
    "collection-super-admin-access-changed": [COLLECTION],
    "file.downloaded": [COLLECTION, ENTRY],
    "user-created": [PERSON],
    "user-invited": [PERSON],
    "user-invite-accepted": [PERSON],
    "user-updated": [PERSON],
    "user-deactivated": [PERSON],
    "user-reactivated": [PERSON],
    // A role is named by its facts, never as a target.
    "role-created": [null],
    "role-updated": [null],
    "role-permissions-changed": [null],
    "role-deleted": [null],
    "user-deleted": [
      { kind: "user", id: "u-gone", label: null, exists: false },
    ],
    "audit-retention-changed": [null],
    "activity-log-exported": [null],
    "permission-created": [null],
    "permission-updated": [null],
    "permission-deleted": [null],
    "identity-unlinked": [PERSON],
    "file.uploaded": [COLLECTION, ENTRY],
  };

const names = {
  collection: (slug: string) => (slug === "posts" ? "Blog posts" : slug),
};

const said = (sentence: Sentence) => sentenceText(sentence);

describe("a phrase for every kind core declares", () => {
  it("covers each of core's security kinds, with the target each really has", () => {
    // Every core kind is in the table, so a kind core adds fails here until
    // it is given its target shape and checked.
    expect(Object.keys(SECURITY_TARGETS).sort()).toEqual(
      [...securityKinds].sort()
    );
    for (const [kind, targets] of Object.entries(SECURITY_TARGETS)) {
      for (const target of targets) {
        const sentence = sentenceOf(
          signIn({
            kind: { id: kind, label: `label of ${kind}` },
            what: { action: kind },
            target,
          }),
          names
        );
        expect(sentence.kind, kind).toBe("phrase");
        const named = sentence.kind === "phrase" ? sentence.target : undefined;
        if (target?.kind === "collection") {
          // A security row naming a collection is about the collection
          // itself, never an entry the read left out.
          expect(named, kind).toEqual({
            text: "Blog posts",
            quoted: false,
            gone: false,
            ref: { kind: "collection", slug: "posts" },
          });
        }
      }
    }
  });

  it("covers each of core's settings areas", () => {
    const areas = settingsAreas;
    expect(areas.length).toBeGreaterThan(3);
    for (const area of areas) {
      const sentence = sentenceOf(
        item({
          kind: { id: area, label: `label of ${area}` },
          what: { action: area === "email-deliveries" ? "read" : "update" },
          target: { kind: "settings", slug: area },
        }),
        names
      );
      expect(sentence.kind, area).toBe("phrase");
    }
  });

  it("covers content rows by their event, and agents' reads", () => {
    for (const event of [
      "created",
      "saved",
      "published",
      "unpublished",
      "deleted",
    ]) {
      expect(
        said(sentenceOf(item({ what: { action: "update", event } }), names))
      ).toBe(`${event} “Spring menu launch”`);
    }
    expect(said(sentenceOf(agentRead(), names))).toBe(
      "read entries in menu-items"
    );
  });

  it("says the first start's setup of permissions apart from sample content loaded", () => {
    const run = (kind: string) =>
      sentenceOf(
        item({
          type: { id: "data", label: "Data and system" },
          kind: { id: "system-runs", label: "System runs" },
          what: { action: "run" },
          target: { kind: "settings", slug: "system-runs" },
          facts: { run: kind, outcome: "finished" },
        }),
        names
      );
    expect(said(run("site-setup"))).toBe("set up the site’s permissions");
    expect(said(run("seed"))).toBe("loaded sample content");
  });

  it("says an operation's run by its ID and how it ended, a refusal with why", () => {
    const ran = (facts: Record<string, unknown>) =>
      said(
        sentenceOf(
          item({
            type: { id: "data", label: "Data and system" },
            kind: { id: "operation-runs", label: "Operation runs" },
            what: { action: "run" },
            target: {
              kind: "settings",
              slug: "operation-runs",
              label: "users invite",
            },
            facts,
          }),
          names
        )
      );
    expect(ran({ operation: "users.invite", outcome: "done" })).toBe(
      "ran users.invite: done"
    );
    expect(
      ran({
        operation: "users.invite",
        outcome: "refused",
        reason: "ACTING_PERSON_NOT_PERMITTED",
      })
    ).toBe("ran users.invite: refused (forbidden)");
    expect(ran({ operation: "users.invite", outcome: "held" })).toBe(
      "ran users.invite: held for approval"
    );
    expect(ran({ operation: "users.invite", outcome: "out-of-date" })).toBe(
      "ran users.invite: out of date"
    );
    // A failure's code has no words of its own: the outcome alone.
    expect(
      ran({ operation: "users.invite", outcome: "failed", reason: "DISK_FULL" })
    ).toBe("ran users.invite: failed");
    // A row that kept no ID is named by its command words.
    expect(ran({ outcome: "done" })).toBe("ran users invite: done");
  });

  it("says a background job's run and a scheduled release's run under their own areas", () => {
    const runIn = (area: string, label: string, kind: string) =>
      sentenceOf(
        item({
          type: { id: "data", label: "Data and system" },
          kind: { id: area, label },
          what: { action: "run" },
          target: { kind: "settings", slug: area },
          facts: { run: kind, outcome: "finished" },
        }),
        names
      );
    expect(said(runIn("background-jobs", "Background jobs", "job"))).toBe(
      "ran a background job"
    );
    expect(said(runIn("content-releases", "Releases", "scheduled-run"))).toBe(
      "ran a scheduled release"
    );
  });

  it("says a plugin's email to the owners, and an owner turning one off or on", () => {
    const row = (
      action: "run" | "update",
      facts: Record<string, unknown>,
      label?: string
    ) =>
      said(
        sentenceOf(
          item({
            type: { id: "settings", label: "Settings" },
            kind: {
              id: "plugin-super-admin-emails",
              label: "Plugin emails to owners",
            },
            what: { action },
            target: {
              kind: "settings",
              slug: "plugin-super-admin-emails",
              ...(label === undefined ? {} : { label }),
            },
            facts,
          }),
          names
        )
      );
    const title = "AI tools: AI providers changed";
    expect(row("run", { plugin: "@acme/ai", recipients: 2 }, title)).toBe(
      `emailed 2 owners: ${title}`
    );
    expect(row("run", { recipients: 1 }, title)).toBe(
      `emailed 1 owner: ${title}`
    );
    expect(row("update", { enabled: false }, title)).toBe(
      `turned off the owners' email ${title}`
    );
    expect(row("update", { enabled: true })).toBe("turned on an owners' email");
  });

  it("names every AI access level by core's own label", () => {
    const levels = Object.entries(AI_ACCESS_LEVEL_LABELS);
    expect(levels.length).toBeGreaterThan(3);
    for (const [id, label] of levels) {
      const sentence = sentenceOf(
        item({
          type: { id: "agents", label: "Agents and AI access" },
          kind: { id: "ai-access", label: "AI access" },
          what: { action: "update" },
          target: { kind: "settings", slug: "ai-access" },
          facts: { from: id, to: id },
        }),
        names
      );
      expect(said(sentence), id).toBe(
        `changed AI access from ${label} to ${label}`
      );
    }
  });

  it.each([
    [1, "revoked a connected app or device"],
    [3, "revoked 3 connected apps and devices"],
  ])("says that %i connections were ended", (ended, words) => {
    const sentence = sentenceOf(
      item({
        type: { id: "agents", label: "Agents and AI access" },
        kind: { id: "ai-access", label: "AI access" },
        what: { action: "update" },
        target: { kind: "settings", slug: "ai-access" },
        facts: { setting: "connected-apps-and-devices", ended },
      }),
      names
    );
    expect(said(sentence)).toBe(words);
  });

  it("says a change of who may connect AI apps by core's own labels, an unknown choice left out", () => {
    const changed = (from: string, to: string) =>
      said(
        sentenceOf(
          item({
            type: { id: "agents", label: "Agents and AI access" },
            kind: { id: "ai-access", label: "AI access" },
            what: { action: "update" },
            target: { kind: "settings", slug: "ai-access" },
            facts: { setting: "who-may-connect", from, to },
          }),
          names
        )
      );
    const labels = Object.entries(AI_APP_CONNECTORS_LABELS);
    expect(labels.length).toBe(3);
    for (const [id, label] of labels) {
      expect(changed(id, id), id).toBe(
        `changed who may connect AI apps from ${label} to ${label}`
      );
    }
    expect(changed("unreadable", "super-admins")).toBe(
      "changed who may connect AI apps to Super admins only"
    );
    // A level's id is no choice, though the two share an area.
    expect(changed("off", "full")).toBe("changed who may connect AI apps");
  });

  it("says a change of AI access with the two levels, by their names", () => {
    const changed = (facts: Record<string, unknown>) =>
      said(
        sentenceOf(
          item({
            type: { id: "agents", label: "Agents and AI access" },
            kind: { id: "ai-access", label: "AI access" },
            what: { action: "update" },
            target: { kind: "settings", slug: "ai-access" },
            facts,
          }),
          names
        )
      );
    expect(changed({ from: "off", to: "drafts" })).toBe(
      "changed AI access from Off to Drafts"
    );
    expect(changed({ from: "full", to: "read-only" })).toBe(
      "changed AI access from Full to Read only"
    );
    // A level this admin does not know is left out, never shown as its id.
    expect(changed({ from: "everything", to: "off" })).toBe(
      "changed AI access to Off"
    );
    expect(changed({})).toBe("changed AI access");
  });

  it("reads any other kind by the label the read sent, never blank or a code", () => {
    const sentence = sentenceOf(
      signIn({
        kind: { id: "seo.sitemap-rebuilt", label: "Sitemap rebuilt" },
        what: { action: "seo.sitemap-rebuilt" },
      }),
      names
    );
    expect(sentence).toEqual({ kind: "label", label: "Sitemap rebuilt" });
    expect(said(sentence)).toBe("· Sitemap rebuilt");
  });
});

/** A security row of `kind`, by Sara Malik, about `target`, keeping `facts`. */
function securityRow(
  kind: string,
  target: ActivityLogTarget | null,
  facts?: Record<string, unknown>
) {
  return signIn({
    kind: { id: kind, label: `label of ${kind}` },
    what: { action: kind },
    target,
    ...(facts ? { facts } : { facts: undefined }),
  });
}

const saidOf = (
  kind: string,
  target: ActivityLogTarget | null,
  facts?: Record<string, unknown>
) => said(sentenceOf(securityRow(kind, target, facts), names));

describe("a change to a person's account", () => {
  it("adds a person, or names one who made their own account once, by how it came to be", () => {
    expect(saidOf("user-created", PERSON, { via: "admin" })).toBe(
      "added Omar Haddad"
    );
    expect(saidOf("user-created", PERSON, { via: "plugin" })).toBe(
      "added Omar Haddad"
    );
    expect(saidOf("user-created", null)).toBe("added a user");
    // Who signed up is also the account: never "Omar Haddad added Omar Haddad".
    expect(saidOf("user-created", PERSON, { via: "signup" })).toBe("signed up");
    expect(saidOf("user-created", PERSON, { via: "external" })).toBe(
      "joined through a login provider"
    );
    expect(saidOf("user-created", PERSON, { via: "setup" })).toBe(
      "set up the site’s first account"
    );
  });

  it("invites a person, and the person takes the invitation up", () => {
    expect(saidOf("user-invited", PERSON)).toBe("invited Omar Haddad");
    expect(saidOf("user-invited", null)).toBe("invited a user");
    expect(saidOf("user-invite-accepted", PERSON)).toBe(
      "accepted their invitation"
    );
  });

  it("lists the details a change moved by name, never a value", () => {
    expect(
      saidOf("user-updated", PERSON, { changed: ["name", "emailVerified"] })
    ).toBe("changed the details of Omar Haddad: name, email verified");
    expect(saidOf("user-updated", PERSON)).toBe(
      "changed the details of Omar Haddad"
    );
    expect(saidOf("user-updated", null, { changed: ["image"] })).toBe(
      "changed a user’s details: image"
    );
  });

  it("switches an account off and on", () => {
    expect(saidOf("user-deactivated", PERSON)).toBe("deactivated Omar Haddad");
    expect(saidOf("user-reactivated", PERSON)).toBe("reactivated Omar Haddad");
    expect(saidOf("user-deactivated", null)).toBe("deactivated a user");
    expect(saidOf("user-reactivated", null)).toBe("reactivated a user");
  });
});

describe("a change to a role", () => {
  const EDITOR = { roleId: "r-7", role: "content-editor" };

  it("names the role it made, by its name where the reader may list roles", () => {
    expect(saidOf("role-created", null, EDITOR)).toBe(
      "created the role Content editor"
    );
    expect(
      said(
        sentenceOf(securityRow("role-created", null, EDITOR), {
          ...names,
          role: id => (id === "r-7" ? "Content Editor (EU)" : undefined),
        })
      )
    ).toBe("created the role Content Editor (EU)");
    expect(saidOf("role-created", null)).toBe("created a role");
  });

  it("lists a role's details that moved, and says its inherited roles moved without naming them", () => {
    expect(
      saidOf("role-updated", null, {
        ...EDITOR,
        changed: ["name", "description"],
        inheritsAdded: ["author"],
      })
    ).toBe(
      "changed the role Content editor: name, description, inherited roles"
    );
    expect(
      saidOf("role-updated", null, { ...EDITOR, inheritsRemoved: ["author"] })
    ).toBe("changed the role Content editor: inherited roles");
  });

  it("counts the permissions a save gave and took", () => {
    expect(
      saidOf("role-permissions-changed", null, {
        ...EDITOR,
        added: ["read-posts", "update-posts", "create-posts"],
        removed: ["delete-posts"],
      })
    ).toBe(
      "changed the permissions of the role Content editor: 3 permissions given, 1 permission taken away"
    );
    expect(
      saidOf("role-permissions-changed", null, {
        ...EDITOR,
        added: [],
        removed: ["delete-posts", "publish-posts"],
      })
    ).toBe(
      "changed the permissions of the role Content editor: 2 permissions taken away"
    );
  });

  it("says how many held a role it deleted", () => {
    expect(saidOf("role-deleted", null, { ...EDITOR, holders: 4 })).toBe(
      "deleted the role Content editor, held by 4 people"
    );
    expect(saidOf("role-deleted", null, { ...EDITOR, holders: 1 })).toBe(
      "deleted the role Content editor, held by 1 person"
    );
    expect(saidOf("role-deleted", null, { ...EDITOR, holders: 0 })).toBe(
      "deleted the role Content editor, held by nobody"
    );
    expect(saidOf("role-deleted", null, EDITOR)).toBe(
      "deleted the role Content editor"
    );
  });
});

describe("a change to a webhook", () => {
  /** A webhook row as the read sends it: the area, never the endpoint's name. */
  const webhookRow = (
    action: string,
    extra: Partial<Parameters<typeof item>[0]> = {}
  ) =>
    item({
      type: { id: "settings", label: "Settings" },
      kind: { id: "webhooks", label: "Webhooks" },
      what: { action },
      target: { kind: "settings", slug: "webhooks" },
      ...extra,
    });
  const saidHook = (
    action: string,
    extra: Partial<Parameters<typeof item>[0]> = {}
  ) => said(sentenceOf(webhookRow(action, extra), names));

  it("adds and deletes a webhook", () => {
    expect(saidHook("create")).toBe("added a webhook");
    expect(saidHook("delete")).toBe("deleted a webhook");
  });

  it("lists the fields a change moved by name", () => {
    expect(saidHook("update", { changedFields: ["url", "headers"] })).toBe(
      "changed a webhook: URL, headers"
    );
    expect(saidHook("update", { changedFields: ["name", "eventTypes"] })).toBe(
      "changed a webhook: name, events"
    );
    expect(saidHook("update")).toBe("changed a webhook");
  });

  it("says each operation in words", () => {
    const by = (operation: string, facts: Record<string, unknown> = {}) =>
      saidHook("update", { facts: { operation, ...facts } });
    expect(by("switched-off")).toBe("switched off a webhook");
    expect(by("switched-on")).toBe("switched on a webhook");
    expect(by("missed-resent", { resent: 12 })).toBe(
      "resent 12 missed events to a webhook"
    );
    expect(by("missed-resent", { resent: 1 })).toBe(
      "resent 1 missed event to a webhook"
    );
    expect(by("missed-resent")).toBe("resent a webhook’s missed events");
    expect(by("missed-declined")).toBe(
      "declined to resend a webhook’s missed events"
    );
    expect(by("secret-rotated")).toBe("rotated a webhook’s signing secret");
    expect(by("old-secrets-expired")).toBe(
      "expired a webhook’s old signing secrets"
    );
  });

  it("says the other fields a switch moved with it, never the switch twice", () => {
    expect(
      saidHook("update", {
        changedFields: ["enabled", "url"],
        facts: { operation: "switched-on" },
      })
    ).toBe("switched on a webhook and changed its URL");
    expect(
      saidHook("update", {
        changedFields: ["enabled"],
        facts: { operation: "switched-off" },
      })
    ).toBe("switched off a webhook");
  });

  it("says why the site switched a webhook off, from the failures it kept, never the status", () => {
    const off = (facts: Record<string, unknown>) =>
      saidHook("update", {
        actor: {
          kind: "system",
          variant: "named",
          source: "system",
          words: "System",
        },
        changedFields: ["enabled"],
        facts: { operation: "switched-off", ...facts },
      });
    expect(off({ failures: 5, status: 503 })).toBe(
      "switched off a webhook after 5 failed deliveries in a row"
    );
    expect(off({ failures: 1 })).toBe(
      "switched off a webhook after 1 failed delivery in a row"
    );
  });

  it("reads an operation this build does not know as a change", () => {
    expect(
      saidHook("update", {
        changedFields: ["url"],
        facts: { operation: "paused-for-review" },
      })
    ).toBe("changed a webhook: URL");
  });

  describe("named by the name its row stored", () => {
    const NAMED = {
      target: { kind: "settings", slug: "webhooks", label: "Order sync" },
    } as const;
    const saidNamed = (
      action: string,
      extra: Partial<Parameters<typeof item>[0]> = {}
    ) => saidHook(action, { ...NAMED, ...extra });
    const byNamed = (operation: string, facts: Record<string, unknown> = {}) =>
      saidNamed("update", { facts: { operation, ...facts } });

    it("names the endpoint it added, changed or deleted", () => {
      expect(saidNamed("create")).toBe("added the webhook Order sync");
      expect(saidNamed("delete")).toBe("deleted the webhook Order sync");
      expect(saidNamed("update", { changedFields: ["url", "headers"] })).toBe(
        "changed the webhook Order sync: URL, headers"
      );
      expect(saidNamed("update")).toBe("changed the webhook Order sync");
    });

    it("names the staging switch it changed as the webhook's page does", () => {
      expect(saidNamed("update", { changedFields: ["sendFromStaging"] })).toBe(
        "changed the webhook Order sync: “Send from this staging site”"
      );
    });

    it("names the endpoint in each operation", () => {
      expect(byNamed("switched-off")).toBe(
        "switched off the webhook Order sync"
      );
      expect(byNamed("switched-off", { failures: 5 })).toBe(
        "switched off the webhook Order sync after 5 failed deliveries in a row"
      );
      expect(byNamed("switched-on")).toBe("switched on the webhook Order sync");
      expect(byNamed("missed-resent", { resent: 12 })).toBe(
        "resent 12 missed events to the webhook Order sync"
      );
      expect(byNamed("missed-resent")).toBe(
        "resent the missed events of the webhook Order sync"
      );
      expect(byNamed("missed-declined")).toBe(
        "declined to resend the missed events of the webhook Order sync"
      );
      expect(byNamed("secret-rotated")).toBe(
        "rotated the signing secret of the webhook Order sync"
      );
      expect(byNamed("old-secrets-expired")).toBe(
        "expired the old signing secrets of the webhook Order sync"
      );
      expect(
        saidNamed("update", {
          changedFields: ["enabled", "url"],
          facts: { operation: "switched-on" },
        })
      ).toBe("switched on the webhook Order sync and changed its URL");
    });

    it("draws the name as the sentence's target, plain, never linked and never gone", () => {
      const sentence = sentenceOf(webhookRow("delete", NAMED), names);
      expect(sentence).toEqual({
        kind: "phrase",
        verb: "deleted the webhook",
        target: { text: "Order sync", quoted: false, gone: false },
      });
    });

    it("says a webhook where the row stored no name, or an empty one", () => {
      expect(
        saidHook("create", {
          target: { kind: "settings", slug: "webhooks", label: "" },
        })
      ).toBe("added a webhook");
    });
  });
});

describe("a person's Retry or Cancel of a background job", () => {
  const saidJob = (facts: Record<string, unknown>) =>
    said(
      sentenceOf(
        item({
          type: { id: "data", label: "Data and system" },
          kind: { id: "background-jobs", label: "Background jobs" },
          what: { action: "update" },
          target: { kind: "settings", slug: "background-jobs" },
          facts,
        }),
        names
      )
    );

  it("says each action, with the attempts the job had made", () => {
    expect(saidJob({ operation: "retried", attempts: 3 })).toBe(
      "retried a background job after 3 attempts"
    );
    expect(saidJob({ operation: "cancelled", attempts: 1 })).toBe(
      "cancelled a background job after 1 attempt"
    );
    expect(saidJob({ operation: "cancelled", attempts: 0 })).toBe(
      "cancelled a background job"
    );
    expect(saidJob({ operation: "cancel-requested", attempts: 1 })).toBe(
      "asked a running background job to stop after this attempt"
    );
  });

  it("reads an operation this build does not know as a change", () => {
    expect(saidJob({ operation: "paused" })).toBe("changed Background jobs");
  });

  it("names the job by the type its row stored", () => {
    const named = (facts: Record<string, unknown>) =>
      said(
        sentenceOf(
          item({
            type: { id: "data", label: "Data and system" },
            kind: { id: "background-jobs", label: "Background jobs" },
            what: { action: "update" },
            target: {
              kind: "settings",
              slug: "background-jobs",
              label: "test:import",
            },
            facts,
          }),
          names
        )
      );
    expect(named({ operation: "retried", attempts: 3 })).toBe(
      "retried the background job test:import after 3 attempts"
    );
    expect(named({ operation: "cancel-requested", attempts: 1 })).toBe(
      "asked the running background job test:import to stop after this attempt"
    );
  });
});

describe("a person's change to a release", () => {
  const saidRelease = (action: string, facts?: Record<string, unknown>) =>
    said(
      sentenceOf(
        item({
          kind: { id: "content-releases", label: "Releases" },
          what: { action },
          target: { kind: "settings", slug: "content-releases" },
          ...(facts ? { facts } : {}),
        }),
        names
      )
    );
  const member = (
    scopeKind: string,
    scopeSlug: string,
    action = "publish"
  ) => ({
    scopeKind,
    scopeSlug,
    entryId: "p-1",
    locale: null,
    action,
  });

  it("says each change in words, naming an entry by its collection, never its title", () => {
    expect(saidRelease("create", { state: "draft" })).toBe("created a release");
    expect(saidRelease("update", { operation: "scheduled" })).toBe(
      "scheduled a release"
    );
    expect(saidRelease("update", { operation: "rescheduled" })).toBe(
      "rescheduled a release"
    );
    expect(saidRelease("update", { operation: "publish-now" })).toBe(
      "asked for a release to publish now"
    );
    expect(saidRelease("update", { operation: "cancelled" })).toBe(
      "cancelled a release"
    );
    expect(
      saidRelease("update", {
        operation: "member-added",
        member: member("collection", "posts"),
      })
    ).toBe("added an entry in Blog posts to a release");
    expect(
      saidRelease("update", {
        operation: "member-removed",
        member: member("single", "home"),
      })
    ).toBe("took home out of a release");
    expect(
      saidRelease("update", {
        operation: "member-action-changed",
        member: {
          ...member("collection", "posts", "unpublish"),
          from: "publish",
        },
      })
    ).toBe("set an entry in Blog posts to be unpublished by a release");
    expect(
      saidRelease("update", {
        operation: "member-action-changed",
        member: { ...member("collection", "posts"), from: "unpublish" },
      })
    ).toBe("set an entry in Blog posts to be published by a release");
  });

  it("names the release by the title its row stored", () => {
    const named = (action: string, facts?: Record<string, unknown>) =>
      said(
        sentenceOf(
          item({
            kind: { id: "content-releases", label: "Releases" },
            what: { action },
            target: {
              kind: "settings",
              slug: "content-releases",
              label: "Spring launch",
            },
            ...(facts ? { facts } : {}),
          }),
          names
        )
      );
    expect(named("create", { state: "draft" })).toBe(
      "created the release Spring launch"
    );
    expect(named("update", { operation: "publish-now" })).toBe(
      "asked for the release Spring launch to publish now"
    );
    expect(
      named("update", {
        operation: "member-added",
        member: member("collection", "posts"),
      })
    ).toBe("added an entry in Blog posts to the release Spring launch");
  });

  it("keeps the words a rename and a deletion had", () => {
    expect(saidRelease("update")).toBe("changed Releases");
    expect(saidRelease("delete")).toBe("removed from Releases");
  });
});

describe("a Schema Builder save", () => {
  const saidSave = (
    action: string,
    extra: Partial<Parameters<typeof item>[0]> = {}
  ) =>
    said(
      sentenceOf(
        item({
          type: { id: "data", label: "Data and system" },
          kind: { id: "schema", label: "Schema" },
          what: { action },
          target: { kind: "settings", slug: "schema" },
          ...extra,
        }),
        names
      )
    );

  it("names the kind of type a save created or deleted", () => {
    expect(saidSave("create", { facts: { kind: "collection" } })).toBe(
      "created a collection"
    );
    expect(saidSave("create", { facts: { kind: "single" } })).toBe(
      "created a Single"
    );
    expect(saidSave("delete", { facts: { kind: "component" } })).toBe(
      "deleted a component"
    );
    expect(saidSave("delete")).toBe("deleted a content type");
  });

  it("counts the fields a save added, removed and changed, and names the settings it moved", () => {
    expect(
      saidSave("update", {
        changedFields: ["fields", "status"],
        facts: {
          kind: "collection",
          fieldsAdded: ["summary", "heroImage"],
          fieldsRemoved: ["legacyId"],
        },
      })
    ).toBe(
      "changed a collection: 2 fields added, 1 field removed; settings: status"
    );
    expect(
      saidSave("update", {
        changedFields: ["fields"],
        facts: { kind: "single", fieldsChanged: ["title"] },
      })
    ).toBe("changed a Single: 1 field changed");
  });

  it("says a save that only moved fields changed their order, and one that only moved settings names them", () => {
    expect(
      saidSave("update", {
        changedFields: ["fields"],
        facts: { kind: "collection" },
      })
    ).toBe("changed a collection: field order");
    expect(
      saidSave("update", {
        changedFields: ["versionsMaxPerDoc"],
        facts: { kind: "collection" },
      })
    ).toBe("changed the settings of a collection: versions max per doc");
  });

  it("names the type by the name its row stored", () => {
    const named = (label: string) => ({
      target: { kind: "settings", slug: "schema", label } as const,
    });
    expect(
      saidSave("create", { ...named("Posts"), facts: { kind: "collection" } })
    ).toBe("created the collection Posts");
    expect(
      saidSave("delete", { ...named("Hero"), facts: { kind: "component" } })
    ).toBe("deleted the component Hero");
    expect(saidSave("delete", named("Legacy"))).toBe(
      "deleted the content type Legacy"
    );
    expect(
      saidSave("update", {
        ...named("Posts"),
        changedFields: ["fields", "status"],
        facts: { kind: "collection", fieldsAdded: ["summary"] },
      })
    ).toBe("changed the collection Posts: 1 field added; settings: status");
    expect(
      saidSave("update", {
        ...named("Home page"),
        changedFields: ["status"],
        facts: { kind: "single" },
      })
    ).toBe("changed the settings of the Single Home page: status");
  });
});

describe("what a sentence names", () => {
  it("names a person who exists with no name set, and never calls them deleted", () => {
    const sentence = sentenceOf(
      signIn({
        kind: { id: "role-assigned", label: "Role given" },
        what: { action: "role-assigned" },
        target: { kind: "user", id: "u-x", label: null, exists: true },
        facts: { role: "editor" },
      }),
      names
    );
    expect(sentence.kind === "phrase" && sentence.target).toEqual({
      text: "a person with no name set",
      quoted: false,
      gone: false,
      ref: { kind: "user", id: "u-x" },
    });
  });

  it("names a role by its name where the reader may list roles, else by its slug made readable", () => {
    const row = signIn({
      kind: { id: "role-assigned", label: "Role given" },
      what: { action: "role-assigned" },
      target: {
        kind: "user",
        id: "u-omar",
        label: "Omar Haddad",
        exists: true,
      },
      facts: { role: "content-editor", roleId: "r-7" },
    });
    expect(said(sentenceOf(row, names))).toBe(
      "gave Omar Haddad the role Content editor"
    );
    expect(
      said(
        sentenceOf(row, {
          ...names,
          role: id => (id === "r-7" ? "Content Editor (EU)" : undefined),
        })
      )
    ).toBe("gave Omar Haddad the role Content Editor (EU)");
  });

  it("says an export of the log in the format it was made in", () => {
    const exported = (facts?: Record<string, unknown>) =>
      said(
        sentenceOf(
          signIn({
            kind: {
              id: "activity-log-exported",
              label: "Activity log exported",
            },
            what: { action: "activity-log-exported" },
            target: null,
            ...(facts ? { facts } : {}),
          }),
          names
        )
      );
    expect(exported({ format: "json" })).toBe(
      "exported the activity log as JSON"
    );
    expect(exported()).toBe("exported the activity log");
  });

  it("gives a role and the person it went to", () => {
    const sentence = sentenceOf(
      signIn({
        kind: { id: "role-assigned", label: "Role given" },
        what: { action: "role-assigned" },
        target: {
          kind: "user",
          id: "u-omar",
          label: "Omar Haddad",
          exists: true,
        },
        facts: { role: "Editor" },
      }),
      names
    );
    expect(said(sentence)).toBe("gave Omar Haddad the role Editor");
  });

  it("names a deleted entry by its collection alone, and never links it", () => {
    const sentence = sentenceOf(
      item({
        what: { action: "delete", event: "deleted" },
        target: { kind: "entry", slug: "posts", exists: false },
      }),
      names
    );
    expect(sentence.kind === "phrase" && sentence.target).toEqual({
      text: "an entry in Blog posts",
      quoted: false,
      gone: true,
    });
  });

  it("names a content row the read gave only a collection by that collection, unlinked and never as deleted", () => {
    const sentence = sentenceOf(
      item({ target: { kind: "collection", slug: "posts" } }),
      names
    );
    expect(sentence.kind === "phrase" && sentence.target).toEqual({
      text: "an entry in Blog posts",
      quoted: false,
      gone: false,
    });
  });

  it("links an entry that exists, quoted by its title", () => {
    const sentence = sentenceOf(item(), names);
    expect(sentence.kind === "phrase" && sentence.target).toEqual({
      text: "Spring menu launch",
      quoted: true,
      gone: false,
      ref: { kind: "entry", slug: "posts", id: "post-1" },
    });
  });
});

describe("the changes a person makes to access, files and the site's settings", () => {
  it("names a permission's definition by slug, a sign-in provider unlinked, and an upload's outcome", () => {
    const security = (
      kind: string,
      facts: Record<string, unknown>,
      target: ActivityLogTarget | null = null
    ) =>
      said(
        sentenceOf(
          signIn({
            kind: { id: kind, label: kind },
            what: { action: kind },
            target,
            facts,
          }),
          names
        )
      );
    expect(
      security("permission-created", { permission: "delete-widgets" })
    ).toBe("created the permission delete-widgets");
    expect(security("permission-updated", {})).toBe("changed a permission");
    expect(
      security("identity-unlinked", { provider: "acme-sso" }, PERSON)
    ).toBe("unlinked the sign-in provider acme-sso from Omar Haddad");
    expect(security("file.uploaded", { outcome: "ready" }, COLLECTION)).toBe(
      "uploaded a private file to Blog posts"
    );
    expect(security("file.uploaded", { outcome: "rejected" }, COLLECTION)).toBe(
      "had a private file rejected in Blog posts"
    );
  });

  it("names the user fields and the languages by what changed, not as the site's settings", () => {
    const setting = (action: string, facts: Record<string, unknown>) =>
      said(
        sentenceOf(
          item({
            kind: { id: "settings", label: "Settings" },
            what: { action },
            target: { kind: "settings", slug: "settings" },
            facts,
          }),
          names
        )
      );
    expect(setting("create", { area: "user-fields" })).toBe(
      "added a user field"
    );
    expect(setting("delete", { area: "user-fields" })).toBe(
      "removed a user field"
    );
    expect(
      setting("update", {
        area: "languages",
        operation: "add",
        languages: ["de", "en"],
      })
    ).toBe("added a language (de, en)");
    expect(
      setting("update", { area: "languages", operation: "setDefault" })
    ).toBe("changed the default language");
    // The site's general settings keep their own wording.
    expect(setting("update", { area: "general" })).toBe("changed Settings");
  });
});

describe("an agent's call of a tool", () => {
  /** What the list says of a call with `facts`, a read unless told otherwise. */
  const said = (facts: Record<string, unknown>, action = "read") =>
    sentenceText(
      sentenceOf(
        item({
          kind:
            action === "read"
              ? { id: "agent-read", label: "Agent reads" }
              : { id: "operation-runs", label: "Operation runs" },
          what: { action },
          target: {
            kind: "settings",
            slug: "operation-runs",
            label: String(facts.tool ?? ""),
          },
          facts: { requestId: "r-1", ...facts },
        }),
        { collection: slug => slug }
      )
    );

  it("says which tool and how it ended, a refused read as refused", () => {
    const tool = "get_review_state";
    expect(said({ tool, outcome: "done" })).toBe(
      "called get_review_state: done"
    );
    expect(said({ tool, outcome: "refused", reason: "NOT_FOUND" })).toBe(
      "called get_review_state: refused (not found)"
    );
    expect(said({ tool, outcome: "refused", reason: "SOMETHING_NEW" })).toBe(
      "called get_review_state: refused"
    );
    expect(said({ tool, outcome: "failed", reason: "INTERNAL_ERROR" })).toBe(
      "called get_review_state: failed"
    );
  });

  it("says that a change without an answer may have finished", () => {
    expect(
      said(
        {
          tool: "submit_for_review",
          outcome: "unknown",
          reason: "TOOL_TIMED_OUT",
        },
        "run"
      )
    ).toBe("called submit_for_review: may have finished");
  });

  it("says how many more were refused than have rows, and not that a tool isn't there", () => {
    const facts = { outcome: "refused", furtherRefused: 1_204 };
    expect(said(facts)).toBe("had 1,204 more calls refused");
    expect(said({ ...facts, furtherRefused: 1 })).toBe(
      "had 1 more call refused"
    );
  });

  it("says that a tool isn't there, and leaves an operation's own read as it reads", () => {
    expect(said({ outcome: "refused", reason: "NOT_FOUND" })).toBe(
      "called a tool the site doesn’t have: refused (not found)"
    );
    expect(
      said({ requestId: undefined, operation: "content.list", outcome: "done" })
    ).toBe("read entries in Agent reads");
  });
});
