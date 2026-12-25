/**
 * The email to the site's owners when the config adds an AI provider or
 * changes one's address: the package asks core through `ctx.notify` with the
 * declared event, words that name providers by id and kind alone, and a key
 * that names the change, and reports a send that should have gone and didn't.
 *
 * What separates it from a plausible broken one: an email or key that carries
 * an address or its hash, a key that names the start rather than the change
 * (so a provider taken out and put back at the same address emails again), a
 * key that misses a new address (so it never emails again), and a refused or
 * invalid send that goes unreported.
 */
import { createHash } from "node:crypto";

import type {
  PluginContext,
  SuperAdminEmailInput,
  SuperAdminEmailResult,
} from "@nextlyhq/plugin-sdk";
import { describe, expect, it, vi } from "vitest";

import { resolveOptions, type AIProviderOptions } from "../options";

import {
  PROVIDER_CHANGE_EMAIL,
  providerChangeDedupeKey,
  providerChangeEmailBody,
  sendProviderChangeEmail,
} from "./provider-change-email";
import { changeBetween, seenSetOf } from "./provider-changes";

const OPENAI: AIProviderOptions = { kind: "openai" };
const MISTRAL: AIProviderOptions = { kind: "mistral" };
/**
 * An address carrying a credential in its path, as some gateways take one.
 * Plainly fake, so a secret scanner doesn't read the fixture as a real key.
 */
const PATH_CREDENTIAL = "path-credential-placeholder";
const LOCAL: AIProviderOptions = {
  kind: "openai-compatible",
  id: "ollama",
  baseURL: `https://models.example.com/${PATH_CREDENTIAL}/v1`,
};
const MOVED: AIProviderOptions = {
  ...LOCAL,
  baseURL: `https://other.example.com/${PATH_CREDENTIAL}/v1`,
};

const setOf = (...providers: AIProviderOptions[]) =>
  seenSetOf(resolveOptions({ providers }));

/** The change from `before` to `after`, and the set it led to. */
function changed(before: AIProviderOptions[], after: AIProviderOptions[]) {
  const now = setOf(...after);
  return { change: changeBetween(setOf(...before), now), now };
}

/** A context whose `notify` answers `result`, with what it was asked and warned. */
function contextAnswering(result: SuperAdminEmailResult | undefined) {
  const asked: SuperAdminEmailInput[] = [];
  const warn = vi.fn();
  const ctx = {
    notify:
      result === undefined
        ? undefined
        : {
            superAdmins: (input: SuperAdminEmailInput) => {
              asked.push(input);
              return Promise.resolve(result);
            },
          },
    logger: { warn, info: vi.fn(), debug: vi.fn(), error: vi.fn() },
  } as unknown as PluginContext;
  return { ctx, asked, warn };
}

describe("the providers-changed email's declaration", () => {
  it("is one event with plain one-line words and the most core allows a day", () => {
    expect(PROVIDER_CHANGE_EMAIL).toEqual({
      event: "providers-changed",
      label: "AI providers changed in the config",
      why: "Content may now be sent to an AI provider or address it was not sent to before.",
      perDay: 3,
    });
  });
});

describe("asking core to email the owners", () => {
  it("sends the declared event once, naming the added provider by id and kind, linking the Activity log", async () => {
    const { change, now } = changed([OPENAI], [OPENAI, MISTRAL]);
    const { ctx, asked, warn } = contextAnswering({
      status: "queued",
      recipients: 2,
    });
    expect(await sendProviderChangeEmail(ctx, change, now)).toEqual({
      status: "queued",
      recipients: 2,
    });
    expect(asked).toEqual([
      {
        event: PROVIDER_CHANGE_EMAIL,
        subject: "AI providers changed in the config",
        body: providerChangeEmailBody(change),
        dedupeKey: providerChangeDedupeKey(change, now),
        adminPath: "/admin/settings/activity-log",
      },
    ]);
    expect(asked[0].body).toContain("Added: mistral (mistral)");
    expect(asked[0].body).toContain("Address changed: none");
    expect(asked[0].body).toContain("Removed: none");
    expect(warn).not.toHaveBeenCalled();
  });

  it("says so where an earlier start could not send it, with the same key, so the change is still emailed once", async () => {
    const { change, now } = changed([OPENAI], [OPENAI, MISTRAL]);
    const { ctx, asked } = contextAnswering({
      status: "queued",
      recipients: 1,
    });
    await sendProviderChangeEmail(ctx, change, now);
    await sendProviderChangeEmail(ctx, change, now, true);
    expect(asked[0].body).toContain("changed at the latest start");
    expect(asked[1].body).toContain("changed at an earlier start");
    expect(asked[1].body).toContain("Added: mistral (mistral)");
    expect(asked[1].dedupeKey).toBe(asked[0].dedupeKey);
  });

  it("names a re-addressed provider, never its address, any part of it, or its hash", async () => {
    const { change, now } = changed([OPENAI, LOCAL], [OPENAI, MOVED]);
    const { ctx, asked } = contextAnswering({
      status: "queued",
      recipients: 1,
    });
    await sendProviderChangeEmail(ctx, change, now);
    const sent = JSON.stringify(asked);
    expect(asked[0].body).toContain(
      "Address changed: ollama (openai-compatible)"
    );
    for (const address of [LOCAL.baseURL, MOVED.baseURL] as string[]) {
      const hash = createHash("sha256").update(address).digest("hex");
      expect(sent).not.toContain(address);
      expect(sent).not.toContain(new URL(address).host);
      expect(sent).not.toContain(hash);
      expect(sent).not.toContain(hash.slice(0, 16));
    }
    expect(sent).not.toContain(PATH_CREDENTIAL);
  });

  it.each([
    [{ status: "skipped", reason: "not-production" }],
    [{ status: "skipped", reason: "held" }],
    [{ status: "skipped", reason: "duplicate" }],
    [{ status: "skipped", reason: "turned-off" }],
  ] as const)("stays quiet when core skips it: %o", async result => {
    const { change, now } = changed([OPENAI], [OPENAI, MISTRAL]);
    const { ctx, warn } = contextAnswering(result);
    expect(await sendProviderChangeEmail(ctx, change, now)).toEqual(result);
    expect(warn).not.toHaveBeenCalled();
  });

  it.each([
    [
      { status: "refused", reason: "rate-limited", retryAfterMs: 1000 },
      { status: "refused", why: "rate-limited" },
    ],
    [
      { status: "invalid", problem: "body-has-link" },
      { status: "invalid", problem: "body-has-link" },
    ],
    [{ status: "unavailable" }, { status: "unavailable" }],
  ] as const)(
    "warns, by status and reason, when core didn't send it: %o",
    async (result, facts) => {
      const { change, now } = changed([OPENAI], [OPENAI, MISTRAL]);
      const { ctx, warn } = contextAnswering(result);
      expect(await sendProviderChangeEmail(ctx, change, now)).toEqual(result);
      expect(warn).toHaveBeenCalledTimes(1);
      expect(warn.mock.calls[0][1]).toEqual({
        reason: "ai-provider-change-email-not-sent",
        ...facts,
      });
      // Never the email's words.
      expect(JSON.stringify(warn.mock.calls)).not.toContain("mistral");
    }
  );

  it("warns and answers unavailable where the context has no notify", async () => {
    const { change, now } = changed([OPENAI], [OPENAI, MISTRAL]);
    const { ctx, warn } = contextAnswering(undefined);
    expect(await sendProviderChangeEmail(ctx, change, now)).toEqual({
      status: "unavailable",
    });
    expect(warn).toHaveBeenCalledTimes(1);
  });
});

describe("the key that names a change", () => {
  it("is the same for the same providers at the same addresses, in any order, within core's 128 characters", () => {
    const a = changed([OPENAI], [OPENAI, MISTRAL, LOCAL]);
    const b = changed([OPENAI], [LOCAL, MISTRAL, OPENAI]);
    const key = providerChangeDedupeKey(a.change, a.now);
    expect(providerChangeDedupeKey(b.change, b.now)).toBe(key);
    expect(key.length).toBeLessThanOrEqual(128);
  });

  it("is the same when a provider taken out comes back at the same address", () => {
    const first = changed([OPENAI], [OPENAI, MISTRAL]);
    const again = changed([OPENAI, LOCAL], [OPENAI, LOCAL, MISTRAL]);
    expect(providerChangeDedupeKey(again.change, again.now)).toBe(
      providerChangeDedupeKey(first.change, first.now)
    );
  });

  it("differs for a new address, another kind under the same id, or another provider", () => {
    const keys = [
      changed([OPENAI], [OPENAI, LOCAL]),
      changed([OPENAI], [OPENAI, MOVED]),
      changed([OPENAI, LOCAL], [OPENAI, MOVED]),
      changed([OPENAI], [OPENAI, MISTRAL]),
      changed([OPENAI], [OPENAI, { kind: "anthropic", id: "mistral" }]),
    ].map(({ change, now }) => providerChangeDedupeKey(change, now));
    // Added at an address and re-addressed to it name the same new state.
    expect(keys[1]).toBe(keys[2]);
    expect(new Set([keys[0], keys[1], keys[3], keys[4]]).size).toBe(4);
  });
});
