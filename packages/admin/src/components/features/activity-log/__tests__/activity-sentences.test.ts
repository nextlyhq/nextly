/**
 * What each row says happened: a phrase for every kind core declares, the
 * kind's own label for any other, and a deleted entry never named or linked.
 *
 * @module components/features/activity-log/__tests__/activity-sentences.test
 */
import { fileURLToPath } from "node:url";

import { beforeAll, describe, expect, it } from "vitest";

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

const names = {
  collection: (slug: string) => (slug === "posts" ? "Blog posts" : slug),
};

const said = (sentence: Sentence) => sentenceText(sentence);

describe("a phrase for every kind core declares", () => {
  it("covers each of core's security kinds", () => {
    const kinds = securityKinds;
    expect(kinds.length).toBeGreaterThan(10);
    for (const kind of kinds) {
      const sentence = sentenceOf(
        signIn({
          kind: { id: kind, label: `label of ${kind}` },
          what: { action: kind },
        }),
        names
      );
      expect(sentence.kind, kind).toBe("phrase");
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

describe("what a sentence names", () => {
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
        target: {
          kind: "entry",
          slug: "posts",
          id: "p-9",
          label: "Summer brunch 2025",
          exists: false,
        },
      }),
      names
    );
    expect(sentence.kind === "phrase" && sentence.target).toEqual({
      text: "an entry in Blog posts",
      quoted: false,
      gone: true,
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
