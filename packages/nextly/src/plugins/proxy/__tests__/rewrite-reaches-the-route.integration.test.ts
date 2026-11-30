/**
 * A route a Proxy `rewrite` names reads the rewrite's query.
 *
 * Next.js serves a rewritten request from the route the rewrite names but
 * hands it the visitor's own request, so this drives the real catch-all the
 * way Next.js does: the visitor's address as the request's `url`, the route's
 * segments as its params, and the header the Proxy puts on a rewrite.
 *
 * @module plugins/proxy/rewrite-reaches-the-route.integration
 */
import { afterEach, describe, expect, it } from "vitest";

import { createDynamicHandlers } from "../../../routeHandler";
import { definePlugin } from "../../plugin-context";
import type { TestNextly } from "../../test-nextly";
import { createTestNextly } from "../../test-nextly";
import { REWRITE_HEADER } from "../rewritten-request";

let handle: TestNextly | undefined;

/** What a route read of the request it was handed. */
const echo = async (req: Request) => {
  const url = new URL(req.url);
  return Response.json({
    path: url.pathname,
    name: url.searchParams.get("name"),
    body: req.method === "POST" ? await req.text() : null,
  });
};

const filesPlugin = definePlugin({
  name: "@test/rewrite-target",
  version: "1.0.0",
  nextly: ">=0.0.1",
  contributes: {
    routes: [
      {
        method: "GET",
        path: "/files",
        mount: "root",
        public: true,
        handler: echo,
      },
      {
        method: "POST",
        path: "/files",
        mount: "root",
        public: true,
        handler: echo,
      },
    ],
  },
});

/** The visitor's request for `/files/a.txt`, as the rewritten route receives it. */
function visitorRequest(init: RequestInit = {}): Request {
  return new Request("http://localhost/files/a.txt?from=home", {
    ...init,
    headers: { [REWRITE_HEADER]: "/admin/api/files?name=a.txt" },
  });
}

const params = { params: Promise.resolve({ params: ["files"] }) };

afterEach(async () => {
  await handle?.destroy();
  handle = undefined;
});

describe("a plugin route a Proxy rewrite names", () => {
  it("reads the query the rewrite put on its address", async () => {
    handle = await createTestNextly({ plugins: [filesPlugin] });

    const res = await createDynamicHandlers().GET(visitorRequest(), params);

    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({
      path: "/admin/api/files",
      name: "a.txt",
      body: null,
    });
  });

  it("reads the body of a rewritten POST", async () => {
    handle = await createTestNextly({ plugins: [filesPlugin] });

    const res = await createDynamicHandlers().POST(
      visitorRequest({ method: "POST", body: "hello" }),
      params
    );

    expect(await res.json()).toEqual({
      path: "/admin/api/files",
      name: "a.txt",
      body: "hello",
    });
  });
});
