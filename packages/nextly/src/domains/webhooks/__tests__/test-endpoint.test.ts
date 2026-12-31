/**
 * A test send reports what came back without the address or the endpoint's
 * stored header values: its result goes to a screen, and neither is ever read
 * back, since each often carries the receiver's key.
 */
import { describe, expect, it } from "vitest";

import type { DeliverTransport } from "../deliver";
import { generateWebhookSecret } from "../secret";
import { runEndpointProbe } from "../test-endpoint";
import { REDACTED_HEADER_VALUE } from "../types";

/** A chat service's address: the key is the path's tail and the query. */
const KEYED_URL =
  "https://hooks.example.com/services/T0001/B0001/k3yInThePath?token=s3cret";

function probe(transport: DeliverTransport) {
  return runEndpointProbe({
    webhookId: "w1",
    url: KEYED_URL,
    secrets: [generateWebhookSecret()],
    pingId: "ping_1",
    transport,
  });
}

/** Neither key-bearing part of the address anywhere in the result. */
function expectNoKey(result: unknown): void {
  const text = JSON.stringify(result);
  expect(text).not.toContain("k3yInThePath");
  expect(text).not.toContain("s3cret");
}

describe("a test send's result", () => {
  it("leaves the address out of a reply that echoes it", async () => {
    const result = await probe(
      async url => new Response(`no route for ${url}`, { status: 404 })
    );

    expect(result.delivered).toBe(false);
    expect(result.statusCode).toBe(404);
    expect(result.responseSnippet).toContain("hooks.example.com");
    expectNoKey(result);
  });

  it("leaves the address out of a transport error that quotes it", async () => {
    const result = await probe(async url => {
      throw new Error(`request to ${url} failed, reason: socket hang up`);
    });

    expect(result.delivered).toBe(false);
    expect(result.error).toContain("hooks.example.com");
    expectNoKey(result);
  });
});

describe("a test send's result, for an endpoint with stored headers", () => {
  /** A receiver's credential, sent as a stored header. */
  const CREDENTIAL = "Bearer receiver-credential-0123456789";

  function probeWithHeaders(transport: DeliverTransport) {
    return runEndpointProbe({
      webhookId: "w1",
      url: "https://hooks.example.com/in",
      headers: { Authorization: CREDENTIAL },
      secrets: [generateWebhookSecret()],
      pingId: "ping_1",
      transport,
    });
  }

  it("leaves the stored values out of a reply that echoes the request's headers", async () => {
    const sent: Record<string, string>[] = [];
    const result = await probeWithHeaders(async (_url, options) => {
      sent.push(options.headers);
      return new Response(JSON.stringify({ headers: options.headers }), {
        status: 200,
      });
    });

    // The receiver was sent the value, so its echo held it to hand back.
    expect(sent[0]?.Authorization).toBe(CREDENTIAL);
    expect(result.delivered).toBe(true);
    expect(result.responseSnippet).toContain(REDACTED_HEADER_VALUE);
    expect(JSON.stringify(result)).not.toContain("receiver-credential");
  });

  it("leaves the stored values out of a transport error that quotes them", async () => {
    const result = await probeWithHeaders(async (_url, options) => {
      throw new Error(`refused header ${options.headers.Authorization}`);
    });

    expect(result.delivered).toBe(false);
    expect(result.error).toBe(`refused header ${REDACTED_HEADER_VALUE}`);
  });

  it("reports the send, and nothing of the reply, where a stored value cannot be read", async () => {
    const result = await runEndpointProbe({
      webhookId: "w1",
      url: "https://hooks.example.com/in",
      secrets: [generateWebhookSecret()],
      pingId: "ping_1",
      headers: { "X-Value": 4711 } as unknown as Record<string, string>,
      transport: async () => new Response("got anything", { status: 200 }),
    });
    expect(result.delivered).toBe(true);
    expect(result.responseSnippet).toBe(REDACTED_HEADER_VALUE);
  });
});
