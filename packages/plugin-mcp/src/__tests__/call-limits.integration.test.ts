/**
 * How many calls the endpoint takes from one credential, through the real dispatcher and the
 * site's own limit store: what counts, for whom, what a refusal says, and that none of it is
 * taken from the site's REST budget.
 */
import {
  createTestNextly,
  type CreateTestNextlyOptions,
  type TestNextly,
} from "@nextlyhq/plugin-sdk/testing";
import { buildClaims, signAccessToken } from "nextly/auth";
import { defineCollection, text } from "nextly/config";
import { createDynamicHandlers } from "nextly/runtime";
import { afterEach, describe, expect, it } from "vitest";

import { CALL_LIMIT_RULES } from "../limits/call-limits";
import { mcpPlugin } from "../plugin";

import {
  ALLOWED,
  bearer,
  initialize,
  keyGranting,
  listTools,
  ownerOf,
  params,
  payloadOf,
  post,
  refusalOf,
  textOf,
  type Handlers,
} from "./helpers";

type Headers = Record<string, string>;

const READS = CALL_LIMIT_RULES["endpoint-reads"];
const MOST_READS = READS?.type === "window" ? (READS.windows[0]?.max ?? 0) : 0;

const message = (id: number, method: string, rest: object = {}) => ({
  jsonrpc: "2.0",
  id,
  method,
  params: rest,
});
const readCall = (id = 1) =>
  message(id, "tools/call", { name: "get_initial_context", arguments: {} });

describe("the endpoint's limits", () => {
  let current: TestNextly | undefined;

  afterEach(async () => {
    await current?.destroy();
    current = undefined;
  });

  async function boot(
    rateLimit?: CreateTestNextlyOptions["rateLimit"]
  ): Promise<{ handle: TestNextly; handlers: Handlers }> {
    current = await createTestNextly({
      collections: [
        defineCollection({ slug: "posts", fields: [text({ name: "title" })] }),
      ],
      ...(rateLimit ? { rateLimit } : {}),
      plugins: [
        mcpPlugin({ enabled: true, allowedHosts: [ALLOWED, "localhost"] }),
      ],
    });
    return { handle: current, handlers: createDynamicHandlers() };
  }

  /** One request to the endpoint, naming the revision a client opened with. */
  const send = (handlers: Handlers, headers: Headers, body: unknown) =>
    handlers.POST(
      post(body, { "mcp-protocol-version": "2025-11-25", ...headers }),
      params("mcp")
    );

  /** The owner's session, as the admin's browser sends it. */
  async function sessionOfOwner(handle: TestNextly): Promise<Headers> {
    const userId = await ownerOf(handle);
    const token = await signAccessToken(
      buildClaims({
        userId,
        email: "owner@example.com",
        name: "Owner",
        image: null,
        roleIds: [],
        sessionEpoch: 0,
      }),
      process.env.NEXTLY_SECRET ?? ""
    );
    return {
      cookie: `nextly_session=${token}`,
      origin: "http://localhost",
    };
  }

  /** Every status `times` identical requests were answered with, once each. */
  async function statuses(
    handlers: Handlers,
    headers: Headers,
    body: unknown,
    times: number
  ): Promise<number[]> {
    const seen = new Set<number>();
    for (let i = 0; i < times; i += 1) {
      const response = await send(handlers, headers, body);
      seen.add(response.status);
      await response.text();
    }
    return [...seen];
  }

  /** Take reads until `left` are, and expect every one served. */
  async function readUntil(handlers: Handlers, headers: Headers, left: number) {
    // Several calls in one request, so that taking hundreds stays quick.
    for (let taken = 0; taken < MOST_READS - left; ) {
      const now = Math.min(50, MOST_READS - left - taken);
      const response = await send(
        handlers,
        headers,
        Array.from({ length: now }, (_, i) => readCall(i + 1))
      );
      expect(response.headers.get("retry-after")).toBeNull();
      expect(await response.text()).not.toContain("RATE_LIMITED");
      taken += now;
    }
  }

  it("takes 40 reads in a minute", async () => {
    const { handle, handlers } = await boot();
    const { key } = await keyGranting(handle, "forty", ["read-posts"]);
    expect(await statuses(handlers, bearer(key), readCall(), 40)).toEqual([
      200,
    ]);
  });

  it("refuses the read past the limit as a tool error, with when to try again, and serves another key", async () => {
    const { handle, handlers } = await boot();
    const one = bearer((await keyGranting(handle, "one", ["read-posts"])).key);
    const other = bearer(
      (await keyGranting(handle, "other", ["read-posts"])).key
    );
    await readUntil(handlers, one, 1);
    // The control: the last one there is room for is served.
    const last = await send(handlers, one, readCall());
    expect((await payloadOf(last)).result?.isError).not.toBe(true);

    const refused = await send(handlers, one, readCall());
    expect(refused.status).toBe(200);
    const wait = Number(refused.headers.get("retry-after"));
    expect(wait).toBeGreaterThanOrEqual(1);
    // A minute, and at most the thirty-second part of one the store counts it in.
    expect(wait).toBeLessThanOrEqual(62);
    const body = await payloadOf(refused);
    expect(refusalOf(body)).toMatchObject({
      code: "RATE_LIMITED",
      data: { retryAfterSeconds: wait },
    });
    expect(textOf(body)).toContain("300 reads a minute");

    // A client on the 2026 revision is told the same way.
    const modern = await handlers.POST(
      post(
        {
          ...readCall(),
          params: {
            name: "get_initial_context",
            arguments: {},
            _meta: {
              "io.modelcontextprotocol/protocolVersion": "2026-07-28",
              "io.modelcontextprotocol/clientInfo": {
                name: "test-client",
                version: "0.0.0",
              },
              "io.modelcontextprotocol/clientCapabilities": {},
            },
          },
        },
        {
          "mcp-protocol-version": "2026-07-28",
          "mcp-method": "tools/call",
          "mcp-name": "get_initial_context",
          ...one,
        }
      ),
      params("mcp")
    );
    expect(modern.headers.get("retry-after")).not.toBeNull();
    expect(refusalOf(await payloadOf(modern)).code).toBe("RATE_LIMITED");

    // Counted by key: another key, though the same person made it, has all of its own.
    const others = await send(handlers, other, readCall());
    expect((await payloadOf(others)).result?.isError).not.toBe(true);
    // And listing tools is served to the one that is out of reads.
    expect((await listTools(handlers, one)).length).toBeGreaterThan(0);
  });

  it("runs none of a request whose calls don't all fit, and takes nothing for it", async () => {
    const { handle, handlers } = await boot();
    const headers = bearer(
      (await keyGranting(handle, "batch", ["read-posts"])).key
    );
    await readUntil(handlers, headers, 2);
    const refused = await send(handlers, headers, [
      readCall(1),
      readCall(2),
      readCall(3),
    ]);
    expect(refused.headers.get("retry-after")).not.toBeNull();
    const answers = (await refused.text())
      .split("\n")
      .filter(line => line.startsWith("data: ") && line.includes("jsonrpc"));
    expect(answers).toHaveLength(3);
    for (const answer of answers) expect(answer).toContain("RATE_LIMITED");
    // The two there was room for are still there.
    const both = await send(handlers, headers, [readCall(1), readCall(2)]);
    expect(await both.text()).not.toContain("RATE_LIMITED");
  });

  it("leaves what was spent as it was, however many large requests are refused", async () => {
    const { handle, handlers } = await boot();
    const { key } = await keyGranting(handle, "large", ["read-posts"]);
    const headers = bearer(key);
    await readUntil(handlers, headers, 99);
    const hundred = Array.from({ length: 100 }, (_, i) => readCall(i + 1));
    for (let i = 0; i < 3; i += 1) {
      const refused = await send(handlers, headers, hundred);
      expect(await refused.text()).toContain("RATE_LIMITED");
    }
    const fits = await send(handlers, headers, hundred.slice(1));
    expect(await fits.text()).not.toContain("RATE_LIMITED");
    const none = await send(handlers, headers, readCall());
    expect(refusalOf(await payloadOf(none)).code).toBe("RATE_LIMITED");
  });

  it("counts neither the opening request nor listing tools", async () => {
    const { handle, handlers } = await boot();
    const headers = bearer(
      (await keyGranting(handle, "listing", ["read-posts"])).key
    );
    await readUntil(handlers, headers, 1);
    expect(
      await statuses(handlers, headers, message(1, "tools/list"), 100)
    ).toEqual([200]);
    await (await handlers.POST(initialize(headers), params("mcp"))).text();
    // The one read left is still there.
    const read = await send(handlers, headers, readCall());
    expect((await payloadOf(read)).result?.isError).not.toBe(true);
  });

  it("takes nothing from the REST budget of a signed-in person", async () => {
    const { handle, handlers } = await boot();
    const session = await sessionOfOwner(handle);
    // More than the 150 writes a minute the REST limit gives a session.
    expect(
      await statuses(handlers, session, message(1, "tools/list"), 160)
    ).toEqual([200]);
  });

  it("holds a session to 1,200 requests a minute of any kind, refused ones included", async () => {
    const { handle, handlers } = await boot();
    const session = await sessionOfOwner(handle);
    // All but 99 of the reads, so that a request of a hundred never fits.
    await readUntil(handlers, session, 99);
    const hundred = Array.from({ length: 100 }, (_, i) => readCall(i + 1));
    const REFUSED = 20;
    for (let i = 0; i < REFUSED; i += 1) {
      const refused = await send(handlers, session, hundred);
      expect(refused.status).toBe(200);
      expect(await refused.text()).toContain("RATE_LIMITED");
    }
    // Five requests took the reads, twenty were refused: 1,175 are left.
    const list = message(1, "tools/list");
    expect(await statuses(handlers, session, list, 1175)).toEqual([200]);

    const over = await send(handlers, session, list);
    expect(over.status).toBe(429);
    expect(Number(over.headers.get("retry-after"))).toBeGreaterThanOrEqual(1);
    expect(await over.json()).toMatchObject({
      jsonrpc: "2.0",
      id: null,
      error: {
        code: -32000,
        message: expect.stringContaining("1200 requests a minute") as string,
      },
    });
    // The control: an API key, whose own limit counts its requests, is served.
    const { key } = await keyGranting(handle, "beside", ["read-posts"]);
    expect((await listTools(handlers, bearer(key))).length).toBeGreaterThan(0);
  }, 60_000);

  it("counts a session's requests that were addressed somewhere else too, and answers 429 past the limit", async () => {
    const { handle, handlers } = await boot();
    const session = await sessionOfOwner(handle);
    const elsewhere = { ...session, host: "evil.example.com" };
    const list = message(1, "tools/list");
    expect(await statuses(handlers, elsewhere, list, 1200)).toEqual([403]);

    const over = await send(handlers, elsewhere, list);
    expect(over.status).toBe(429);
    expect(Number(over.headers.get("retry-after"))).toBeGreaterThanOrEqual(1);
    // One budget, whatever became of each request.
    expect((await send(handlers, session, list)).status).toBe(429);
    // The control: an API key beside it, whose own limit counts its requests.
    const { key } = await keyGranting(handle, "beside", ["read-posts"]);
    expect((await listTools(handlers, bearer(key))).length).toBeGreaterThan(0);
  }, 60_000);

  it("refuses calls while the limit store can't be reached, and says to try again", async () => {
    const away = () => Promise.reject(new Error("the store is away"));
    const { handle, handlers } = await boot({
      enabled: true,
      limitStore: { shared: true, read: away, update: away, sweep: away },
    } as never);
    const headers = bearer(
      (await keyGranting(handle, "away", ["read-posts"])).key
    );
    const response = await send(handlers, headers, readCall());
    const body = await payloadOf(response);
    expect(refusalOf(body).code).toBe("SERVICE_UNAVAILABLE");
    expect(textOf(body)).toContain("try again");
    // Finding out what there is needs no count, so it still works.
    expect((await listTools(handlers, headers)).length).toBeGreaterThan(0);
  });
});
