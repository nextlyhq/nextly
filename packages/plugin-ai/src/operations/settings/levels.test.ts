/**
 * The AI settings' operations, as the plugin contributes them: each change is a site-settings
 * change (`change`, a chat yes, never the approval page), the summary is a read, and changing
 * where data is sent (a role's model and its fallback) is held at `change` too. None spends AI,
 * reaches outside the site, or is seen by chat apps; each asks for "Manage AI settings" and runs
 * on this machine and on a live site's door. The key's save takes the key only as a secret input.
 *
 * What separates the declaration from a plausible broken one: a change left at `read` (no
 * approval asked), one raised to `critical` (sent to the approval page, refused on a live site),
 * a settings operation exposed to chat apps, a key taken as a plain field (a `--key` flag), and
 * the operations never reaching the plugin's contributions.
 */
import { AI_SETTINGS_SUMMARY_SCHEMA } from "@nextlyhq/plugin-sdk";
import { describe, expect, it } from "vitest";
import { z } from "zod";

import { aiPlugin } from "../../plugin";

import { SENDS_TO_ANOTHER_PROVIDER } from "./operations";

/** The settings' operations of a site with OpenAI configured, the suggestions' aside. */
function contributed() {
  const plugin = aiPlugin({ providers: [{ kind: "openai" }] });
  return (plugin.contributes?.operations ?? []).filter(
    op => !op.id.startsWith("ai.suggestions.")
  );
}

const CHANGES = [
  "ai.roles.set",
  "ai.roles.clear",
  "ai.budgets.set",
  "ai.keys.save",
  "ai.keys.remove",
];

describe("the AI settings' operations", () => {
  it("are contributed under core's ai noun, the summary and each change", () => {
    expect(contributed().map(op => op.id)).toEqual(["ai.settings", ...CHANGES]);
    for (const op of contributed()) expect(op.command[0]).toBe("ai");
  });

  it("read the summary, and change settings at the change level, never critical", () => {
    const levels = Object.fromEntries(
      contributed().map(op => [op.id, op.level])
    );
    expect(levels["ai.settings"]).toBe("read");
    for (const id of CHANGES) expect(levels[id]).toBe("change");
    for (const op of contributed()) expect(op.raise ?? []).toEqual([]);
  });

  it("hold changing where data is sent at the change level", () => {
    expect(SENDS_TO_ANOTHER_PROVIDER).toEqual(["ai.roles.set"]);
    for (const id of SENDS_TO_ANOTHER_PROVIDER) {
      expect(contributed().find(op => op.id === id)?.level).toBe("change");
    }
  });

  it("spend no AI, reach nothing outside, ask for Manage AI settings, and stay off the chat door", () => {
    for (const op of contributed()) {
      expect(op.effects.spendsAi).toBe(false);
      expect(op.effects.outside).toBe(false);
      expect(op.permission).toEqual({
        kind: "permission",
        name: "manage-ai-settings",
      });
      expect([...op.doors]).toEqual(["local", "site"]);
      expect(op.chatExposed ?? false).toBe(false);
      expect(op.dryRun).toBe(op.level !== "read");
    }
  });

  it("take a key only as a secret input, and no other field as one", () => {
    const secrets = Object.fromEntries(
      contributed().map(op => [op.id, op.secretInputs ?? []])
    );
    expect(secrets["ai.keys.save"]).toEqual([
      { field: "key", env: "NEXTLY_AI_KEY" },
    ]);
    for (const [id, list] of Object.entries(secrets)) {
      if (id !== "ai.keys.save") expect(list).toEqual([]);
    }
  });
});

describe("the settings summary operation's published output", () => {
  /** A summary as the plugin answers it, every field filled. */
  const SUMMARY = {
    providers: [
      {
        id: "openai",
        kind: "openai",
        key: "environment",
        variable: "OPENAI_API_KEY",
        proposed: { fast: "gpt-6-luna" },
      },
    ],
    kinds: [
      {
        kind: "openai",
        keyOnly: true,
        configLines: ['ai({ providers: [{ kind: "openai" }] }),'],
      },
    ],
    roles: {
      fast: null,
      writer: null,
      vision: null,
      embedding: null,
      image: null,
    },
    storedKeys: true,
    budgets: [],
    month: "2026-12",
    spentMicroUsd: 0,
  };

  it("describes every field a summary carries, kinds included, as core reads it", async () => {
    const show = contributed().find(op => op.id === "ai.settings");
    if (show === undefined) throw new Error("not contributed");
    // Core's own schema, so the operation's output and core's reading can't
    // drift apart; and that schema publishes every field a summary carries.
    expect(show.output).toBe(AI_SETTINGS_SUMMARY_SCHEMA);
    const json = z.toJSONSchema(AI_SETTINGS_SUMMARY_SCHEMA, { io: "output" });
    expect(Object.keys(json.properties ?? {}).sort()).toEqual(
      Object.keys(SUMMARY).sort()
    );
    const checked = await show.output["~standard"].validate(SUMMARY);
    expect(checked.issues).toBeUndefined();
  });
});
