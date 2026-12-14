import { NextlyError } from "@nextlyhq/plugin-sdk";
import { describe, expect, it, vi } from "vitest";

import { guardedFetch, type FetchFunction } from "./guarded-fetch";

/** A transport that records every request it is handed and answers 200. */
function recordingTransport(): {
  transport: FetchFunction;
  calls: Array<{ url: string; init: RequestInit | undefined }>;
} {
  const calls: Array<{ url: string; init: RequestInit | undefined }> = [];
  const transport = vi.fn<FetchFunction>(async (input, init) => {
    calls.push({
      url: input instanceof Request ? input.url : String(input),
      init,
    });
    return new Response("{}", { status: 200 });
  });
  return { transport, calls };
}

const ALLOWED = new Set(["https://api.openai.com", "http://localhost:11434"]);

async function reasonOf(promise: Promise<unknown>): Promise<unknown> {
  try {
    await promise;
  } catch (error) {
    return NextlyError.is(error) ? error.logContext?.reason : error;
  }
  return undefined;
}

describe("the guarded fetch", () => {
  it("hands a request for a configured address to the transport, redirects refused", async () => {
    const { transport, calls } = recordingTransport();
    const fetch = guardedFetch(ALLOWED, transport);
    await fetch("https://api.openai.com/v1/responses", { method: "POST" });
    expect(calls).toHaveLength(1);
    expect(calls[0]?.url).toBe("https://api.openai.com/v1/responses");
    expect(calls[0]?.init).toMatchObject({ method: "POST", redirect: "error" });
  });

  it.each([
    ["another host", "https://evil.example/v1/responses"],
    ["the same host on another port", "https://api.openai.com:8443/v1"],
    ["the same host over plain http", "http://api.openai.com/v1"],
    [
      "a host the configured one merely starts",
      "https://api.openai.com.evil.example/v1",
    ],
  ])("refuses %s before it leaves the process", async (_label, url) => {
    const { transport, calls } = recordingTransport();
    const fetch = guardedFetch(ALLOWED, transport);
    expect(await reasonOf(fetch(url))).toBe("ai-address-not-configured");
    expect(calls).toHaveLength(0);
  });

  it("reads the address from a URL and from a Request as well as a string", async () => {
    const { transport, calls } = recordingTransport();
    const fetch = guardedFetch(ALLOWED, transport);
    await fetch(new URL("http://localhost:11434/v1/chat/completions"));
    expect(await reasonOf(fetch(new Request("https://evil.example/v1")))).toBe(
      "ai-address-not-configured"
    );
    expect(calls.map(call => call.url)).toEqual([
      "http://localhost:11434/v1/chat/completions",
    ]);
  });
});
