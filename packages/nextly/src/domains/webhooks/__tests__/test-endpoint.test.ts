/**
 * A test send reports what came back without the address: its result goes to
 * a screen, and the address is never read back, since it often carries the
 * receiver's key.
 */
import { describe, expect, it } from "vitest";

import type { DeliverTransport } from "../deliver";
import { generateWebhookSecret } from "../secret";
import { runEndpointProbe } from "../test-endpoint";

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
