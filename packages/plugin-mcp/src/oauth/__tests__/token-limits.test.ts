/**
 * The token endpoint's limits and the form they stand behind: what is counted
 * under which key, that no key holds a credential, that only the limit on one
 * credential refuses, and that a form is measured before it is parsed.
 */
import type { LimitEntry, PluginContext } from "@nextlyhq/plugin-sdk";
import { describe, expect, it, vi } from "vitest";

import { admitTokenAttempt, TOKEN_LIMIT_RULES } from "../sign-in/token-limits";
import {
  MAX_TOKEN_REQUEST_BYTES,
  readTokenRequest,
} from "../sign-in/token-request";

type Limits = NonNullable<PluginContext["limits"]>;
type Reservation = Awaited<ReturnType<Limits["reserve"]>>;

const RESOURCE = "https://cms.example.com/admin/api/mcp";
const CREDENTIAL = "nxapp_credential.0.random.tag";
const presented = {
  clientId: "https://chat.example.net/client.json",
  credential: CREDENTIAL,
};
const request = new Request(`${RESOURCE}/oauth/token`, { method: "POST" });

/** A limiter answering `answer`, and every entry it was asked to reserve. */
function limiter(
  address: string | null,
  answer: (entries: readonly LimitEntry[]) => Reservation
) {
  const asked: LimitEntry[] = [];
  const release = vi.fn(async () => ({ status: "done" }) as const);
  const limits = {
    clientKey: () => address,
    reserve: async (entries: readonly LimitEntry[]) => {
      asked.push(...entries);
      return answer(entries);
    },
    release,
  } as unknown as Limits;
  return { limits, asked, release };
}

/** Admitted, each entry with room but those of `full`. */
const admitting =
  (...full: string[]) =>
  (entries: readonly LimitEntry[]): Reservation => ({
    status: "admitted",
    reservation: {
      id: "r",
      at: 0,
      epochs: entries.map(() => "e"),
      entries: entries.map(({ rule, key }) => ({
        rule,
        key,
        hadRoom: !full.includes(rule),
        counted: !full.includes(rule),
      })),
    },
  });

describe("the token endpoint's limits", () => {
  it("count the credential, and failures per client and per address, refusing by the first alone", async () => {
    const { limits, asked } = limiter("192.0.2.1", admitting());
    await admitTokenAttempt(limits, request, presented);
    expect(asked.map(entry => [entry.rule, entry.enforce ?? true])).toEqual([
      ["token-credential", true],
      ["token-failures-per-client", false],
      ["token-failures-per-address", false],
    ]);
    // Every rule reserved on is one the plugin declares.
    for (const { rule } of asked)
      expect(TOKEN_LIMIT_RULES).toHaveProperty(rule);
  });

  it("never hold a credential in a key", async () => {
    const { limits, asked } = limiter("192.0.2.1", admitting());
    await admitTokenAttempt(limits, request, presented);
    for (const { key } of asked) expect(key).not.toContain(CREDENTIAL);
    expect(asked[0]?.key).toMatch(/^[0-9a-f]{64}$/);
  });

  it("count one client apart at each address, and a caller with none for nobody", async () => {
    const keysAt = async (address: string | null) => {
      const { limits, asked } = limiter(address, admitting());
      await admitTokenAttempt(limits, request, presented);
      return asked.map(entry => entry.key);
    };
    const here = await keysAt("192.0.2.1");
    const there = await keysAt("192.0.2.2");
    expect(here[1]).not.toBe(there[1]);
    // Counted together, anyone's failures would be everyone's.
    expect(await keysAt(null)).toHaveLength(1);
  });

  it.each(["token-failures-per-client", "token-failures-per-address"])(
    "let an attempt through when %s is spent, saying so",
    async rule => {
      const { limits } = limiter("192.0.2.1", admitting(rule));
      expect(await admitTokenAttempt(limits, request, presented)).toMatchObject(
        {
          admitted: true,
          attempt: { afterTooManyFailures: true },
        }
      );
    }
  );

  it("give an attempt that worked back to the failures, not to its credential", async () => {
    const { limits, release } = limiter("192.0.2.1", admitting());
    const admission = await admitTokenAttempt(limits, request, presented);
    if (!admission.admitted) throw new Error("the attempt is admitted");
    expect(admission.attempt.afterTooManyFailures).toBe(false);
    await admission.attempt.giveBack();
    expect(release).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ id: "r" }),
      { rules: ["token-failures-per-client", "token-failures-per-address"] }
    );
  });

  it("refuse a credential tried too often, for as long as core says", async () => {
    const { limits } = limiter("192.0.2.1", () => ({
      status: "refused",
      retryAfterMs: 1234,
      refusedBy: ["token-credential"],
      entries: [],
    }));
    expect(await admitTokenAttempt(limits, request, presented)).toEqual({
      admitted: false,
      reason: "too-often",
      retryAfterMs: 1234,
    });
  });

  it("let nothing through when they can't be asked", async () => {
    const { limits } = limiter("192.0.2.1", () => ({ status: "unavailable" }));
    const closed = { admitted: false, reason: "unavailable" };
    expect(await admitTokenAttempt(limits, request, presented)).toEqual(closed);
    expect(await admitTokenAttempt(undefined, request, presented)).toEqual(
      closed
    );
  });
});

describe("a token request's size", () => {
  const FORM = "application/x-www-form-urlencoded";

  /** A body that keeps coming, and what became of it. */
  function endless() {
    let sent = 0;
    const cancel = vi.fn();
    const body = new ReadableStream<Uint8Array>({
      pull(controller) {
        sent += 1024;
        controller.enqueue(new Uint8Array(1024).fill(0x61));
      },
      cancel,
    });
    return { body, cancel, sent: () => sent };
  }

  const post = (body: BodyInit, headers: Record<string, string> = {}) =>
    // `duplex` is what Node asks for beside a body sent as it comes.
    new Request(`${RESOURCE}/oauth/token`, {
      method: "POST",
      headers: { "content-type": FORM, ...headers },
      body,
      duplex: "half",
    } as RequestInit);

  it("is held to a limit while it is read, so an endless one is let go", async () => {
    const { body, cancel, sent } = endless();
    expect(await readTokenRequest(post(body), RESOURCE)).toEqual({
      ok: false,
      error: "invalid_request",
    });
    expect(cancel).toHaveBeenCalledOnce();
    // A chunk or two may already be on its way.
    expect(sent()).toBeLessThanOrEqual(MAX_TOKEN_REQUEST_BYTES + 4 * 1024);
  });

  it("is not read at all when it says it is too long", async () => {
    const { body, cancel, sent } = endless();
    const declared = { "content-length": String(MAX_TOKEN_REQUEST_BYTES + 1) };
    const sized = post(body, declared);
    // The control: the length reaches the reader.
    expect(sized.headers.get("content-length")).toBe(
      declared["content-length"]
    );
    expect(await readTokenRequest(sized, RESOURCE)).toEqual({
      ok: false,
      error: "invalid_request",
    });
    expect(cancel).not.toHaveBeenCalled();
    expect(sent()).toBeLessThan(MAX_TOKEN_REQUEST_BYTES);
  });

  it("is read when it is within the limit", async () => {
    const padding = "x".repeat(MAX_TOKEN_REQUEST_BYTES - 200);
    const read = await readTokenRequest(
      post(
        new URLSearchParams({
          grant_type: "refresh_token",
          client_id: presented.clientId,
          refresh_token: "r",
          ignored: padding,
        }).toString()
      ),
      RESOURCE
    );
    expect(read).toMatchObject({ ok: true, asked: { credential: "r" } });
  });
});
